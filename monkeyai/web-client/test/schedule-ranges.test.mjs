import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import {
  calendarTarget, clockEntry, clockFormat, clockParts, intervalAmount, intervalField, monthGrid, pastedClock, pickDay,
  selectableDay, shiftDay, shiftMonth, validityFormat,
} from "../src/lib/schedule-ranges.ts"

test("间隔接受本地十进制数字，切换单位不换算数值，上下键限于 1 至 9999", () => {
  const field = rule => intervalField(rule, "zh-CN")
  assert.equal(field("daily"), undefined)
  assert.equal(field("interval"), undefined)
  const hours = field("interval:2h")
  assert.equal(hours.value, 2)
  assert.equal(hours.unit, "h")
  assert.equal(hours.edit("１４"), "interval:14h")
  assert.equal(field(hours.edit("１４")).step("ArrowDown"), "interval:13h")
  const mixed = field(hours.edit("\u061c١\u200e۵\u200f"))
  assert.equal(mixed.changeUnit("m"), "interval:15m")
  assert.equal(field("interval:15m").step("ArrowUp"), "interval:16m")
  assert.equal(field("interval:1m").step("ArrowDown"), "interval:1m")
  assert.equal(field("interval:9999h").step("ArrowUp"), "interval:9999h")
  for (const key of ["Enter", "Tab", "ArrowLeft", "Backspace"]) assert.equal(hours.step(key), undefined)
})

test("间隔粘贴不能截断或折算为别的有效数字；无效草稿保留，方向键可恢复", () => {
  const hours = intervalField("interval:12h", "en-US")
  for (const input of ["", "0", "01", "１００００", "١٫٥", "1e2", "1.0", "2²", "⑫", "-2", " 1", "15m"]) {
    const rule = hours.edit(input)
    const invalid = intervalField(rule, "en-US")
    assert.equal(invalid.text, input === "１００００" ? "10000" : input === "١٫٥" ? "1٫5" : input)
    assert.equal(invalid.value, undefined)
    assert.equal(intervalAmount(invalid.changeUnit("m")), undefined)
    assert.equal(invalid.step("ArrowDown"), "interval:1h")
    assert.equal(invalid.step("ArrowUp"), "interval:1h")
  }
  for (const rule of ["interval:1d", "interval:20", "interval:15mm", "interval:1M", "interval:m"]) {
    assert.equal(intervalField(rule, "zh-CN").value, undefined)
  }
})

test("切换语言只改变间隔和钟面显示，读屏按小时、分钟读数，粘贴仍得到 24 小时制", () => {
  for (const lang of [...SUPPORTED_LANGUAGES, "ar-EG", "fa-IR"]) {
    const field = intervalField("interval:1234h", lang)
    assert.equal(field.text, (1234).toLocaleString(lang, { useGrouping: false }))
    assert.equal(field.value, 1234)
    assert.equal(field.edit(field.text), "interval:1234h")
    const { digits, hours, minutes } = clockFormat(lang)
    assert.equal(pastedClock([digits[0], digits[9], ":", digits[1], digits[5]].join("")), "09:15")
    assert.equal(hours.format(9), (9).toLocaleString(lang, { style: "unit", unit: "hour", unitDisplay: "long" }))
    assert.equal(minutes.format(15), (15).toLocaleString(lang, { style: "unit", unit: "minute", unitDisplay: "long" }))
  }
})

test("旧时刻保留可识别的分段，缺失和越界数字不冒充午夜", () => {
  for (const raw of ["", "NaN:NaN", "1:2", "25:60", "13:30:12", "9点"]) {
    assert.deepEqual(clockParts(raw), { hour: "", minute: "", valid: false })
  }
  for (const raw of ["24:00", ":00", "ab:00"]) assert.deepEqual(clockParts(raw), { hour: "", minute: "00", valid: false })
  for (const raw of ["23:60", "23:", "23:xx"]) assert.deepEqual(clockParts(raw), { hour: "23", minute: "", valid: false })
  assert.deepEqual(clockParts("00:00"), { hour: "00", minute: "00", valid: true })
  assert.deepEqual(clockParts("23:59"), { hour: "23", minute: "59", valid: true })
})

test("分段时钟自动推进，支持全角数字、阿拉伯数字和紧凑时间粘贴", () => {
  assert.deepEqual(clockEntry("2", 23), { value: 2, complete: false })
  assert.deepEqual(clockEntry("３", 23), { value: 3, complete: true })
  assert.deepEqual(clockEntry("05", 59), { value: 5, complete: true })
  assert.deepEqual(clockEntry("٥", 59), { value: 5, complete: false })
  assert.deepEqual(clockEntry("۶", 59), { value: 6, complete: true })
  assert.equal(clockEntry("24", 23), undefined)
  assert.equal(clockEntry("60", 59), undefined)
  assert.equal(pastedClock("０９：１５"), "09:15")
  assert.equal(pastedClock(" 915 "), "09:15")
  assert.equal(pastedClock("\u200e٢٣:۵۹"), "23:59")
  assert.equal(pastedClock("24:00"), undefined)
  assert.equal(pastedClock("12:60"), undefined)
})

test("月历周一开头、六周完整，闰日、跨年和夏令时切换不跳日", () => {
  const feb = monthGrid("2028-02-01")
  assert.equal(feb.length, 42)
  assert.equal(feb[0], "2028-01-31")
  assert.equal(feb[29], "2028-02-29")
  assert.equal(feb.at(-1), "2028-03-12")
  assert.equal(shiftDay("2026-03-08", 1), "2026-03-09")
  assert.equal(shiftDay("2026-11-01", -1), "2026-10-31")
  assert.equal(shiftMonth("2026-12-31", 1), "2027-01-01")
  assert.equal(shiftMonth("2028-02-29", -12), "2027-02-01")
  assert.equal(shiftMonth("9999-12-31", 1), undefined)
  assert.equal(shiftDay("9999-12-31", 1), "")
})

test("有效期的十语星期标题与列日期一致，语言切换不移动已选日或改变时区", () => {
  const firstDays = { "en-US": 0, "zh-TW": 0, "ja-JP": 0, "ko-KR": 0, ar: 6 }
  const day = "2026-11-01", nextDay = "2026-11-29"
  const instant = new Date("2026-11-01T00:00:00Z")
  const pending = pickDay({ start: day, end: "", editing: "end" }, nextDay, day)
  for (const lang of SUPPORTED_LANGUAGES) {
    const grid = monthGrid(day, lang), format = validityFormat(lang)
    assert.equal(new Date(grid[0]).getUTCDay(), firstDays[lang] ?? 1)
    assert.equal(format.month(day), instant.toLocaleDateString(lang, { timeZone: "UTC", month: "long", year: "numeric" }))
    assert.equal(format.full(day), instant.toLocaleDateString(lang, { timeZone: "UTC", dateStyle: "full" }))
    assert.equal(format.date(day), instant.toLocaleDateString(lang, { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }))
    assert.equal(format.day(nextDay), (29).toLocaleString(lang))
    const labels = grid.slice(7, 14).map(format.weekday)
    for (const [index, key] of grid.entries()) {
      assert.equal(labels[index % 7], new Date(key).toLocaleDateString(lang, {
        timeZone: "UTC", weekday: lang.startsWith("zh") ? "narrow" : "short",
      }))
    }
    assert.deepEqual(grid.filter(key => key === pending.start || key === pending.end), [day, nextDay])
    for (const key of ["date", "validDate", "effectiveDate", "untilDate", "validityLong", "setOngoing", "prevMonth",
      "nextMonth", "prevYear", "nextYear", "confirm"]) assert.ok(locales[lang][key]?.trim(), lang + ":" + key)
  }
  const format = validityFormat("zh-CN")
  assert.equal(format.date("2011-12-30"), "2011/12/30")
  assert.equal(format.date("2026-11-23") + " – " + format.date(nextDay), "2026/11/23 – 2026/11/29")
  for (const first of ["0001-01-01", "9999-12-01"]) {
    assert.equal(monthGrid(first, "ar").slice(7, 14).map(format.weekday).length, 7)
  }
})

test("有效期键盘移动遵循界面方向和当地周首，不能把焦点移动当成日期确认", () => {
  const day = "2026-11-01"
  const range = { start: day, end: "2026-11-30", editing: "end" }
  assert.equal(calendarTarget(day, "ArrowLeft", "en-US"), "2026-10-31")
  assert.equal(calendarTarget(day, "ArrowRight", "en-US"), "2026-11-02")
  assert.equal(calendarTarget(day, "ArrowLeft", "ar"), "2026-11-02")
  assert.equal(calendarTarget(day, "ArrowRight", "ar"), "2026-10-31")
  for (const lang of SUPPORTED_LANGUAGES) {
    const grid = monthGrid(day, lang)
    assert.equal(calendarTarget(day, "Home", lang), grid[0])
    assert.equal(calendarTarget(day, "End", lang), grid[6])
    assert.equal(calendarTarget(day, "ArrowDown", lang), "2026-11-08")
    const previousWeek = calendarTarget(day, "ArrowUp", lang)
    assert.equal(previousWeek, "2026-10-25")
    assert.equal(selectableDay(range, previousWeek, "2026-10-01"), false)
    for (const key of ["Escape", "Enter", " ", "Tab"]) assert.equal(calendarTarget(day, key, lang), undefined)
  }
  assert.deepEqual(range, { start: day, end: "2026-11-30", editing: "end" })
})

test("有效期翻月翻年在月末和闰日截到当月最后一天，年界不溢出", () => {
  assert.equal(calendarTarget("2027-01-31", "PageDown", "zh-CN"), "2027-02-28")
  assert.equal(calendarTarget("2028-03-31", "PageUp", "ar"), "2028-02-29")
  assert.equal(calendarTarget("2028-02-29", "PageDown", "fr-FR", true), "2029-02-28")
  assert.equal(calendarTarget("2026-01-01", "PageUp", "en-US", true), "2025-01-01")
  assert.equal(calendarTarget("2026-12-17", "PageDown", "en-US"), "2027-01-17")
  assert.equal(calendarTarget("0001-01-01", "PageUp", "zh-CN"), "")
  assert.equal(calendarTarget("9999-12-31", "PageDown", "zh-CN"), "")
  assert.equal(calendarTarget("9999-11-30", "PageDown", "zh-CN"), "9999-12-30")
})

test("有效期先选开始再选结束，不能选过去或倒置区间，暂选不改原值", () => {
  const earliest = "2026-12-17"
  const original = { start: earliest, end: "", editing: "start" }
  assert.equal(pickDay(original, "2026-12-16", earliest), original)
  const chosen = pickDay(original, "2026-12-25", earliest)
  assert.deepEqual(chosen, { start: "2026-12-25", end: "", editing: "end" })
  assert.equal(selectableDay(chosen, "2026-12-24", earliest), false)
  const range = pickDay(chosen, "2027-01-01", earliest)
  assert.equal(range.end, "2027-01-01")
  assert.equal(selectableDay({ ...range, editing: "start" }, "2027-01-02", earliest), false)
  assert.deepEqual(original, { start: earliest, end: "", editing: "start" })
})

test("同日开始结束允许整体移到以后，不能误改成长期任务", () => {
  const day = "2026-12-17"
  const single = { start: day, end: day, editing: "start" }
  const moved = pickDay(single, "2026-12-22", day)
  assert.deepEqual(moved, { start: "2026-12-22", end: "2026-12-22", editing: "end" })
  assert.equal(selectableDay(moved, moved.start, day), true)
})

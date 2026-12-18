import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { readSchedulePlans, readScheduleRuns, scheduleOptions } from "../src/lib/device-schedules.ts"
import { blankSchedule, confirmsSave, duplicateSchedule, scheduleInput, scheduleTiming } from "../src/lib/schedule-draft.ts"
import {
  customSwatches, isCustomPlanColor, labelChannels, labelHex, planColors, planTint, pointColor, readLabelHex,
  sampleLabelColor, stepColor, weekLabelStyle,
} from "../src/lib/schedule-color.ts"

test("计划标签严格使用六种设备预设或原样六位色号，无色和未知值不注入样式", () => {
  assert.deepEqual(Object.fromEntries(planColors), {
    blue: "#7eb6e0", mint: "#8fd0c0", apricot: "#f0c48a", purple: "#c4b4e0", pink: "#e8a0b0", sage: "#c5d4a0",
  })
  for (const [key, hex] of planColors) assert.equal(planTint(key), hex)
  assert.equal(planTint("#4A90e2"), "#4A90e2")
  for (const value of [undefined, "", "none", "Mint", "#abc", "123456", "#123456ff", "#abcd", "#12345g", "#001122 ", "var(--primary)", ["#abcdef"]]) {
    assert.equal(isCustomPlanColor(value), false)
    assert.equal(planTint(value), undefined)
    assert.equal(weekLabelStyle(value), undefined)
  }
})

test("输入六位实时预览，三位只在完成时展开；不截断透明度、非法粘贴或未完成的输入", () => {
  assert.equal(labelHex(readLabelHex("4A90E2")), "#4a90e2")
  assert.equal(readLabelHex("abc"), undefined)
  assert.equal(labelHex(readLabelHex(" #AbC ", undefined, true)), "#aabbcc")
  const last = readLabelHex("#123456")
  for (const value of ["", "##abcdef", "#a", "1g2", "1a2f", "12345", "1234567", "#123456ff", "00 11 22", "rgb(1,2,3)"]) {
    assert.equal(readLabelHex(value, last, true), undefined)
    assert.equal(readLabelHex(value, last), undefined)
  }
  assert.equal(labelHex(last), "#123456")
})

test("常用色和 RGB 全字节往返；格式切换不修改色值，灰度和黑色可回到原色相", () => {
  assert.deepEqual(customSwatches, ["#000000", "#ffffff", "#3478f6", "#9270e8", "#e55656", "#ed9141", "#65a65a", "#169d83"])
  const byte = n => n.toString(16).padStart(2, "0")
  const all = Array.from({ length: 256 }, (_, n) => "#" + byte(n) + byte(255 - n) + byte(n * 19 % 256))
  for (const hex of [...all, ...customSwatches, ...planColors.values()]) {
    const color = readLabelHex(hex)
    for (const format of ["RGB", "HSL"]) {
      const fields = labelChannels(color, format)
      assert.equal(fields.map(c => c.short).join(""), format)
      assert.ok(fields.every(c => c.value >= 0 && c.value <= c.max))
      assert.equal(labelHex(color), hex)
    }
  }
  const original = readLabelHex("#0000ff")
  assert.equal(readLabelHex("#777777", original).h, 240)
  const black = readLabelHex("#000000", original)
  assert.deepEqual(black, { h: 240, s: 100, v: 0 })
  assert.equal(labelHex({ ...black, v: 100 }), "#0000ff")
})

test("RGB 和 HSL 只调整目标通道，越界值按各自的 255、360 和百分比上限处理", () => {
  const [red, green, blue] = labelChannels(readLabelHex("#123456"), "RGB")
  assert.equal(labelHex(red.set(100)), "#643456")
  assert.equal(labelHex(green.set(-1)), "#120056")
  assert.equal(labelHex(blue.set(256)), "#1234ff")
  const [h, s, l] = labelChannels(readLabelHex("#ff0000"), "HSL")
  assert.equal(labelHex(h.set(120)), "#00ff00")
  assert.equal(h.set(999).h, 360)
  assert.equal(labelHex(s.set(0)), "#808080")
  assert.equal(labelHex(l.set(0)), "#000000")
  assert.equal(labelHex(l.set(101)), "#ffffff")
})

test("色域与色相按物理坐标拖动，越界钳制；方向键、Shift、翻页和首尾键不干扰其它通道", () => {
  const color = { h: 180, s: 40, v: 60 }
  assert.deepEqual(pointColor(color, "area", .5, .25), { h: 180, s: 50, v: 75 })
  assert.deepEqual(pointColor(color, "area", 1.2, -.1), { h: 180, s: 100, v: 100 })
  assert.deepEqual(pointColor(color, "hue", .25, 0), { h: 90, s: 40, v: 60 })
  assert.deepEqual(stepColor(color, "area", "ArrowRight", true), { ...color, s: 50 })
  assert.equal(stepColor({ ...color, s: 40.5 }, "area", "ArrowRight", false).s, 41.5)
  assert.deepEqual(stepColor(color, "area", "ArrowUp", false), { ...color, v: 61 })
  assert.deepEqual(stepColor(color, "area", "PageDown", false), { ...color, v: 50 })
  assert.deepEqual(stepColor(color, "area", "Home", false), { ...color, s: 0 })
  assert.deepEqual(stepColor(color, "hue", "End", false), { ...color, h: 360 })
  assert.deepEqual(stepColor(color, "hue", "ArrowLeft", true), { ...color, h: 170 })
  assert.equal(stepColor(color, "area", "Tab", false), undefined)
  assert.equal(stepColor(color, "area", "Escape", false), undefined)
})

test("只使用本次取色的完整回执；取消、关闭后迟到、透明值和异常不覆盖当前选择", async () => {
  const control = new AbortController()
  const sample = value => sampleLabelColor(class { async open() { return { sRGBHex: value } } }, control.signal)
  assert.equal(await sample("#aB1234"), "#aB1234")
  assert.equal(await sample("#abc12380"), undefined)
  assert.equal(await sampleLabelColor(class { async open() { throw new Error("取消") } }, control.signal), undefined)
  const { promise, resolve } = Promise.withResolvers()
  let received
  const pending = sampleLabelColor(class { open({ signal }) { received = signal; return promise } }, control.signal)
  assert.equal(received, control.signal)
  control.abort()
  assert.equal(received.aborted, true)
  resolve({ sRGBHex: "#000000" })
  assert.equal(await pending, undefined)
  assert.equal(await sample("#123456"), undefined)
})

test("周历卡片按 26% 叠色，文件夹标签保留完整颜色，黑白字对全部灰阶至少有 4.5:1 对比度", () => {
  assert.deepEqual(weekLabelStyle("mint"), { backgroundColor: "color-mix(in srgb, var(--card) 74%, #8fd0c0)" })
  assert.deepEqual(weekLabelStyle("#0000ff", true), { backgroundColor: "#0000ff", color: "#fff" })
  assert.deepEqual(weekLabelStyle("#ffff00", true), { backgroundColor: "#ffff00", color: "#000" })
  for (let n = 0; n < 256; n++) {
    const hex = "#" + n.toString(16).padStart(2, "0").repeat(3)
    const style = weekLabelStyle(hex, true)
    const x = n / 255, l = x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4
    assert.equal(style.backgroundColor, hex)
    assert.ok((style.color === "#000" ? (l + .05) / .05 : 1.05 / (l + .05)) >= 4.5)
  }
})

test("编辑、复制、清空、降级和查证遵守设备能力；改色不重算排期或重写历史颜色", () => {
  const options = scheduleOptions({ timeZone: "Asia/Shanghai", planFields: true, customColors: true })
  const [plan] = readSchedulePlans([{ ...blankSchedule(options), revision: 1, color: "#4A90e2", name: "周报", prompt: "生成周报" }])
  assert.equal(duplicateSchedule(plan, "副本").color, "#4A90e2")
  const input = (color, caps = options) => scheduleInput({ ...plan, color }, plan, undefined, undefined, caps)
  assert.equal(input(plan.color, scheduleOptions({ planFields: true })).spec.color, "#4A90e2")
  assert.equal(input("").spec.color, "")
  assert.equal(Object.hasOwn(input("blue", scheduleOptions({ customColors: true })).spec, "color"), false)
  assert.equal(scheduleOptions({ planFields: true, customColors: "true" }).customColors, false)
  const saved = input("#aabbcc")
  assert.deepEqual(scheduleTiming(saved.spec), scheduleTiming(plan))
  assert.equal(confirmsSave(saved, { ...plan, revision: 2 }, false), false)
  assert.equal(confirmsSave(saved, { ...plan, color: "#aabbcc", revision: 2 }, false), true)
  const [run] = readScheduleRuns([{ id: "run", plan: plan.id, status: "idle", name: plan.name, detail: "", started: 1, due: 1,
    session: "chat", manual: false, color: plan.color }])
  assert.equal(run.color, "#4A90e2")
})

test("十种语言的六个预设、无色及自定义名称可区分；色域读屏值同时包含饱和度和明度", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const text = locales[language].colorPicker
    const names = ["none", ...planColors.keys(), "custom"].map(key => text[key])
    assert.ok(names.every(name => name.trim()), language)
    assert.equal(new Set(names).size, names.length, language)
    for (const format of ["RGB", "HSL"]) for (const { key } of labelChannels(readLabelHex("#4a90e2"), format)) assert.ok(text[key].trim(), language)
    assert.ok(text.position.includes("{{s}}") && text.position.includes("{{v}}"), language)
  }
})

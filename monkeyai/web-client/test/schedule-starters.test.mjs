import assert from "node:assert/strict"
import test from "node:test"
import i18next from "i18next"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { checkScheduleSave, scheduleOptions } from "../src/lib/device-schedules.ts"
import { blankSchedule, scheduleInput, scheduleTiming } from "../src/lib/schedule-draft.ts"
import { scheduleStarters } from "../src/lib/schedule-starters.ts"

const supported = { timeZone: "Asia/Shanghai", planFields: true, attachments: true, onboardingSamples: true }
const i18n = i18next.createInstance()
test.before(() => i18n.init({
  fallbackLng: false, load: "currentOnly",
  resources: Object.fromEntries(Object.entries(locales).map(([lang, schedule]) => [lang, { schedule }])),
}))

function starters(lang = "zh-CN", caps = supported) {
  return scheduleStarters(scheduleOptions(caps), lang, i18n.getFixedT(lang, "schedule"))
}

test("三个推荐模板只预填指令、名称、排期和示例附件，不覆盖新任务的时区、日期和去向", () => {
  const options = scheduleOptions(supported)
  const initial = blankSchedule(options, undefined, Date.parse("2026-12-17T19:00Z"))
  const cards = starters()
  assert.deepEqual(cards.map(({ preset: p }) => [p.name, p.rule, p.clock]), [
    ["每日 AI 早报", "daily", "08:00"], ["发送新人入职培训资料", "weekdays", "07:00"], ["总结生成周报", "5", "17:00"],
  ])
  assert.match(cards[2].timing, /^每周五 · 17:00$/)
  assert.deepEqual(cards.map(c => c.preset.attachments?.length), [undefined, 3, undefined])
  for (const { preset, unavailable } of cards) {
    assert.equal(unavailable, false)
    const draft = { ...initial, ...preset }
    const input = scheduleInput(draft)
    assert.equal(input.id, initial.id)
    assert.equal(input.revision, 0)
    assert.equal(input.spec.newChat, true)
    assert.deepEqual(scheduleTiming(draft), {
      rule: preset.rule, clock: preset.clock, startDate: "2026-12-18", zone: "Asia/Shanghai", followDeviceZone: true,
    })
    assert.ok(Object.keys(preset).every(k => ["name", "prompt", "clock", "rule", "attachments"].includes(k)))
    assert.doesNotThrow(() => checkScheduleSave(input, supported))
  }
})

test("全部界面语言都有可直接编辑的模板正文和本地化时间，入职指令保留三步", () => {
  assert.deepEqual(Object.keys(locales).sort(), [...SUPPORTED_LANGUAGES].sort())
  for (const lang of SUPPORTED_LANGUAGES) {
    const strings = locales[lang]
    assert.ok(strings.empty && strings.starters.title && strings.starters.onboarding.unavailable && strings.starters.onboarding.examples)
    for (const { key, preset, timing } of starters(lang)) {
      assert.ok(preset.name && preset.prompt)
      assert.equal(preset.name, strings.starters[key].name)
      assert.equal(preset.prompt, strings.starters[key].prompt)
      if (key === "onboarding") {
        assert.match(preset.prompt, /^1\. .*DWS.*\n2\. .*DWS.*\n3\. .+$/u)
      }
      assert.doesNotMatch(timing, /\{\{|\bweekly\b|\bdaily\b|\bweekdays\b/)
    }
  }
})

test("设备清单按语言全套采用，显示的名称和提交的引用配套，移除后不自动补回", () => {
  const names = { "fr-FR/checklist": "Jour 1.md", "fr-FR/accounts": "Accès.md", "fr-FR/training": "Planning.csv" }
  const options = { ...supported, onboardingSampleFiles: names }
  const { preset } = starters("fr-FR", options)[1]
  assert.deepEqual(preset.attachments, Object.entries(names).map(([key, name]) => ({ name, uri: "schedule-sample:" + key })))
  const draft = { ...blankSchedule(scheduleOptions(options)), ...preset }
  const input = scheduleInput({ ...draft, attachments: draft.attachments.slice(1) }, draft)
  assert.deepEqual(input.spec.attachments, preset.attachments.slice(1))
  assert.throws(() => checkScheduleSave(input, { ...supported, onboardingSamples: false }), /schedule_sample_unsupported/)
  assert.doesNotThrow(() => checkScheduleSave(scheduleInput({ ...draft, attachments: [] }), {}))
})

test("设备完整提供十语样例时，含数字的语言目录也可以原样保存；换设备后必须重新匹配文件名", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const folder = lang === "zh-CN" ? "zh" : lang === "en-US" ? "en" : lang
    const names = Object.fromEntries(["checklist", "accounts", "training"].map(k => [folder + "/" + k, lang + "-" + k + ".md"]))
    const caps = { ...supported, onboardingSampleFiles: names }
    const { preset } = starters(lang, caps)[1]
    const draft = { ...blankSchedule(scheduleOptions(caps)), ...preset }
    const input = scheduleInput(draft)
    assert.deepEqual(input.spec.attachments.map(f => f.name), Object.values(names))
    assert.doesNotThrow(() => checkScheduleSave(input, caps), lang)
    const changed = { ...caps, onboardingSampleFiles: { ...names, [folder + "/training"]: "changed.csv" } }
    assert.throws(() => checkScheduleSave(input, changed), /schedule_attachment_unavailable/)
    assert.doesNotThrow(() => checkScheduleSave(scheduleInput({ ...draft, attachments: draft.attachments.slice(0, 2) }), changed))
  }
})

test("旧版及清单不完整的设备使用内置中英文文件，不拼接语言或接受路径", () => {
  const zh = starters("zh-TW")[1].preset.attachments
  assert.deepEqual(zh.map(f => f.name), ["入职首日清单.md", "账号开通指南.md", "首周培训安排.csv"])
  assert.ok(zh.every(f => f.uri.startsWith("schedule-sample:zh/")))
  for (const bad of [undefined, false, "", "../a.md", "x\\a", "a\nb", "长".repeat(400)]) {
    const files = { "ja-JP/checklist": "a.md", "ja-JP/accounts": bad, "ja-JP/training": "b.csv" }
    const { preset } = starters("ja-JP", { ...supported, onboardingSampleFiles: files })[1]
    assert.ok(preset.attachments.every(f => f.uri.startsWith("schedule-sample:en/")))
    assert.equal(preset.attachments[0].name, "First-day checklist.md")
  }
})

test("缺少附件或样例能力时仅入职模板不可用，清单本身不是授权", () => {
  for (const caps of [{}, { attachments: true }, { onboardingSamples: true }, { attachments: true, onboardingSamples: "true" }]) {
    const cards = starters("zh-CN", { ...caps, onboardingSampleFiles: { "zh/checklist": "示例.md" } })
    assert.deepEqual(cards.map(c => c.unavailable), [false, true, false])
    assert.equal(cards[1].preset.attachments, undefined)
  }
})

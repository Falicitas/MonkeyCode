import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { checkScheduleSave, isScheduleSnapshot, scheduleOptions, scheduleSaveRejection } from "../src/lib/device-schedules.ts"
import {
  canDuplicateSchedule, confirmsSave, duplicateSchedule, editSchedule, hasScheduleInput,
  knownNextRun, scheduleInput, timingIssue,
} from "../src/lib/schedule-draft.ts"

const now = Date.parse("2026-12-17T20:30Z")
const options = scheduleOptions({ planFields: true, fixedTimeZone: true, intervals: true })
const original = {
  id: "source", revision: 7, name: "汇总", prompt: "汇总上周数据", enabled: true, next: now + 3_600_000,
  newChat: false, project: "weekly", model: "model", effort: "high", expert: "writer", resources: "[]",
  notice: "important", mediaModels: { image: "photo" }, frozenBuiltinTools: { whitelist: ["Read"] },
  rule: "5", clock: "17:00", zone: "Asia/Shanghai", zoneMode: "fixed", color: "mint",
}
const snapshot = { uri: "schedule-attachment:source", name: "报告.md", preview: { text: "已生成" } }
const sample = { uri: "schedule-sample:zh/accounts", name: "账号开通指南.md" }

test("独立任务的副本采用新编号并暂停，不继承下次执行时间，不共享可变配置", () => {
  const copy = duplicateSchedule(original, "复制任务")
  assert.notEqual(copy.id, original.id)
  assert.notEqual(copy.id, duplicateSchedule(original, "复制任务").id)
  assert.deepEqual(copy, { ...original, id: copy.id, revision: 0, next: 0, enabled: false, name: "汇总 · 复制任务" })
  assert.equal(knownNextRun(copy, copy, now), undefined)
  copy.frozenBuiltinTools.whitelist.push("Edit")
  assert.deepEqual(original.frozenBuiltinTools.whitelist, ["Read"])
  for (const patch of [{ originSession: "chat" }, { originSession: "chat", newChat: true }, { runMode: "auto" }, { revision: 0 }]) {
    const plan = { ...original, ...patch }
    assert.equal(canDuplicateSchedule(plan), false)
    assert.equal(duplicateSchedule(plan, "复制任务"), undefined)
  }
})

test("旧任务缺起始日时按任务时区补齐，已有排期及单次绝对时刻原样保留", () => {
  const copy = duplicateSchedule(original, "复制任务")
  assert.equal(editSchedule(copy, true, now).startDate, "2026-12-18")
  assert.equal(editSchedule(copy, false, now).startDate, undefined)
  assert.equal(editSchedule(original, true, now).startDate, undefined)
  const expired = { ...copy, startDate: "2022-01-01", endDate: "2023-01-01" }
  assert.deepEqual(editSchedule(expired, true, now), expired)
  assert.equal(timingIssue(expired, options), "")
  const once = { ...copy, rule: "once", at: now - 1234, displayZone: "America/New_York" }
  const input = scheduleInput(editSchedule(once, true, now), once)
  assert.equal(input.spec.rule, "once")
  assert.equal(input.spec.at, once.at)
  assert.equal(input.spec.zone, once.zone)
  assert.equal(input.spec.startDate, undefined)
  assert.equal(input.enabled, false)
})

test("仅保留设备快照时向顶层提交来源及修订，重读必须命中新任务而不是原任务", () => {
  const source = { ...original, attachments: [snapshot, { ...snapshot, uri: "schedule-attachment:other" }] }
  const copy = duplicateSchedule(source, "复制任务")
  const draft = { ...copy, attachments: [copy.attachments[0]] }
  const input = scheduleInput(draft, copy, undefined, source)
  assert.deepEqual(input.copyFrom, { id: original.id, revision: 7 })
  assert.equal(Object.hasOwn(input.spec, "copyFrom"), false)
  assert.deepEqual(input.spec.attachments, [{ name: snapshot.name, uri: snapshot.uri }])
  assert.equal(input.revision, 0)
  assert.equal(input.id, copy.id)
  assert.equal(source.attachments.length, 2)
  assert.equal(confirmsSave(input, source, false), false)
  const created = { ...draft, revision: 1, attachments: [{ ...snapshot, uri: "schedule-attachment:new" }] }
  assert.equal(confirmsSave(input, created, false), true)
  assert.equal(scheduleInput(source, source).copyFrom, undefined)
  assert.equal(scheduleInput({ ...copy, attachments: [sample] }, copy, undefined, source).copyFrom, undefined)
})

test("新建或复制未确认时逐项核对新快照，预览可变但不能复用来源或把样例当成保存结果", () => {
  for (const copy of [true, false]) {
    const draft = { ...duplicateSchedule(original, "复制任务"), attachments: [copy ? snapshot : sample, { ...sample, name: "清单.md", uri: "schedule-sample:zh/checklist" }] }
    const input = scheduleInput(draft, draft, undefined, copy ? original : undefined)
    const [a, b] = draft.attachments.map(file => ({ name: file.name, uri: "schedule-attachment:" + crypto.randomUUID() }))
    const saved = { ...draft, revision: 1, attachments: [{ ...a, preview: { text: "新的预览" } }, b] }
    assert.equal(confirmsSave(input, saved, false), true)
    for (const attachments of [[], [a], [b, a], [a, b, b], draft.attachments, [a, { ...b, uri: a.uri }],
      [a, { ...b, uri: draft.attachments[0].uri }], [a, { ...b, uri: "schedule-attachment:" }],
      [a, { ...b, uri: "file:///tmp/a" }], [{ ...a, name: "其他.md" }, b]]) {
      assert.equal(confirmsSave(input, { ...saved, attachments }, false), false)
    }
    for (const patch of [{ revision: 2 }, { enabled: true }, { project: "wrong" }, { prompt: "新内容" }, { resources: "" }, { name: "别的任务" }])
      assert.equal(confirmsSave(input, { ...saved, ...patch }, false), false)
  }
})

test("旧设备不复制快照，明确移除后无需来源或复制能力，不能把仅有附件的计划变为空任务提交", () => {
  const source = { ...original, attachments: [snapshot] }
  const copy = duplicateSchedule(source, "复制任务")
  const input = scheduleInput(copy, copy, undefined, source)
  const stripped = { ...copy, attachments: copy.attachments.filter(file => !isScheduleSnapshot(file)) }
  assert.equal(hasScheduleInput({ ...stripped, prompt: " " }), false)
  const plain = scheduleInput(stripped, copy, undefined, source)
  assert.equal(Object.hasOwn(plain, "copyFrom"), false)
  assert.equal(Object.hasOwn(plain.spec, "attachments"), false)
  const caps = { mediaModels: true, fixedTimeZone: true }
  for (const flags of [{}, { attachments: true }, { copyAttachments: true }, { attachments: true, copyAttachments: "true" }]) {
    assert.equal(scheduleOptions(flags).copyAttachments, false)
    assert.throws(() => checkScheduleSave(input, { ...caps, ...flags }), /schedule_copy_unsupported/)
    assert.doesNotThrow(() => checkScheduleSave(plain, { ...caps, ...flags }))
  }
  const supported = { ...caps, attachments: true, copyAttachments: true }
  assert.equal(scheduleOptions(supported).copyAttachments, true)
  assert.doesNotThrow(() => checkScheduleSave(input, supported))
})

test("远程保存只接收本计划快照、有效来源副本或名称与设备清单逐项匹配的样例", () => {
  const caps = { attachments: true, copyAttachments: true, onboardingSamples: true,
    onboardingSampleFiles: { "fr-FR/accounts": "Accès.md" } }
  const source = { id: "source", revision: 3 }
  const french = { name: "Accès.md", uri: "schedule-sample:fr-FR/accounts" }
  const save = (attachments, revision = 0, copyFrom) => checkScheduleSave({ id: "dest", revision, copyFrom, spec: { attachments } }, caps)
  assert.doesNotThrow(() => save([french, sample]))
  assert.doesNotThrow(() => save([snapshot], 2))
  assert.doesNotThrow(() => save([snapshot, french], 0, source))
  const unavailable = error => scheduleSaveRejection(error) === "schedule_attachment_unavailable"
  for (const file of [{ ...french, name: "另一个文件.md" }, { ...sample, uri: "schedule-sample:ja-JP/accounts" },
    { ...sample, uri: "schedule-sample:zh/../accounts" }, { ...sample, name: "账号开通指南.md " }])
    assert.throws(() => save([file]), unavailable)
  for (const uri of ["file:///tmp/secret", "https://example.invalid/secret", "schedule-attachment:", "schedule-attachment:a/b", "plan-file:1"]) {
    assert.throws(() => save([{ ...snapshot, uri }], 3), unavailable)
    assert.throws(() => save([{ ...snapshot, uri }], 0, source), unavailable)
  }
  for (const copy of [undefined, { id: "dest", revision: 3 }, { id: "", revision: 3 }, { id: "source", revision: 0 }, { id: "source", revision: 2.5 }])
    assert.throws(() => save([snapshot], 0, copy), unavailable)
  assert.throws(() => save([snapshot], 1, source), unavailable)
  assert.throws(() => save([sample], 0, source), unavailable)
})

test("附件名与数量按设备边界拦截；移除问题项后可继续提交，不截断或改写原输入", () => {
  const check = attachments => checkScheduleSave({ id: "edit", revision: 1, spec: { attachments } }, { attachments: true })
  const full = Array.from({ length: 16 }, (_, i) => ({ name: "𠮷".repeat(256), uri: "schedule-attachment:" + i }))
  assert.doesNotThrow(() => check(full))
  assert.throws(() => check([...full, snapshot]), e => scheduleSaveRejection(e) === "attachmentLimit")
  for (const name of [" ", "目录/名称", "目录\\名称", "键\u0000名", full[0].name + "a"]) {
    const files = [snapshot, { ...snapshot, name }]
    assert.throws(() => check(files), e => scheduleSaveRejection(e) === "schedule_attachment_unavailable")
    assert.equal(files[1].name, name)
    assert.doesNotThrow(() => check(files.slice(0, 1)))
  }
})

test("各语言的副本保留可辨认的后缀，长标题不拆分 Unicode 字符", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const strings = locales[lang]
    for (const key of ["duplicatePlan", "duplicatedPlan", "copyUnsupported", "copyChanged", "removeSnapshots"]) assert.ok(strings[key])
    const copy = duplicateSchedule({ ...original, name: "𠮷".repeat(48) }, strings.duplicatePlan)
    assert.ok(copy.name.endsWith(" · " + strings.duplicatePlan))
    assert.equal(Array.from(copy.name).length, 48)
    assert.ok(copy.name.isWellFormed())
  }
})

import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { scheduleReader, scheduleSaveRejection, togglePlanInput } from "../src/lib/device-schedules.ts"
import { checkToggle, submitToggle, toggleRecovery } from "../src/lib/schedule-toggle.ts"
import { scheduleInput } from "../src/lib/schedule-draft.ts"

const attachment = { name: "周报.md", uri: "schedule-attachment:weekly" }
const paused = { id: "weekly", revision: 7, enabled: false, name: "周报", prompt: "整理", next: 0,
  rule: "weekdays", clock: "09:00", zone: "Asia/Shanghai", model: "writer", effort: "default", project: "report",
  attachments: [{ ...attachment, preview: { text: "本周情况" } }], resources: "[]", newChat: true, notice: "all" }
const enabled = { ...paused, revision: 8, enabled: true, next: 900, attachments: [attachment], displayZone: "Asia/Tokyo" }
const rpc = (reason, code = -32602) => Object.assign(new Error(reason), { code })

test("启用与暂停都只提交一次，回执丢失可按同编号、紧邻版本、目标状态和原配置确认", async () => {
  for (const error of [undefined, new Error("offline"), new Error("schedule_unconfirmed"), rpc("internal", -32603)]) {
    for (const [before, after, expected] of [[paused, enabled, "enabledStatus"], [enabled, { ...paused, revision: 9 }, "paused"]]) {
      const calls = []
      const source = { async save(input) { calls.push(input); if (error) throw error } }
      assert.equal(await submitToggle(source, before, async () => {
        calls.push("read")
        return [{ ...before, id: "another" }, after]
      }), expected)
      assert.deepEqual(calls, [togglePlanInput(before), "read"])
      assert.deepEqual(calls[0].spec.attachments, [attachment])
    }
  }
})

test("模型下线时仍能原样暂停带首附件预览的任务，丢失回执只读核对，不污染编辑、启用或复制", async () => {
  for (const patch of [{ model: "retired" }, { model: "", effort: "high" }, { model: "", mediaModels: { video: "retired" } }]) {
    for (const [name, preview] of [["日报.md", { text: "今日日报" }], ["封面.jpg", { image: "data:image/jpeg;base64,/9j/2Q==" }]]) {
      const file = { name, uri: "schedule-attachment:" + crypto.randomUUID() }
      const original = { ...enabled, ...patch, attachments: [{ ...file, preview }, attachment] }
      const next = { ...original, revision: original.revision + 1, enabled: false, next: 0 }
      const { next: _next, enabled: _on, id, revision, displayZone: _display, ...spec } = original
      const writes = []
      const source = { async save(input) { writes.push(input); throw new Error("timeout") } }
      assert.equal(await submitToggle(source, original, async () => [next]), "paused")
      assert.deepEqual(writes, [{ id, revision, spec, enabled: false }])
      assert.notEqual(writes[0].spec.attachments[0].preview, preview)
      assert.deepEqual(togglePlanInput(next).spec.attachments, [file, attachment])
      assert.deepEqual(scheduleInput(original, original).spec.attachments, [file, attachment])
      assert.deepEqual(scheduleInput({ ...original, revision: 0 }, undefined, undefined, original).spec.attachments, [file, attachment])
    }
  }
})

test("暂停不回传非快照、越界或格式错误的预览，也不传第二项和未知预览字段", () => {
  const file = { name: "报告.md", uri: "schedule-attachment:" + crypto.randomUUID() }
  const text = "𠮷".repeat(96)
  const first = { ...file, preview: { text, extra: "无关" } }
  const input = value => togglePlanInput({ ...enabled, attachments: [value, first] }).spec.attachments
  assert.deepEqual(input(first), [{ ...file, preview: { text } }, file])
  for (const v of [{ ...first, uri: "schedule-sample:zh/accounts" }, { ...first, name: "a.pdf" },
    { ...file, preview: { text: text + "a" } }, { ...file, preview: { text: "a\nb" } },
    { ...file, preview: { text: "a", image: "x" } }, { ...file, name: "a.png", preview: { image: "file:///tmp/file.jpg" } },
    { ...file, name: "a.jpg", preview: { image: "data:image/jpeg;base64,/9j/" + "A".repeat(32768) } }]) {
    assert.deepEqual(input(v), [{ name: v.name, uri: v.uri }, file])
  }
})

test("明确拒绝、其他窗口抢先启用、改写配置及同名任务均不能冒充本次成功", async () => {
  const attempt = (current, error) => submitToggle({ async save() { if (error) throw error } }, paused, async () => [current])
  assert.equal(await attempt(enabled, rpc("schedule_conflict", -32600)), "conflict")
  assert.equal(await attempt(enabled, rpc("model_unavailable")), "conflict")
  for (const error of [undefined, new Error("timeout")]) {
    assert.equal(await attempt({ ...enabled, id: "another" }, error), "missingPlan")
    assert.equal(await attempt({ ...enabled, revision: 9 }, error), "conflict")
    assert.equal(await attempt({ ...enabled, enabled: false }, error), "conflict")
    assert.equal(await attempt(paused, error), "toggleUnconfirmed")
  }
  for (const change of [{ model: "other" }, { resources: undefined }, { attachments: [] }, { prompt: "新的指令" },
    { attachments: [{ ...attachment, uri: "schedule-attachment:other" }] }]) {
    assert.equal(await attempt({ ...enabled, ...change }, new Error("timeout")), "conflict")
  }
})

test("启停读取失败后只核对设备当前状态，不把空响应当作删除、回退版本当作确认或自动重发", async () => {
  let writes = 0
  const source = { async save() { writes++; throw new Error("timeout") } }
  const offline = async () => { throw new Error("offline") }
  const issue = await submitToggle(source, paused, offline)
  assert.equal(issue, "toggleUnconfirmed")
  assert.equal(toggleRecovery(issue, paused, false), "checkToggle")
  for (const read of [offline, () => undefined, async () => [{ ...paused, revision: 6 }], async () => [{ ...enabled, revision: 7 }]]) {
    assert.equal(await checkToggle(paused, read), issue)
  }
  assert.equal(await checkToggle(paused, async () => [{ ...paused, id: "other" }]), "missingPlan")
  assert.equal(await checkToggle(paused, async () => [paused]), "paused")
  assert.equal(await checkToggle(paused, async () => [enabled]), "enabledStatus")
  assert.equal(writes, 1)
})

test("旧快照和启停回执同轮返回仍重新读取；查证只发一次写入，发布后到达的刷新也不丢失", async () => {
  for (const first of ["read", "save", "publish"]) {
    const old = Promise.withResolvers(), receipt = Promise.withResolvers()
    let reads = 0, writes = 0
    const seen = []
    const reader = scheduleReader(() => ++reads === 1 ? old.promise : Promise.resolve([enabled]), rows => {
      seen.push(rows[0].revision)
      if (first === "publish" && rows[0] === paused) receipt.resolve()
    })
    const poll = reader.run()
    const result = submitToggle({ save() { writes++; return receipt.promise } }, paused, reader.refresh)
    if (first === "save") receipt.resolve()
    old.resolve([paused])
    if (first === "read") receipt.resolve()
    assert.equal(await result, "enabledStatus", first)
    await poll
    assert.equal(reads, 2)
    assert.equal(writes, 1)
    assert.equal(seen.at(-1), enabled.revision)
    reader.stop()
  }
})

test("到期详情和启用被拒只在编辑器能展示日期时提供调整有效期", () => {
  for (const plan of [paused, { ...enabled, next: 0 }]) {
    assert.equal(toggleRecovery("noFuture", plan, true), "adjustValidity")
    assert.equal(toggleRecovery("noFuture", plan, false), "edit")
    const once = { ...plan, rule: "once", at: 900 }
    assert.equal(toggleRecovery("noFuture", once, false), "adjustValidity")
    assert.equal(toggleRecovery("noFuture", { ...once, at: 0 }, false), "edit")
    const adaptive = { ...once, rule: "adaptive", originSession: "chat", newChat: false }
    assert.equal(toggleRecovery("noFuture", adaptive, false), "adjustValidity")
    assert.equal(toggleRecovery("noFuture", { ...adaptive, newChat: true }, false), "edit")
  }
})

test("明确拒绝按原因提供可执行操作；内部错误与未识别回执不解除保存核对", async () => {
  for (const error of [new Error("unexpected_unsupported"), rpc("schedule_conflict", -32603), rpc("model_unavailable", -32000),
    new Error("schedule_unconfirmed"), "invalid_schedule", null]) assert.equal(scheduleSaveRejection(error), undefined)
  const cases = [
    [rpc("schedule_no_future_run"), "noFuture", "adjustValidity"],
    [rpc("schedule_review_required", -32600), "reviewRequired", "taskRecords"],
    [rpc("model_unavailable"), "invalidModel", "edit"], [rpc("unsupported_thinking_effort"), "invalidEffort", "edit"],
    [rpc("session_unavailable"), "originUnavailable", "edit"], [rpc("invalid_schedule"), "invalidSchedule", "edit"],
    [rpc("schedule_attachment_unavailable"), "schedule_attachment_unavailable", "edit"],
    [rpc("schedule_attachment_limit"), "attachmentLimit", "edit"], [rpc("permission_denied", -32600), "saveRejected", "refresh"],
    [new Error("schedule_attachment_unsupported"), "attachmentUnsupported", "edit"],
    [new Error("schedule_sample_unsupported"), "starters.onboarding.unavailable", "edit"],
    [new Error("schedule_fixed_zone_unsupported"), "fixedZoneUnsupported", "refresh"],
    [new Error("schedule_media_unsupported"), "mediaUnsupported", "refresh"],
  ]
  for (const [error, reason, action] of cases) {
    const result = await submitToggle({ async save() { throw error } }, paused, async () => [paused])
    assert.equal(result, reason)
    assert.equal(toggleRecovery(result, paused, true), action)
  }
  for (const lang of SUPPORTED_LANGUAGES) {
    const text = locales[lang]
    for (const key of [...cases.flatMap(([, reason, action]) => [reason, action]), "conflict", "checkToggle", "toggleUnconfirmed",
      "disconnected", "enabledStatus", "paused", "newerPlan", "reloadPlan", "checkingNext", "previewError"]) {
      assert.ok(key.split(".").reduce((obj, k) => obj[k], text).trim(), lang + ":" + key)
    }
    assert.ok(text.instructionLimit.includes("{{limit}}"))
  }
})

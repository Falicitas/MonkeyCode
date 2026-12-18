import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import {
  filterPlans, nextScheduleTime, readSchedulePlans, scheduleRule, supportsSchedules,
  runDetailReason, runLabels, runReason, runReasonText, scheduleDetailTiming,
  latestRun, readAttachmentPreviews, readScheduleRuns, runStatus, scheduleAttachmentImage, scheduleAttachments,
  canTogglePlan, checkScheduleSave, scheduleReader, scheduleSaveRejection, togglePlanInput,
} from "../src/lib/device-schedules.ts"
import { instructionSteps } from "../src/lib/schedule-instructions.ts"

const plan = { id: "a", revision: 1, name: "周报", prompt: "收集 PR", enabled: true,
  project: "", model: "", newChat: true, notice: "all", effort: "default",
  next: 0, zone: "Asia/Shanghai", rule: "5", clock: "17:00" }

test("仅在设备协商远程任务和可用的会话 HTTP 读取后开放任务列表", () => {
  const schedules = { version: 1, httpReads: true }
  const sessionReads = { version: 1, maxBytes: 256 * 1024 * 1024 }
  assert.equal(supportsSchedules({ schedules, sessionReads }), true)
  for (const invalid of [null, {}, { schedules }, { sessionReads },
    { schedules: { version: 1 }, sessionReads }, { schedules: { ...schedules, version: 2 }, sessionReads },
    { schedules, sessionReads: { ...sessionReads, maxBytes: 0 } },
    { schedules, sessionReads: { ...sessionReads, maxBytes: sessionReads.maxBytes + 1 } },
  ]) assert.equal(supportsSchedules(invalid), false)
})

test("无效记录不能伪装成没有任务，重复编号、异常时区或时间戳拒绝展示", () => {
  assert.deepEqual(readSchedulePlans([]), [])
  for (const invalid of [null, {}, [plan, plan], [null], ...[
    { next: -1 }, { next: 8.65e15 }, { revision: 0 }, { enabled: "false" }, { prompt: {} },
    { zone: "" }, { displayZone: "unknown" }, { color: [] }, { newChat: undefined }, { model: null },
    { startDate: "2026-02-29" }, { endDate: "2026-6" }, { startDate: "2026-13-01" },
    { zoneMode: "fixed", followDeviceZone: true }, { mediaModels: { video: false } },
    { frozenBuiltinTools: { whitelist: [null] } },
  ].map(change => [{ ...plan, ...change }])]) assert.throws(() => readSchedulePlans(invalid))
})

test("任务名和指令与状态组合筛选，数量始终按完整列表计算，已无下次运行不等于暂停", () => {
  const paused = { ...plan, id: "b", enabled: false, name: "AI 早报", prompt: "摘要" }
  const plans = readSchedulePlans([plan, paused])
  assert.deepEqual(filterPlans(plans, "active", " pr "), { matches: [plan], counts: { all: 2, active: 1, paused: 1 } })
  assert.deepEqual(filterPlans(plans, "paused", "ai").matches, [paused])
  assert.deepEqual(filterPlans(plans, "active", "ai").matches, [])
  assert.deepEqual(filterPlans(plans, "all", "").matches, plans)
})

test("启停使用原版本并保留全部配置，不把设备生成的下次时间和显示时区写回", () => {
  const original = {
    ...plan, next: 100, revision: 4, displayZone: "Europe/Berlin", zoneMode: "fixed", originSession: "chat",
    expert: "helper", resources: "[]", frozenBuiltinTools: { whitelist: [], blacklist: ["tool"] },
    mediaModels: { image: "image", video: "video" }, attachments: [{ uri: "schedule-attachment:1", name: "资料.pdf" }],
    endClock: "19:00", startDate: "2026-01-01", endDate: "2026-12-31", extra: "保留未来字段",
  }
  const [current] = readSchedulePlans([original])
  const { id, revision, next, displayZone, enabled, ...spec } = original
  const input = togglePlanInput(current)
  assert.deepEqual(input, { id, revision, enabled: false, spec })
  assert.equal(current.enabled, true)
  assert.equal(current.next, 100)
  const capabilities = { attachments: true, fixedTimeZone: true, mediaModels: true }
  assert.doesNotThrow(() => checkScheduleSave(input, capabilities))
  for (const field of Object.keys(capabilities)) {
    assert.throws(() => checkScheduleSave(input, { ...capabilities, [field]: false }), /unsupported/)
  }
  assert.equal(canTogglePlan(plan), false)
  assert.throws(() => togglePlanInput(plan), /schedule_no_future_run/)
  assert.equal(togglePlanInput({ ...plan, enabled: false }).enabled, true)
  const conflict = Object.assign(new Error("schedule_conflict"), { code: -32600 })
  assert.match(locales["zh-CN"][scheduleSaveRejection(conflict)], /变更/)
})

test("写入回执和连续通知使在途旧读取失效，直到最新快照返回才结束刷新", async () => {
  const reads = [], applied = []
  const reader = scheduleReader(() => {
    const pending = Promise.withResolvers()
    reads.push(pending)
    return pending.promise
  }, result => applied.push(result))
  const first = reader.run()
  const afterSave = reader.refresh()
  reader.refresh()
  assert.equal(reads.length, 1)
  reads[0].resolve("旧版")
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(applied, [])
  assert.equal(reads.length, 2)
  reader.run()
  reads[1].resolve("新版")
  assert.equal(await afterSave, "新版")
  assert.equal(await first, "新版")
  assert.deepEqual(applied, ["新版"])
  const late = reader.run()
  reader.stop()
  reads[2].resolve("上一设备")
  await late
  assert.deepEqual(applied, ["新版"])
})

test("发布时收到的强制刷新必须完成，读取同步失败不锁死读口，停止后不再发布", async () => {
  const seen = []
  let reads = 0, joined
  const reader = scheduleReader(() => {
    if (++reads === 1) throw new Error("读取失败")
    return Promise.resolve(reads)
  }, value => {
    seen.push(value)
    if (value === 2) { joined = reader.refresh(); reader.refresh() }
    if (value === 4) { reader.refresh(); reader.stop() }
  })
  assert.equal(await reader.run(), undefined)
  const second = reader.run()
  assert.equal(await second, 3)
  assert.equal(joined, second)
  assert.equal(await reader.run(), undefined)
  assert.equal(await reader.refresh(), undefined)
  assert.deepEqual(seen, [undefined, 2, 3, 4])
  assert.equal(reads, 4)
})

test("频率区分间隔、星期和自定义规则，不将复杂表达式简化为单个时刻", () => {
  assert.equal(scheduleRule("cron:5 9 * * 1-5"), "周一至周五 · 09:05")
  assert.equal(scheduleRule("cron:0 0 * * 7"), "每周日 · 00:00")
  assert.equal(scheduleRule("cron:0 9,17 * * 1-5"), "自定义规则")
  assert.equal(scheduleRule("interval:25m"), "每 25 分钟")
  assert.equal(scheduleRule("5"), "每周五")
})

test("下一次运行按显示时区的日历比较，覆盖夏令时与午夜", () => {
  const now = Date.parse("2026-03-08T04:30:00Z")
  const next = Date.parse("2026-03-08T07:30:00Z")
  assert.equal(nextScheduleTime(next, "America/New_York", now), "明天 03:30")
  assert.equal(nextScheduleTime(next, "Asia/Shanghai", now), "今天 15:30")
})

test("详情按显示时区跨年，间隔起点仍取原计划当地时间，聊天来源和 cron 不重复时刻", () => {
  const now = Date.parse("2026-12-31T23:30Z")
  const current = { ...plan, next: Date.parse("2027-01-01T00:05Z"), displayZone: "America/New_York" }
  const detail = scheduleDetailTiming(current, "en-US", now)
  assert.equal(detail.zone, "America/New_York")
  assert.deepEqual(detail.stamp, { month: "Dec", day: "31" })
  assert.equal(detail.nextText.replaceAll(" ", " "), "today at 7:05 PM")
  assert.equal(detail.rule.replaceAll(" ", " "), "Every Friday · 5:00 PM · Asia/Shanghai")
  const interval = { ...current, rule: "interval:5m", startDate: "2027-01-01", clock: "00:05" }
  assert.equal(scheduleDetailTiming(interval, "en-US", now).rule.replaceAll(" ", " "),
    "Every 5 minutes · Starts January 1, 2027 at 12:05 AM · Asia/Shanghai")
  assert.equal(scheduleDetailTiming({ ...current, originSession: "chat" }, "zh-CN", now).rule, "每周五 · Asia/Shanghai · 来自对话")
  assert.equal(scheduleDetailTiming({ ...current, rule: "cron:5 9 * * 1-5" }, "zh-CN", now).rule, "周一至周五 · 09:05 · Asia/Shanghai")
})

test("详情十语覆盖运行、指令、十二类附件、预览与恢复，暂停不展示过期日期戳", () => {
  const kinds = "archive audio code config file image pdf sheet slides terminal text video".split(" ")
  const next = Date.parse("2026-12-31T16:05Z")
  const current = { ...plan, next, rule: "interval:15m", startDate: "2026-11-01" }
  for (const language of SUPPORTED_LANGUAGES) {
    const text = locales[language]
    const detail = scheduleDetailTiming(current, language, next - 600000)
    assert.equal(detail.stamp.month, new Intl.DateTimeFormat(language, { timeZone: plan.zone, month: "short" }).format(next))
    assert.equal(detail.stamp.day, new Intl.NumberFormat(language).format(1))
    assert.ok(detail.rule.includes(new Intl.DateTimeFormat(language, { timeZone: "UTC", dateStyle: "long", timeStyle: "short" }).format(Date.parse("2026-11-01T17:00Z"))))
    assert.doesNotMatch(detail.rule + detail.nextText, /[{]{2}|undefined/)
    const paused = scheduleDetailTiming({ ...current, enabled: false }, language)
    assert.equal(paused.stamp, undefined)
    assert.equal(paused.nextText, text.noNext)
    assert.deepEqual(Object.keys(text.attachmentGroup).sort(), kinds)
    for (const kind of kinds) assert.ok(text.attachmentGroup[kind].trim(), language + kind)
    for (const key of ["timing", "enabledStatus", "lastRun", "recent", "noRunRecord", "runReadFailed", "statusUnavailable",
      "prompt", "attachmentHeading", "attachmentPreview", "removeAttachment", "restoreAttachments", "schedule_attachment_unavailable",
      ...Object.values(runLabels)]) assert.ok(text[key]?.trim(), language + key)
  }
})

const run = { id: "r", plan: "a", name: "周报", status: "completed", due: 20, started: 22,
  session: "chat", detail: "", manual: false }

test("详情按计划时间取最近一次，不能混入其他任务或把读取失败当成空历史", () => {
  const rows = readScheduleRuns([run, { ...run, id: "earlier", due: 10, started: 40 }], "a")
  assert.equal(latestRun(rows), run)
  assert.equal(latestRun([]), undefined)
  assert.throws(() => readScheduleRuns([run], "b"))
  for (const change of [{ due: -1 }, { manual: 0 }, { sessionStatus: "success" }, { sessionStatus: "constructor" }, { notStarted: 1 }]) {
    assert.throws(() => readScheduleRuns([{ ...run, ...change }], "a"))
  }
})

test("运行状态优先采用可信的会话回执，未开始、待核查或不可读不标为完成", () => {
  assert.equal(runStatus(run), "idle")
  assert.equal(runStatus({ ...run, sessionStatus: "interrupted" }), "interrupted")
  assert.equal(runStatus({ ...run, sessionStatus: "idle", sessionStatusUnavailable: true }), undefined)
  assert.equal(runStatus({ ...run, status: "failed", notStarted: true }), undefined)
  for (const status of ["unknown", "queued", "skipped", "missed"]) assert.equal(runStatus({ ...run, status }), undefined)
  assert.equal(runStatus({ ...run, status: "failed" }), "error")
  assert.equal(runStatus({ ...run, status: "failed", detail: "adaptive_decision_missing" }), "idle")
})

test("详情区分未能读取附件、离线错过和未知错误，不能使用任意设备文本选择翻译或推断成功", () => {
  const missing = { ...run, notStarted: true, status: "failed", detail: "schedule_attachment_unavailable" }
  assert.equal(runDetailReason(missing), "schedule_attachment_unavailable")
  assert.equal(runStatus(missing), undefined)
  assert.equal(runDetailReason({ ...missing, status: "missed", detail: "offline" }), "offline")
  assert.equal(runDetailReason({ ...missing, status: "queued", detail: "" }), "queued")
  for (const detail of ["status_success", "translation:common.close", "constructor", "unknown_code"]) {
    assert.equal(runDetailReason({ ...missing, detail }), "notRun")
  }
  assert.equal(runDetailReason({ ...missing, sessionStatusUnavailable: true }), "statusUnavailable")
  assert.equal(runDetailReason({ ...missing, sessionStatus: "error" }), undefined)
  assert.equal(runDetailReason({ ...missing, notStarted: false }), undefined)
  assert.equal(runLabels[runStatus(run)], "status_success")
})

test("设备允许的十二种引擎原因、验收失败和自动跟进原因在十语中各有独立文案", () => {
  const engine = ["engine_cancelled", "engine_timeout", "engine_no_result", "engine_internal", "session_running", "session_missing",
    "context_overflow", "tool_name_rejected", "upstream_unauthorized", "upstream_rate_limited", "upstream_rejected", "upstream_unavailable"]
  const verification = ["schedule_verification_limit", "schedule_verification_missing", "schedule_verification_timeout",
    "schedule_review_service_error", "schedule_review_cancelled", "schedule_review_invalid_report", "schedule_review_truncated",
    "schedule_requirements_unmet", "adaptive_decision_missing"]
  for (const detail of [...engine, ...verification]) {
    const failed = { ...run, status: "failed", detail }
    assert.equal(runReason(failed), detail)
    assert.equal(runStatus(failed), detail === "adaptive_decision_missing" ? "idle" : "error")
    for (const lang of SUPPORTED_LANGUAGES) {
      const text = locales[lang][detail]
      assert.ok(text?.trim(), lang + ":" + detail)
      assert.notEqual(text, locales[lang].engine_reported_failure)
      assert.doesNotMatch(text, /[{]{2}/)
    }
  }
  for (const lang of SUPPORTED_LANGUAGES) assert.equal(new Set(engine.map(key => locales[lang][key])).size, 12)
})

test("只允许精确且符合回执状态的原因，未知值不借用翻译键或覆盖可信会话结果", () => {
  const reason = (status, detail, patch) => runReason({ ...run, status, detail, ...patch })
  for (const detail of ["status_success", "translation:common.close", "activity.stage.files", "__proto__", "constructor", "queued", "engine_timeout: 私有文本", "engine_timeout "]) {
    assert.equal(reason("failed", detail), "engine_reported_failure")
    assert.equal(reason("failed", detail, { notStarted: true }), "notRun")
    assert.equal(reason("completed", detail), undefined)
  }
  assert.equal(reason("failed", ""), undefined)
  assert.equal(reason("failed", "upstream_rejected", { sessionStatusUnavailable: true }), "statusUnavailable")
  assert.equal(reason("completed", "max_turn_requests"), "max_turn_requests")
  assert.equal(reason("completed", "engine_internal"), undefined)
  assert.equal(reason("unknown", "missing_receipt"), "turn_unconfirmed")
  assert.equal(reason("unknown", "turn_unconfirmed", { session: "" }), "unknown")
  assert.equal(reason("unknown", "interrupted"), "interrupted")
  assert.equal(reason("unknown", "interrupted", { sessionStatus: "idle" }), undefined)
  assert.equal(reason("reviewed", "turn_unconfirmed"), undefined)
  assert.equal(reason("skipped", "session_busy"), "session_busy")
  assert.equal(reason("missed", "offline", { notStarted: true }), "offline")
  assert.equal(reason("cancelled", ""), "cancelled")
})

test("离线回执只按设备确认的次数在十语展示；旧记录不猜、非离线和手动运行不套用次数", () => {
  const missed = { ...run, status: "missed", detail: "offline", notStarted: true, session: "" }
  for (const lang of SUPPORTED_LANGUAGES) {
    const text = locales[lang]
    assert.ok(text.offlineMissed.includes("{{count}}"))
    for (const count of [1, 6, 1234]) {
      const [row] = readScheduleRuns([{ ...missed, missedCount: count }])
      assert.equal(runReasonText(row, lang), text.offlineMissed.replace("{{count}}", count.toLocaleString(lang)))
      assert.equal(runStatus(row), undefined)
    }
    for (const patch of [{}, { missedCount: 0 }, { missedCount: 8, manual: true }])
      assert.equal(runReasonText({ ...missed, ...patch }, lang), text.offline)
    assert.equal(runReasonText({ ...missed, missedCount: 7, detail: "" }, lang), text.missed)
    assert.equal(runReasonText({ ...missed, missedCount: 7, sessionStatusUnavailable: true }, lang), text.statusUnavailable)
    assert.equal(runReasonText({ ...run, missedCount: 7 }, lang), undefined)
  }
  for (const missedCount of [1.5, -1, "7", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => readScheduleRuns([{ ...missed, missedCount }]))
})

test("任务详情仅展示快照或旧文件名，预览不使用外部地址", () => {
  const files = ["C:\\工作\\周报.xlsx", "/tmp/report.pdf"]
  const attachments = [{ name: "封面.png", uri: "plan-attachment:cover" }]
  assert.deepEqual(scheduleAttachments({ ...plan, files }).map(f => f.name), ["周报.xlsx", "report.pdf"])
  assert.deepEqual(scheduleAttachments({ ...plan, files, attachments }), attachments)
  assert.throws(() => readSchedulePlans([{ ...plan, attachments: [{ ...attachments[0], preview: { image: {} } }] }]))
  const jpeg = "data:image/jpeg;base64,AA=="
  const images = readAttachmentPreviews({ cover: jpeg, local: "file:///tmp/cover.png", bad: "data:image/svg+xml;base64,AA==" })
  assert.deepEqual([...images], [["cover", jpeg]])
})

test("编辑器与详情只用本附件的 JPEG 缩略图，默认模型启停不回传预览", () => {
  const jpeg = "data:image/jpeg;base64,AA==", other = "data:image/jpeg;base64,AQ=="
  const file = { name: "封面.png", uri: "schedule-attachment:cover" }
  const inline = { ...file, preview: { image: jpeg } }
  const images = readAttachmentPreviews({ [file.uri]: other })
  assert.equal(scheduleAttachmentImage(inline, images), jpeg)
  assert.equal(scheduleAttachmentImage(file, images), other)
  assert.equal(scheduleAttachmentImage({ ...file, uri: "schedule-attachment:another" }, images), undefined)
  for (const image of ["file:///tmp/cover.png", "data:image/svg+xml;base64,AA==", "data:image/jpeg;base64,", jpeg + "#invalid"]) {
    const invalid = { ...file, preview: { image } }
    assert.equal(scheduleAttachmentImage(invalid), undefined)
    assert.equal(scheduleAttachmentImage(invalid, images), other)
    assert.equal(readAttachmentPreviews({ [file.uri]: image }).size, 0)
  }
  const input = togglePlanInput({ ...plan, next: 100, attachments: [inline] })
  assert.deepEqual(input.spec.attachments, [file])
  assert.equal(inline.preview.image, jpeg)
})

test("分步指令保留引文和括号中的分隔符，混合格式保留原文", () => {
  assert.deepEqual(instructionSteps("1. 查名单\r\n2. 核对\r\n3. 发消息", false)?.items, ["查名单", "核对", "发消息"])
  const prompt = "周报：先核对（先登记；再筛选）；再发送「先阅读；再回复」。发送后确认。"
  assert.deepEqual(instructionSteps(prompt, true), {
    lead: "周报：", items: ["先核对（先登记；再筛选）；", "再发送「先阅读；再回复」。", "发送后确认。"],
  })
  assert.equal(instructionSteps(prompt, false), null)
  for (const text of ["1. 查名单\n  子段\n2. 发送", "发送以下文字：先核对；再发送。", "先发送“未闭合；再检查。", "先发送；最后核对（原始内容"]) {
    assert.equal(instructionSteps(text, true), null)
  }
})

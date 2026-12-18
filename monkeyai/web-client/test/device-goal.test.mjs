import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import i18n from "i18next"
import { friendlyError, errorSummary } from "../src/lib/device-chat-errors.ts"
import { composerActivity } from "../src/lib/device-composer-state.ts"
import {
  changeGoal, goalCommand, goalDuration, goalEditConflict, goalInputIssue, goalStatus, parseGoalBudget,
  readGoal, readGoalBudget, saveGoalBudget, supportsGoals,
} from "../src/lib/device-goal.ts"
import { sidebarActivity } from "../src/lib/device-sidebar-activity.ts"
import { slashQuery } from "../src/lib/device-skills.ts"
import { readTurn, stopTarget } from "../src/lib/device-turn.ts"
import { createSession, directory, hasReplyContent, readHistory, sessionFieldFeed } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"

const locales = JSON.parse(readFileSync(new URL("../src/i18n/goal.json", import.meta.url), "utf8"))
const zh = locales["zh-CN"]
test.before(() => i18n.init({ lng: "zh-CN", resources: { "zh-CN": { goal: zh } } }))

test("编辑目标只拦截正文冲突，状态换代或自己的保存回执不误报", () => {
  assert.equal(goalEditConflict("旧正文", "草稿", "旧正文"), false)
  assert.equal(goalEditConflict("旧正文", " 草稿 ", "草稿"), false)
  assert.equal(goalEditConflict("旧正文", "草稿", "其他修改"), true)
  assert.equal(goalEditConflict("旧正文", "旧正文", "其他修改"), true)
})

const snapshot = (fields = {}) => ({
  goal_id: "g", generation: 1, state_version: 5, is_current: true, status: "active",
  objective: "修复登录并通过测试", active_seconds: 12,
  effective_limits: { token_budget: 50000 }, usage: { charged_tokens: 12500 }, ...fields,
})

test("协商目标能力，斜杠候选和内置命令不混入普通聊天", () => {
  for (const version of [undefined, 0, 1, 2, "1"]) {
    assert.equal(supportsGoals({ agentCapabilities: { _meta: { goalMode: { version } } } }), version === 1)
  }
  assert.equal(supportsGoals({}), false)
  assert.equal(slashQuery("/go", 3, 3, true), "go")
  assert.equal(slashQuery("/goal", 5, 5, true), "goal")
  assert.equal(slashQuery("/goal", 5, 5, false), null)
  assert.equal(slashQuery("/goal 任务", 8, 8, true), null)
  assert.deepEqual(goalCommand("  /goal  ", false), { action: "arm" })
  assert.deepEqual(goalCommand("/goal  第一行\n第二行 ", false), { action: "create", objective: "第一行\n第二行" })
  for (const action of ["pause", "resume", "clear"]) {
    assert.deepEqual(goalCommand("/goal " + action, false), { action })
    assert.deepEqual(goalCommand(action, true), { action: "create", objective: action })
  }
  for (const text of ["/goalkeeper", "/compact", "解释 /goal", "继续说"]) assert.equal(goalCommand(text, false), undefined)
})

test("设置目标拒绝引用和附件，按 Unicode 码点计长，不能覆盖已有目标或抢占运行中会话", () => {
  const full = "𠮷".repeat(4000)
  assert.equal(goalInputIssue(true, false, false, 0, 0, full), undefined)
  assert.equal(goalInputIssue(true, false, false, 0, 0, " " + full + "  "), undefined)
  assert.equal(goalInputIssue(true, false, false, 0, 0, full + "字"), "tooLong")
  assert.equal(goalInputIssue(true, false, false, 0, 1), "noCommand")
  assert.equal(goalInputIssue(true, false, false, 1, 0), "noAttachments")
  assert.equal(goalInputIssue(true, true, false, 0, 0), "existing")
  assert.equal(goalInputIssue(true, false, true, 0, 0), "unavailable")
  assert.equal(goalInputIssue(false, false, false, 0, 0), "unavailable")
})

test("创建和编辑都先去掉首尾空白，再校验并发送最多 4000 个码点", async () => {
  const full = "𠮷".repeat(4000)
  const sent = []
  const channel = { canWrite: true, request: async (_, params) => {
    sent.push(params.objective)
    return { goal: snapshot({ objective: params.objective, state_version: 6 }) }
  } }
  for (const action of ["create", "edit"]) {
    const submit = text => changeGoal(channel, "s", action === "edit" ? snapshot() : null, action, text, () => {})
    await submit("  " + full + "\n")
    await assert.rejects(submit(full + "字 "), /invalid_goal_objective/)
  }
  assert.deepEqual(sent, [full, full])
})

test("目标草稿按会话隔离，刷新可恢复，退出模式保留正文，不生成待发送记录", t => {
  const store = new Map(), prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    setItem: (k, v) => store.set(k, v), getItem: k => store.get(k), removeItem: k => store.delete(k),
  } })
  t.after(() => { if (prior) Object.defineProperty(globalThis, "localStorage", prior); else delete globalThis.localStorage })
  const key = draftKey("u", "m", "s", "")
  composerDrafts().update(key, { text: "继续跟进", goalArmed: true })
  const drafts = composerDrafts()
  assert.equal(drafts.read(key).goalArmed, true)
  assert.equal(drafts.read(draftKey("u", "m", "other", "")).text, "")
  drafts.update(key, { goalArmed: undefined })
  const restored = composerDrafts().read(key)
  assert.equal(restored.text, "继续跟进")
  assert.equal(goalCommand(restored.text, restored.goalArmed), undefined)
  assert.equal(restored.pending, undefined)
})

test("新会话先确认能力，再走目标专用请求；每次修改都携带上次的目标和代次", async () => {
  const calls = [], requests = new Set()
  let initial, current, response
  const channel = { canWrite: true, request: async (method, params) => {
    calls.push(method)
    if (method === "session/new") {
      assert.equal(params._meta.projectId, "p")
      assert.equal(params._meta.model, "model")
      return { sessionId: "s", _meta: { goal: null, goalModeAvailable: true } }
    }
    assert.equal(method, "_monkeyai/session/goal")
    assert.equal(params.sessionId, "s")
    assert.match(params.requestId, /^[\da-f-]{36}$/)
    requests.add(params.requestId)
    assert.equal(params.expectedGoalId, current?.goal_id)
    assert.equal(params.expectedGeneration, current?.generation)
    assert.equal(params.objective, ["create", "edit"].includes(params.action) ? response.objective : undefined)
    return { goal: response }
  } }
  const id = await createSession(channel, { id: "p", cwd: "/work" }, { mode: "auto" }, { model: "model" }, "", [], meta => { initial = meta })
  assert.deepEqual(initial, { goal: null, goalModeAvailable: true })
  current = initial.goal
  for (const [action, next] of [
    ["create", snapshot()], ["pause", snapshot({ status: "paused", state_version: 6 })],
    ["edit", snapshot({ objective: "更新目标", generation: 2, state_version: 7, status: "paused" })],
    ["resume", snapshot({ generation: 2, state_version: 8 })], ["clear", null],
  ]) {
    response = next
    await changeGoal(channel, id, current, action, next?.objective, receipt => {
      assert.equal(receipt.session, id)
      assert.equal(receipt.previous, current)
      current = receipt.goal
    })
    assert.equal(current, next)
  }
  assert.equal(requests.size, 5)
  assert.deepEqual(calls, ["session/new", ...Array(5).fill("_monkeyai/session/goal")])
})

test("编辑后原样保存或只改首尾空白不触发引擎换代，也不伪造回执", async () => {
  const channel = { canWrite: true, request: async () => assert.fail("不应发送请求") }
  const goal = snapshot({ current_execution_id: crypto.randomUUID(), objective: "第一行\n第二行" })
  for (const text of [goal.objective, "  " + goal.objective + "\n"]) {
    assert.equal(await changeGoal(channel, "s", goal, "edit", text, assert.fail), goal)
  }
  await assert.rejects(changeGoal(channel, "s", goal, "edit", "  ", assert.fail), /invalid_goal_objective/)
})

test("运行中改文只写一次 edit；回执仍指向旧执行，旧轮结束后新轮仍归同一目标", async () => {
  const first = crypto.randomUUID(), second = crypto.randomUUID(), fields = sessionFieldFeed()
  const original = snapshot({ phase: "running", current_execution_id: first })
  const edited = snapshot({ ...original, objective: "更新后的目标", generation: 2, state_version: 6 })
  const calls = [], channel = { canWrite: true, request: async (method, params) => {
    calls.push({ method, ...params })
    return { goal: edited, execution_stopped: false }
  } }
  fields.snapshot({ status: "running", executionId: first, goal: original }, 10)
  let turn
  await changeGoal(channel, "s", original, "edit", " 更新后的目标 ", receipt => { turn = fields.receipt(receipt).turn })
  assert.deepEqual(calls, [{ method: "_monkeyai/session/goal", sessionId: "s", action: "edit", requestId: calls[0].requestId,
    expectedGoalId: "g", expectedGeneration: 1, objective: edited.objective }])
  assert.deepEqual(turn.goalPause, { id: "g", generation: 2 })
  assert.equal(stopTarget(channel, "s", turn), undefined)
  const runnable = { ...edited, phase: "runnable", current_execution_id: undefined, state_version: 7 }
  fields.update({ eventSeq: 11, state: { goal: runnable } })
  const end = fields.update({ eventSeq: 12, finish: true, state: { status: "interrupted", executionId: null } })
  assert.equal(end.turn.status, "interrupted")
  assert.equal(goalStatus(end.goal), "active")
  assert.equal(composerActivity(end), undefined)
  assert.equal(stopTarget(channel, "s", end.turn), undefined)
  fields.update({ eventSeq: 13, state: { executionId: second } })
  const start = fields.update({ eventSeq: 14, state: { status: "running" } })
  assert.equal(start.activityExecutionId, second)
  assert.equal(stopTarget(channel, "s", start.turn), undefined)
  const next = fields.update({ eventSeq: 15, state: { goal: { ...edited, current_execution_id: second, state_version: 8 } } })
  assert.equal(next.activityExecutionId, second)
  assert.equal(composerActivity(next), "running")
  assert.deepEqual(next.turn.goalPause, { id: "g", generation: 2 })
  assert.equal(stopTarget(channel, "s", next.turn), undefined)
  assert.equal(fields.receipt({ previous: original, goal: edited }), undefined)
})

test("中断原文保留，普通停止和出错仍可见，下一轮不沿用旧错误", async () => {
  const page = await readHistory({ history: async () => ({ session: { id: "s", status: "interrupted" },
    messages: [{ id: "old", role: "assistant", parts: [{ type: "error", reason: "engine_cancelled", rawError: "context canceled" }] }],
  }) }, "s")
  const part = page.messages[0].parts[0]
  assert.equal(part.raw, "context canceled")
  assert.equal(errorSummary(part.text), "已停止回复")
  assert.equal(hasReplyContent(page.messages[0]), false)
  for (const goal of [undefined, snapshot({ status: "paused" }), snapshot({ phase: "running" }), snapshot({ phase: "runnable", is_current: false })]) {
    assert.equal(composerActivity({ status: "interrupted", goal }), "interrupted")
  }
  assert.equal(composerActivity({ status: "error", goal: snapshot({ phase: "runnable" }) }), "error")
  const fields = sessionFieldFeed()
  assert.equal(fields.snapshot({ status: "error", lastError: "engine_timeout" }, 1).sessionError, "engine_timeout")
  assert.equal(fields.update({ eventSeq: 3, state: { status: "running" } }).sessionError, "")
  assert.equal(fields.update({ eventSeq: 2, state: { lastError: "engine_timeout" } }), undefined)
  assert.equal(fields.update({ eventSeq: 4, state: { status: "error", lastError: "engine_internal" } }).sessionError, "engine_internal")
})

test("写入失败仅回读一次，回读不重放提交；只读、断线和无效输入不写入", async () => {
  const calls = [], latest = snapshot({ state_version: 8 })
  let confirmed
  const channel = { canWrite: true, request: async (_, params) => {
    calls.push(params)
    if (params.action === "get") return { goal: latest }
    throw new Error("offline")
  } }
  const create = (ch, prior = null, text = "目标") => changeGoal(ch, "s", prior, "create", text, r => { confirmed = r.goal })
  await assert.rejects(create({ ...channel, canWrite: false }), /goal_mode_unavailable/)
  await assert.rejects(create({ ...channel, connectionSignal: AbortSignal.abort() }), /goal_mode_unavailable/)
  await assert.rejects(create(channel, latest), /goal_exists/)
  await assert.rejects(create(channel, null, " "), /invalid_goal_objective/)
  assert.equal(calls.length, 0)
  await assert.rejects(create(channel), /offline/)
  assert.deepEqual(calls.map(c => c.action), ["create", "get"])
  assert.deepEqual(calls[1], { sessionId: "s", action: "get" })
  assert.equal(confirmed, latest)
})

for (const first of ["快照", "推送"]) {
  test("清空快照覆盖旧目标推送，允许后续新建：先收到" + first, () => {
    const fields = sessionFieldFeed()
    const old = { eventSeq: 4, state: { goal: snapshot() } }
    fields.reading()
    if (first === "推送") fields.update(old)
    assert.equal(fields.snapshot({ status: "idle", goal: null }, 5).goal, null)
    assert.equal(fields.update(old), undefined)
    const goal = snapshot({ goal_id: "new", state_version: 7 })
    assert.equal(fields.receipt({ previous: null, goal }).goal, goal)
    assert.equal(fields.update({ eventSeq: 6, state: { goal: null } }).goal, null)
    assert.equal(fields.update({ eventSeq: 7, state: { goal: snapshot({ state_version: 9 }) } }).goal.state_version, 9)
  })
}

test("历史、推送和控制回执按持久版本合并；迟到的空值和旧目标不能清除或复活新目标", () => {
  const fields = sessionFieldFeed(), original = snapshot(), next = snapshot({ goal_id: "new", state_version: 9 })
  fields.reading()
  fields.update({ eventSeq: 4, state: { goal: original } })
  const page = fields.snapshot({ status: "idle", goal: null, goalModeAvailable: true }, 3)
  assert.equal(page.goal, original)
  assert.equal(page.goalModeAvailable, true)
  fields.reading()
  assert.equal(fields.receipt({ previous: original, goal: next }).goal, next)
  assert.equal(fields.snapshot({ status: "idle", goal: null }, 8).goal, next)
  assert.equal(fields.update({ eventSeq: 10, state: { goal: original, status: "running" } }).goal, next)
  assert.equal(fields.receipt({ previous: original, goal: null }), undefined)
  const cleared = snapshot({ goal_id: "new", state_version: 10, is_current: false })
  assert.equal(fields.update({ eventSeq: 7, state: { goal: cleared } }).goal, cleared)
  assert.equal(fields.receipt({ previous: next, goal: original }), undefined)
  assert.equal(fields.update({ eventSeq: 11, state: { goal: null } }).goal, null)
  assert.equal(fields.update({ eventSeq: 12, state: { goal: next } }), undefined)
  assert.equal(readGoal({}), undefined)
  assert.equal(readGoal(snapshot({ usage: {} })), undefined)
  assert.equal(readGoal(null), null)
})

test("只有目标自己的执行轮次使用暂停，暂停中或收尾中不降级为取消；普通聊天可独立停止", () => {
  const executionId = crypto.randomUUID(), channel = { canWrite: true }
  const turn = fields => readTurn({ status: "running", executionId, goal: snapshot({ current_execution_id: executionId, ...fields }) }, 8)
  assert.deepEqual(turn({}).goalPause, { id: "g", generation: 1 })
  for (const fields of [{}, { status: "paused" }, { is_current: false }]) assert.equal(stopTarget(channel, "s", turn(fields)), undefined)
  const ordinary = turn({ current_execution_id: crypto.randomUUID() })
  assert.equal(ordinary.goalPause, undefined)
  assert.deepEqual(stopTarget(channel, "s", ordinary), { field: "executionId", id: executionId })
})

test("历史保留目标输入标识；目录只投影摘要，自动轮次与暂停不报完成，普通轮次正常提醒", async () => {
  const summary = (status, state_version) => ({ status, state_version, is_current: true })
  const ch = {
    request: async m => m === "_monkeyai/projects/list" ? [] : { sessions: [
      { sessionId: "s", _meta: { goalSummary: summary("active", 5), status: "running" } },
    ] },
    history: async () => ({ session: { id: "s", goal: null, goalModeAvailable: true }, messages: [
      { id: "u-goal-one", role: "user", parts: [{ type: "text", text: "目标原文" }] },
    ] }),
  }
  const page = await readHistory(ch, "s")
  assert.equal(page.messages[0].id, "u-goal-one")
  assert.equal(page.messages[0].recallText, "目标原文")
  assert.equal(page.goal, null)
  const { sessions: [s] } = await directory(ch)
  assert.equal(s.goalStatus, "active")
  assert.equal(s.goalVersion, 5)
  const tracker = sidebarActivity()
  tracker.list([s], 0)
  let seq = 0
  const notify = (status, goalSummary, finish = false) => {
    tracker.observe("s", { eventSeq: ++seq, state: status ? { status } : {}, finish, goalSummary })
    return tracker.get(s).result
  }
  assert.equal(notify("idle", undefined, true), undefined)
  assert.equal(notify(undefined, summary("complete", 4)), undefined)
  assert.equal(notify(undefined, summary("complete", 6)), "success")
  for (const status of ["paused", "blocked", "usage_limited", "budget_limited"]) {
    notify("running", summary("active", seq + 10))
    notify(undefined, summary(status, seq + 10))
    assert.equal(notify("idle", undefined, true), undefined)
    notify("running", undefined)
    assert.equal(notify("idle", undefined, true), "success")
  }
})

test("等待、暂停、清除时区分收尾状态，时间显示使用本地化单位", () => {
  assert.equal(goalStatus(snapshot({ wait: { reason: "等待任务" } })), "waiting")
  assert.equal(goalStatus(snapshot({ status: "paused", current_execution_id: "running" })), "pausing")
  assert.equal(goalStatus(snapshot({ is_current: false, current_execution_id: "running" })), "ending")
  assert.equal(goalStatus(snapshot({ is_current: false })), null)
  for (const [seconds, text] of [[0, "0s"], [59, "59s"], [60, "1m"], [3660, "1h 1m"]]) assert.equal(goalDuration(seconds, "en-US"), text)
})

test("目标回执独立于普通轮次序号：保留准备中的停止标识，侧栏忽略旧列表但接收较新目标版本", () => {
  const fields = sessionFieldFeed(), channel = { canWrite: true }, id = crypto.randomUUID()
  fields.snapshot({ status: "idle", goal: null }, 12)
  const paused = snapshot({ status: "paused" })
  const { turn } = fields.receipt({ previous: null, goal: paused })
  assert.deepEqual(stopTarget(channel, "s", turn, { channel, id, session: "s", seq: 12 }), { field: "preparationId", id })
  const sidebar = sidebarActivity(), s = { id: "s", status: "idle", goalStatus: "paused", goalVersion: 5 }
  const started = sidebar.version
  sidebar.goal("s", snapshot({ state_version: 6 }))
  sidebar.list([s], started)
  sidebar.observe("s", { eventSeq: 20, state: { status: "idle" }, finish: true })
  assert.equal(sidebar.get(s).result, undefined)
  sidebar.observe("s", { eventSeq: 19, state: { status: "running", goal: snapshot({ status: "complete", state_version: 7 }) } })
  assert.equal(sidebar.get(s).status, "idle")
  assert.equal(sidebar.get(s).result, "success")
})

test("目标设置首次挂载取消后立即重挂，新面板仍能收到同一次配置读取的结果", async () => {
  const first = new AbortController(), next = new AbortController()
  let reads = 0
  const channel = {
    connectionSignal: new AbortController().signal,
    async skillConfig(sync, signal) {
      assert.equal(sync, false)
      reads++
      await Promise.resolve()
      signal.throwIfAborted()
      return { goals: { default_token_budget: 50000 } }
    },
  }
  const canceled = assert.rejects(readGoalBudget(channel, first.signal), { name: "AbortError" })
  first.abort()
  const current = readGoalBudget(channel, next.signal)
  await canceled
  assert.equal(await current, 50000)
  assert.equal(reads, 1)
})

test("预算只接受正安全整数，兼容本地数字；清空恢复系统默认，版本回执须读到足够新的配置", async () => {
  for (const value of ["１２３", "\u200f١٢٣", "۱۲۳", " 123 "]) assert.equal(parseGoalBudget(value), 123)
  for (const value of ["0", "-1", "2.3", "1e3", "5,000", "9007199254740992"]) assert.equal(parseGoalBudget(value), undefined)
  assert.equal(parseGoalBudget("  "), null)
  const signal = new AbortController().signal, sent = []
  const channel = {
    canWrite: true,
    skillConfig: async sync => {
      assert.equal(sync, false)
      return { goals: { default_token_budget: 200000000 }, viewRevision: 8 }
    },
    request: async (method, params) => {
      assert.equal(method, "_monkeyai/config/goals/set")
      sent.push(params)
      return params.default_token_budget === null ? { _meta: { configRead: { viewRevision: 8 } } } : { goals: params }
    },
  }
  assert.equal(await readGoalBudget(channel, signal), 200000000)
  assert.equal(await saveGoalBudget(channel, 1200, signal), 1200)
  assert.equal(await saveGoalBudget(channel, null, signal), 200000000)
  await assert.rejects(readGoalBudget(channel, signal, 9), /unavailable/)
  await assert.rejects(saveGoalBudget(channel, 0, signal))
  await assert.rejects(saveGoalBudget({ ...channel, canWrite: false }, 9, signal))
  assert.deepEqual(sent, [{ default_token_budget: 1200 }, { default_token_budget: null }])
})

test("各语言完整覆盖目标状态、预算、错误与用量；设备错误和历史摘要共用译文", () => {
  const keys = obj => Object.entries(obj).flatMap(([name, v]) => typeof v === "string" ? [name] : keys(v).map(k => name + "." + k)).sort()
  assert.equal(Object.keys(locales).length, 10)
  for (const locale of Object.values(locales)) assert.deepEqual(keys(locale), keys(locales["en-US"]))
  assert.equal(zh.label, "目标")
  assert.equal(zh.mode, "目标模式")
  assert.equal(friendlyError("stale_goal"), zh.errors.stale_goal)
  assert.equal(errorSummary("token_budget: reached"), zh.stopReasons.token_budget)
  assert.equal(friendlyError("未知错误"), "未知错误")
})

test("目标换轮的独立错误只显示客户端摘要和详情，已有回复的消息仍保留页脚", async () => {
  const reason = "stale_goal: goal changed during execution"
  const rawError = reason + "\n"
  const error = { type: "error", reason, rawError }
  const page = await readHistory({ history: async () => ({
    session: { id: "s", status: "running", goal: snapshot({ generation: 2 }), lastError: reason, lastErrorInTranscript: true },
    messages: [
      { id: "old", role: "assistant", startedAt: 1000, endedAt: 19000, parts: [error] },
      { id: "next", role: "assistant", parts: [{ type: "text", text: "已开始执行" }, error] },
    ],
  }) }, "s")
  const part = page.messages[0].parts[0]
  assert.equal(page.sessionError, "")
  assert.equal(part.raw, rawError)
  assert.equal(hasReplyContent(page.messages[0]), false)
  assert.equal(hasReplyContent(page.messages[1]), true)
  const expected = "目标状态与本次执行不一致。请核对当前目标后再继续。"
  assert.equal(errorSummary(part.text), expected)
  assert.equal(errorSummary("Error: " + reason), expected)
  assert.equal(friendlyError("CodedError: stale_goal"), expected)
  assert.equal(errorSummary("日志中包含 " + reason), "日志中包含 " + reason)
})

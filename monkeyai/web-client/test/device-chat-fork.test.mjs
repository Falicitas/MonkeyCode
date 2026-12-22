import assert from "node:assert/strict"
import test from "node:test"
import { chatFork, forkable, forkMenuState, forkTail, forkWorkspace } from "../src/lib/device-chat-fork.ts"
import { directory, ensureForkSession, readHistory, transcriptFeed, dispatchHistoryNotice, appendTranscriptChunk } from "../src/lib/device-workspace.ts"

const answer = { role: "assistant", id: "a", endedAt: 15, parts: [{ type: "text", text: "回答" }] }
const target = { userId: "u", machineId: "m", serverId: "server" }
const result = { sessionId: "child", _meta: { createdAt: "2026-12-22" } }
function setup(t, request, tail = assert.fail) {
  const items = new Map(), previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: k => items.get(k), setItem: (k, v) => items.set(k, v), removeItem: k => items.delete(k),
  } })
  t.after(() => previous ? Object.defineProperty(globalThis, "sessionStorage", previous) : delete globalThis.sessionStorage)
  return () => chatFork({ request, canWrite: true, interactions: { deleted: () => false },
    chatFork: { user: "u", machine: "m", server: "server", canReadFiles: true, tail } }, "source")
}

const row = { id: "source", status: "idle", cwd: "/repo", updatedAt: "2026-12-22", isDefaultWorkspace: false }
function channelForMenu(request = assert.fail, tail = assert.fail) {
  return { canWrite: true, request, interactions: { deleted: () => false },
    chatFork: { user: "u", machine: "m", server: "server", canReadFiles: true, tail } }
}

test("冷启动及重复展开分支只做本地判定，定时任务和普通会话规则一致", () => {
  const ch = channelForMenu()
  for (const scheduledSession of [true, false]) {
    for (const status of ["idle", "running", "created", "interrupted", "error"]) {
      const local = forkMenuState(ch, { ...row, scheduledSession, status })
      assert.equal(local.available, status === "idle")
      assert.equal(local.canWorktree, status === "idle")
    }
  }
  for (const extra of [{ missing: true }, { lastAnswer: "" }]) {
    assert.equal(forkMenuState(ch, { ...row, ...extra }).available, false)
  }
  assert.equal(forkMenuState(ch, { ...row, isDefaultWorkspace: true }).canWorktree, false)
  ch.chatFork.canReadFiles = false
  assert.equal(forkMenuState(ch, row).available, true)
  assert.equal(forkMenuState(ch, row).canWorktree, false)
  ch.canWrite = false
  assert.equal(forkMenuState(ch, row).available, false)
})

test("工作树判定按连接和目录隔离，过期后不沿用旧结论", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 })
  let checks = 0
  const ch = channelForMenu(async () => { checks++; return { cwd: row.cwd, git: false } })
  await forkWorkspace(ch, row.id, new AbortController().signal)
  for (let i = 0; i < 10; i++) assert.equal(forkMenuState(ch, { ...row, id: "same" + i }).canWorktree, false)
  assert.equal(forkMenuState(ch, { ...row, cwd: "/other" }).workspace, "unchecked")
  assert.equal(forkMenuState(channelForMenu(), row).workspace, "unchecked")
  t.mock.timers.tick(60_001)
  assert.equal(forkMenuState(ch, row).workspace, "unchecked")
  assert.equal(checks, 1)
})

test("点击后核对末条时已加锁；共享模式不查 Git，不写入旧边界或禁用回答", async t => {
  setup(t, assert.fail)
  let reads = 0, last = answer
  const calls = []
  const ch = channelForMenu(async (method, p) => { calls.push([method, p._meta.chatFork]); return result },
    async id => { reads++; return { session: { id }, messages: [last], newerCursor: null } })
  const fork = chatFork(ch, row.id)
  const click = (selected = row) => fork.run(undefined, "shared", false, id => id === "child", selected)
  await Promise.all([click(), click()])
  assert.equal(reads, 1)
  assert.deepEqual(calls, [["session/new", { source: row.id, answer: "a", destination: "shared" }]])
  await assert.rejects(click({ ...row, lastAnswer: "older" }), /已变化/)
  last = { ...answer, forkBlocked: true }
  await assert.rejects(click(), /最终回答/)
  assert.equal(forkMenuState(ch, row).available, false)
  assert.equal(forkMenuState(ch, { ...row, updatedAt: "later" }).available, true)
  assert.equal(fork.pending(), undefined)
  assert.equal(calls.length, 1)
})

test("点击独立工作树才核对目录；目录不可用时不发创建请求", async t => {
  setup(t, assert.fail)
  const requests = []
  const ch = channelForMenu(async method => { requests.push(method); return { cwd: row.cwd, forkWorktree: false } },
    async id => ({ session: { id }, messages: [answer], newerCursor: null }))
  const fork = chatFork(ch, row.id)
  await assert.rejects(fork.run(undefined, "worktree", false, assert.fail, row), /不支持/)
  assert.deepEqual(requests, ["_monkeyai/session/workspace"])
  assert.equal(forkMenuState(ch, row).canWorktree, false)
  assert.equal(forkMenuState(ch, row).available, true)
  assert.equal(fork.pending(), undefined)
})

test("点击后按所选行的最终回答判定，不用侧栏状态或定时标记覆盖历史边界", async t => {
  let reads = 0, page
  const menu = setup(t, assert.fail, async id => {
    assert.equal(id, "source")
    reads++
    return page
  })()
  const signal = new AbortController().signal
  assert.equal(reads, 0)
  for (const scheduledSession of [true, false]) {
    page = { session: { id: "source", scheduledSession, status: "idle" }, messages: [answer], newerCursor: null }
    for (const status of ["idle", "interrupted", "running", "error"]) {
      page.session.status = status
      assert.equal(await menu.menuTarget(signal), "a")
    }
    page.session.status = "interrupted"
    page.messages = [{ ...answer, forkBlocked: true }]
    assert.equal(await menu.menuTarget(signal), undefined)
    page.messages = []
    assert.equal(await menu.menuTarget(signal), undefined)
  }
})

test("菜单关闭或换行后丢弃迟到的可分支答复", async t => {
  const controller = new AbortController()
  const menu = setup(t, assert.fail, async (id, signal) => {
    assert.equal(signal, controller.signal)
    controller.abort()
    return { session: { id }, messages: [answer], newerCursor: null }
  })()
  assert.equal(await menu.menuTarget(controller.signal), undefined)
})

test("侧栏只认所选会话的最后一条完整答复，不回退到上一轮", () => {
  const page = { session: { id: "other" }, messages: [answer], newerCursor: null }
  assert.equal(forkTail(page, "other"), "a")
  assert.equal(forkTail(page, "current"), "")
  for (const newerCursor of [undefined, "next"]) assert.equal(forkTail({ ...page, newerCursor }, "other"), "")
  for (const messages of [[], [answer, { ...answer, role: "user" }], [answer, { ...answer, forkBlocked: true }],
    [answer, { ...answer, endedAt: undefined }]]) assert.equal(forkTail({ ...page, messages }, "other"), "")
})

test("历史和实时回执都拒绝不可分支、插话、未结束及用户消息", async () => {
  assert.equal(forkable(answer), "a")
  assert.equal(forkable(answer, true), "")
  assert.equal(forkable({ ...answer, endedAt: undefined }), "")
  assert.equal(forkable({ ...answer, role: "user" }), "")
  const history = await readHistory({ history: async () => ({ session: { id: "s", status: "idle" },
    messages: [{ ...answer, forkBlocked: true }] }) }, "s")
  assert.equal(history.messages[0].forkBlocked, true)
  let view = { messages: [{ ...answer, endedAt: undefined }], older: null }
  dispatchHistoryNotice("_monkeyai/session/state", { sessionId: "s", eventSeq: 1, state: {}, finish: false,
    messageTimings: [{ id: "a", endedAt: 15, forkBlocked: true }] }, "s", transcriptFeed(),
    c => { view = appendTranscriptChunk(view, c) }, () => {}, false)
  assert.equal(view.messages[0].endedAt, 15)
  assert.equal(forkable(view.messages[0]), "")
})

for (const mode of ["shared", "worktree"]) test(mode + " 只提交所选历史边界，重复点击不重复写入", async t => {
  const calls = [], opened = []
  const create = setup(t, async (method, params) => { calls.push([method, params]); return result })
  const click = () => create().run("a", mode, false, id => !!opened.push(id))
  await Promise.all([click(), click()])
  assert.deepEqual(calls, [["session/new", { cwd: "", mcpServers: [], _meta: {
    operationId: calls[0][1]._meta.operationId, chatFork: { source: "source", answer: "a", destination: mode } } }]])
  assert.deepEqual(opened, ["child"])
  assert.equal(create().pending(), undefined)
})

test("断线后只查询同一编号；拒绝跨设备回执，恢复后跳转", async t => {
  let writes = 0, operationId, correct = false
  const create = setup(t, async (method, p) => {
    if (method === "session/new") { writes++; operationId = p._meta.operationId; throw Error("offline") }
    assert.equal(method, "_monkeyai/operations/get")
    assert.equal(p.operationId, operationId)
    return { version: 1, state: "completed", operationId, method: "session/new", result, sessionId: "child",
      target: correct ? target : { ...target, machineId: "other" } }
  })
  await assert.rejects(create().run("a", "shared", false, assert.fail), /尚未确认/)
  assert.equal(await create().menuTarget(new AbortController().signal), undefined)
  assert.equal(create().pending().operationId, operationId)
  await assert.rejects(create().run("b", "worktree", false, assert.fail), /尚未确认/)
  correct = true
  await create().run(undefined, "shared", true, id => id === "child", { ...row, status: "interrupted" })
  assert.equal(writes, 1)
  assert.equal(create().pending(), undefined)
})

test("工作树必须由设备明确允许；文件权限缺失时不发请求", async () => {
  const signal = new AbortController().signal
  const channel = { chatFork: { canReadFiles: false }, request: assert.fail }
  assert.equal(await forkWorkspace(channel, "s", signal), "denied")
  channel.chatFork.canReadFiles = true
  for (const [info, expected] of [[{}, "unavailable"], [{ git: true }, "unavailable"], [{ forkWorktree: true }, "ready"],
    [{ forkWorktreeReason: "worktree_checkout_filter_unsupported" }, "filtered"]]) {
    channel.request = async () => info
    assert.equal(await forkWorkspace(channel, "s", signal), expected)
  }
})

test("创建回执先补充新会话和项目，不复制定时标记、不覆盖已到达的摘要", async t => {
  const original = { id: "source", title: "原聊天", cwd: "/blog", projectId: "project", scheduledSession: true }
  const create = setup(t, async () => ({ sessionId: "child", _meta: { title: "设备返回的标题" } }))
  let sessions = [original]
  await create().run("a", "shared", false, (id, data) => {
    sessions = ensureForkSession(sessions, id, data)
    return true
  })
  assert.deepEqual(sessions.map(s => s.id), ["child", "source"])
  assert.equal(sessions[0].projectId, "project")
  assert.equal(sessions[0].cwd, "/blog")
  assert.equal(sessions[0].title, "设备返回的标题")
  assert.equal(sessions[0].scheduledSession, undefined)
  assert.equal(sessions[1], original)
  assert.equal(ensureForkSession(sessions, "child", { source: "source", mode: "shared", meta: {} }), sessions)
  const [tree] = ensureForkSession(sessions, "tree", { source: "source", mode: "worktree", meta: { cwd: "/independent" } })
  assert.equal(tree.cwd, "/independent")
  assert.equal(tree.projectId, "")
})

test("共享默认目录的无标题分支不展示 chat-UUID，保留真实标题和普通项目目录", async () => {
  const name = "chat-" + crypto.randomUUID(), cwd = "/profile/workspaces/" + name
  const rows = [{ sessionId: "source", cwd, _meta: { isDefaultWorkspace: true }, title: "原会话" },
    { sessionId: "fork", cwd, _meta: { isDefaultWorkspace: false } },
    { sessionId: "named", title: "命名的分支", cwd }, { sessionId: "user", cwd: "/project/" + name }]
  const { sessions } = await directory({ request: m => m === "session/list" ? { sessions: rows } : [] })
  assert.deepEqual(sessions.map(s => s.title), ["原会话", "新建会话", "命名的分支", name])
  assert.equal(sessions[1].untitled, true)
  assert.equal(sessions[1].isDefaultWorkspace, true)
})

test("精简回执只读核对原分叉点，未确认不能重建", async t => {
  let point = "other", writes = 0
  const create = setup(t, async (method, p) => {
    if (method === "session/new") { writes++; return { sessionId: "child" } }
    return { version: 1, method: "session/new", operationId: p.operationId, state: "completed", target,
      sessionId: "child", result: { sessionId: "child" } }
  }, async id => ({ session: { id }, newerCursor: null, messages: [{ ...answer, id: point }] }))
  await assert.rejects(create().run("a", "shared", false, assert.fail), /尚未确认/)
  point = "a"
  await create().run("b", "shared", true, id => id === "child")
  assert.equal(writes, 1)
  assert.equal(create().pending(), undefined)
})

test("明确失败按运行时原因显示并解除锁，不将普通会话当分支", async t => {
  let error, response
  const create = setup(t, async (method, p) => {
    if (method === "session/new") {
      if (response) return response
      throw new Error("request failed")
    }
    return { version: 1, state: "failed", operationId: p.operationId, method: "session/new", target, error }
  }, async id => ({ session: { id }, newerCursor: null, messages: [] }))
  for (const [reason, pattern] of [["fork_engine_unsupported", /更新/], ["fork_boundary_unavailable", /历史记录/],
    ["chat_worktree_missing", /找不到/], ["remote_host_unsupported", /远程/]]) {
    error = { code: -32602, message: "Invalid params", data: { reason } }
    await assert.rejects(create().run("a", "shared", false, assert.fail), pattern)
    assert.equal(create().pending(), undefined)
  }
  response = { sessionId: "empty", _meta: { cwd: "/" } }
  await assert.rejects(create().run("a", "shared", false, assert.fail), /更新/)
})

test("旧引擎明确拒绝时不重放建聊，也不遗留无法查询的操作", async t => {
  const calls = []
  const create = setup(t, async method => {
    calls.push(method)
    throw Object.assign(new Error("fork_engine_unsupported"), { rejected: true, code: -32603 })
  })
  await assert.rejects(create().run("a", "shared", false, assert.fail), /更新/)
  assert.deepEqual(calls, ["session/new"])
  assert.equal(create().pending(), undefined)
})

test("迟到回执不强行跳转，原会话号、错实例、未知状态均不能解除未决操作", async t => {
  let receipt, writes = 0
  const create = setup(t, async (method, params) => {
    if (method === "session/new") { writes++; return result }
    return { version: 1, state: "completed", operationId: params.operationId, method: "session/new", target,
      result, sessionId: "child", ...receipt }
  })
  await assert.rejects(create().run("a", "worktree", false, () => false), /尚未确认/)
  for (receipt of [{ sessionId: "source", result: { ...result, sessionId: "source" } }, { state: "running" },
    { state: "outcome_unknown" }, { operationId: "foreign" }, { target: { ...target, serverId: "other" } },
    { target: { ...target, userId: "other" } }, { method: "session/delete" }]) {
    await assert.rejects(create().run("a", "worktree", true, assert.fail), /尚未确认/)
  }
  receipt = {}
  await create().run("a", "worktree", true, id => id === "child")
  assert.equal(writes, 1)
  assert.equal(create().pending(), undefined)
})

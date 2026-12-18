import assert from "node:assert/strict"
import test from "node:test"
import {
  applySidebarAction,
  createDeviceFolder,
  folderChild,
  readSidebarFolder,
  sidebarDeleteIssue,
  sidebarDeleteLimit,
} from "../src/lib/device-sidebar-actions.ts"
import { sidebarActivity } from "../src/lib/device-sidebar-activity.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }

test("定时会话删除只接受当前目录的完整选择；确认期间开始执行的原聊天和历史会话阻止整批删除", () => {
  const updatedAt = "2026-12-18T10:00:00Z"
  const rows = ["current", "previous", "origin"].map(id => ({ id, updatedAt, status: "idle",
    scheduledSession: id === "current", previousScheduleSession: id === "previous" }))
  const ids = rows.map(s => s.id)
  assert.equal(sidebarDeleteIssue(ids, undefined), "chatReadFailed")
  for (const invalid of [[], [""], [" "], [...ids, "missing"], [...ids, ids[0]]])
    assert.equal(sidebarDeleteIssue(invalid, rows), "chatReadFailed")
  for (const id of ids) {
    const activity = sidebarActivity()
    activity.list(rows, 0)
    const check = () => sidebarDeleteIssue(ids, rows, chat => activity.get(chat).status)
    assert.equal(check(), undefined)
    const started = activity.version
    activity.history(id, { eventSeq: 2, turn: { status: "running" } }, updatedAt)
    activity.list(rows, started)
    assert.equal(check(), "session_running")
    activity.observe(id, { eventSeq: 3, state: { status: "idle", updatedAt }, finish: true })
    assert.equal(check(), undefined)
    activity.observe(id, { eventSeq: 4, state: { status: "running", updatedAt } })
    assert.equal(check(), "session_running")
    activity.history(id, { eventSeq: 3, turn: { status: "idle" } }, updatedAt)
    assert.equal(check(), "session_running")
  }
  for (const status of ["created", "idle", "interrupted", "error"]) assert.equal(sidebarDeleteIssue(ids, rows, () => status), undefined)
  assert.equal(sidebarDeleteIssue(ids, rows, () => ""), "chatReadFailed")
})

test("定时长组超过设备 200 项时整批拒绝，不替用户截取、拆批或改用工作区删除", async () => {
  const sessions = Array.from({ length: 201 }, (_, i) => ({ id: "s-" + i, status: "idle", scheduledSession: true }))
  const selected = sessions.map(s => s.id), sent = []
  const action = ids => applySidebarAction({ canWrite: true, async request(method, params) {
    sent.push([method, params]); return { deleted: params.sessionIds, failed: [] }
  } }, { kind: "delete", ids, operationId: "operation" })
  assert.equal(sidebarDeleteLimit, 200)
  assert.equal(sidebarDeleteIssue(selected, sessions), "chatReadFailed")
  await assert.rejects(action(selected))
  assert.deepEqual(sent, [])
  const chosen = selected.slice(0, sidebarDeleteLimit)
  assert.equal(sidebarDeleteIssue(chosen, sessions), undefined)
  assert.deepEqual((await action(chosen)).succeeded, chosen)
  assert.deepEqual(sent, [["_monkeyai/sessions/delete", { sessionIds: chosen, _meta: { operationId: "operation" } }]])
  assert.equal(selected.length, 201)
  for (const { sidebar } of Object.values(locales)) assert.ok(sidebar.selectFirst.includes("{{limit}}"))
})

test("单项与批量删除只发原会话和操作号，绝不删除工作区；仅完整回执中的成功项可清除关联结果", async () => {
  const calls = [], operationId = crypto.randomUUID()
  const send = (ids, result, signal) => applySidebarAction({ canWrite: true, connectionSignal: signal,
    request: async (method, params) => { calls.push([method, params]); return result },
  }, { kind: "delete", operationId, ids })
  const ids = ["schedule", "origin"]
  for (const invalid of [[], [""], ["schedule", "schedule"]]) await assert.rejects(send(invalid))
  await assert.rejects(send(ids, undefined, AbortSignal.abort()))
  assert.deepEqual(calls, [])
  const single = { sessionId: ids[0], deleted: true }
  assert.deepEqual(await send([ids[0]], single), { succeeded: [ids[0]], failures: [] })
  const batch = { deleted: [ids[0]], failed: [{ sessionId: ids[1], reason: "busy" }] }
  assert.deepEqual(await send(ids, batch), { succeeded: [ids[0]], failures: [{ id: ids[1], reason: "busy" }] })
  assert.deepEqual(calls, [
    ["session/delete", { sessionId: ids[0], _meta: { operationId } }],
    ["_monkeyai/sessions/delete", { sessionIds: ids, _meta: { operationId } }],
  ])
  for (const invalid of [{}, { ...single, deleted: false }, { ...single, sessionId: ids[1] }]) await assert.rejects(send([ids[0]], invalid))
  for (const invalid of [{}, { ...batch, deleted: [] }, { ...batch, deleted: ids }, { ...batch, deleted: ["unknown"] }])
    await assert.rejects(send(ids, invalid))
  assert.equal(calls.length, 9)
})

test("十语删除会话确认区别于删除任务与删除运行，批量保留数量", () => {
  for (const [lang, d] of Object.entries(locales)) {
    for (const key of ["deleteTitle", "deleteManyTitle", "deleteDesc", "deleteManyDesc"]) assert.ok(d.sidebar[key]?.trim(), lang + key)
    assert.ok(d.sidebar.deleteManyTitle.includes("{{count, number}}"))
    assert.equal(new Set([d.sidebar.deleteTitle, d.confirmDelete, d.confirmRemoveRun]).size, 3)
  }
})

test("批量整理逐项报告结果，可以只重试失败的会话", async () => {
  const sent = []
  const ch = {
    canWrite: true,
    async request(method, params) {
      assert.equal(method, "_monkeyai/session/flags")
      sent.push(params.sessionId)
      if (params.sessionId === "B" && sent.length === 2)
        throw new Error("设备忙")
      return { pinned: false, archivedAt: "2026-10-10T08:00:00.000Z" }
    },
  }
  const op = {
    kind: "flag",
    ids: ["A", "B", "C"],
    field: "archived",
    value: true,
  }
  const result = await applySidebarAction(ch, op)
  assert.deepEqual(result, {
    succeeded: ["A", "C"],
    failures: [{ id: "B", reason: "设备忙" }],
  })
  assert.deepEqual(
    await applySidebarAction(ch, {
      ...op,
      ids: result.failures.map((f) => f.id),
    }),
    { succeeded: ["B"], failures: [] }
  )
  assert.deepEqual(sent, ["A", "B", "C", "B"])
})

test("归档、撤销与置顶必须核实设备最终状态，状态不符或回执残缺不重投", async () => {
  const archive = { pinned: false, archivedAt: "2026-10-10T08:00:00.000Z" }
  const active = { pinned: false, archivedAt: null }
  for (const [field, value, confirmed, invalid] of [
    ["archived", true, archive, [active, { ...archive, pinned: true }, { ...archive, archivedAt: "1" }, { ...archive, archivedAt: "invalid" }]],
    ["archived", false, active, [archive, { pinned: false }, { ...active, archivedAt: "" }]],
    ["pinned", true, { ...active, pinned: true }, [active, { ...active, pinned: 1 }]],
    ["pinned", false, active, [{ ...active, pinned: true }, { archivedAt: null }]],
  ]) {
    const replies = [confirmed, ...invalid, null, undefined, {}, { ...confirmed, sessionId: "other" }]
    const ids = replies.map((_, i) => String(i)), sent = []
    const ch = { canWrite: true, async request(method, params) {
      assert.equal(method, "_monkeyai/session/flags")
      sent.push(params)
      return replies[Number(params.sessionId)]
    } }
    const result = await applySidebarAction(ch, { kind: "flag", ids, field, value })
    assert.deepEqual(result.succeeded, ["0"])
    assert.deepEqual(result.failures.map(f => f.id), ids.slice(1))
    assert.ok(result.failures.every(f => f.unconfirmed))
    assert.deepEqual(sent, ids.map(sessionId => ({ sessionId, [field]: value })))
  }
})

test("缺少目录能力不发请求；返回主目录不沿用旧路径", async () => {
  const requests = []
  const ch = {
    canWrite: true,
    canBrowseFolders: false,
    async request(method, params) {
      assert.equal(method, "_monkeyai/directories/list")
      requests.push(params)
      if (params.path) throw new Error("目录不存在")
      return {
        target: { userId: "u", machineId: "m" },
        path: "/home/u",
        parent: "/home",
        entries: [],
        nextOffset: null,
        revision: "r",
      }
    },
  }
  await assert.rejects(readSidebarFolder(ch, "u", "m", "/old"), /不支持/)
  assert.deepEqual(requests, [])
  ch.canBrowseFolders = true
  await assert.rejects(readSidebarFolder(ch, "u", "m", "/old"), /目录不存在/)
  assert.equal((await readSidebarFolder(ch, "u", "m", "")).path, "/home/u")
  assert.deepEqual(requests, [{ path: "/old" }, {}])
})

test("目录导航沿用设备返回的根、上一级和当前路径；刷新重新读取当前目录", async () => {
  const paths = []
  const roots = [
    { name: "u", path: "/home/u", home: true },
    { name: "/", path: "/" },
  ]
  const ch = {
    canBrowseFolders: true,
    request: async (method, params) => {
      assert.equal(method, "_monkeyai/directories/list")
      paths.push(params.path)
      const path = params.path ?? "/home/u"
      return {
        target: { userId: "u", machineId: "m" },
        path,
        parent: path === "/" ? null : "/home",
        roots,
        entries: [],
        nextOffset: null,
        revision: "r",
      }
    },
  }
  const read = (path) => readSidebarFolder(ch, "u", "m", path)
  const home = await read("")
  assert.equal(home.roots.filter((root) => !root.home).length, 1)
  const root = await read(home.roots.find((root) => !root.home).path)
  assert.equal(root.parent, null)
  const parent = await read(home.parent)
  await read(parent.path)
  assert.deepEqual(paths, [undefined, "/", "/home", "/home"])
})

test("新建文件夹只写一次并返回设备确认的路径；拒绝无权限、非法名称和异设备回执", async () => {
  const requests = []
  const target = { userId: "u", machineId: "m" }
  const ch = {
    canCreateFolders: false,
    request: async (method, params) => {
      requests.push([method, params])
      return { target, path: "/work/验收" }
    },
  }
  const create = (name) => createDeviceFolder(ch, "u", "m", "/work", name)
  await assert.rejects(create("验收"), /授权/)
  ch.canCreateFolders = true
  for (const name of ["", "..", "a/b", "a\\b"])
    await assert.rejects(create(name), /单个/)
  assert.equal(requests.length, 0)
  assert.equal(await create("验收"), "/work/验收")
  assert.deepEqual(requests, [
    ["_monkeyai/directories/create", { path: "/work", name: "验收" }],
  ])
  target.machineId = "other"
  await assert.rejects(create("验收"), /未确认/)
  ch.request = async () => {
    throw new Error("directory_exists")
  }
  await assert.rejects(create("验收"), /directory_exists/)
})

const identity = {
  userId: "aa000000-1111-2222-3333-000000000000",
  machineId: "bb000000-1111-2222-3333-000000000000",
  serverId: "cc000000-1111-2222-3333-000000000000",
}
const { userId, machineId, serverId } = identity
const folder = { target: identity, path: "/docs", parent: "/", roots: [], revision: "r", entries: [], nextOffset: null }

test("目录路径沿用设备的绝对路径和原始空格，子目录只准单层，字节上限包含父路径", () => {
  assert.equal(folderChild("/", "report "), "/report ")
  assert.equal(folderChild("/docs", " 📁 "), "/docs/ 📁 ")
  assert.equal(folderChild("C:\\", "资料"), "C:\\资料")
  assert.equal(folderChild("C:/docs", "资料"), "C:/docs/资料")
  assert.equal(folderChild("\\\\host\\vol", "资料"), "\\\\host\\vol\\资料")
  for (const name of ["目录.", "尾空格 ", "盘符:", "a?b", "a|b"]) assert.equal(folderChild("D:\\test", name), undefined)
  for (const name of ["a/b", "a\\b", "..", "\n", "\ud800", "📁".repeat(4096)]) assert.equal(folderChild("/", name), undefined)
  for (const parent of ["relative", "\\\\host", "C:relative", "/x\0", "/x\r"]) assert.equal(folderChild(parent, "a"), undefined)
})

test("协商后的目录只接受完整的设备身份，拒绝越界分页、重复目录和不合法响应", async () => {
  const entry = { path: "/docs/sub", name: "sub" }
  const ch = { canBrowseFolders: true, folderPageLimit: 2 }
  for (const invalid of [
    { target: { userId, machineId } }, { target: { ...identity, serverId: "wrong" } },
    { target: { ...identity, userId: machineId } }, { target: { ...identity, extra: true } },
    { roots: undefined }, { roots: Array(33).fill(entry) }, { parent: "" }, { path: "./docs" },
    { entries: [entry, entry] }, { entries: [{ ...entry, name: "" }] },
    { entries: [entry, { ...entry, path: "/b" }, { ...entry, path: "/c" }] },
    { revision: "a".repeat(129) }, { nextOffset: 0 }, { nextOffset: 0.5 }, { nextOffset: 2 ** 53 },
  ]) {
    ch.request = async () => ({ ...folder, ...invalid })
    await assert.rejects(readSidebarFolder(ch, userId, machineId, "/docs"))
  }
  ch.request = async () => ({ ...folder, entries: [entry] })
  assert.deepEqual((await readSidebarFolder(ch, userId, machineId, "")).entries, [entry])
})

test("目录读取固定连接内的服务器，定时任务目标冲突后连创建请求也不发出", async () => {
  let calls = 0
  const ch = {
    canBrowseFolders: true, canCreateFolders: true, folderPageLimit: 100,
    schedules: { scope: ["origin", userId, "", machineId] },
    request: async () => {
      calls++
      return { ...folder, target: { ...identity, serverId: calls === 1 ? serverId.toUpperCase() : machineId } }
    },
  }
  await readSidebarFolder(ch, userId, machineId, "")
  ch.schedules.scope[2] = serverId
  await assert.rejects(readSidebarFolder(ch, userId, machineId, "/docs"), /不符/)
  ch.schedules.scope[2] = machineId
  await assert.rejects(createDeviceFolder(ch, userId, machineId, "/docs", "sub"), /授权/)
  assert.equal(calls, 2)
})

test("目录读取取消后丢弃迟到响应，创建回执必须对应原服务器及确切子路径", async () => {
  const caller = new AbortController(), connection = new AbortController()
  let reads = 0
  const ch = { canBrowseFolders: true, canCreateFolders: true, folderPageLimit: 100,
    connectionSignal: connection.signal, schedules: { scope: ["origin", userId, serverId, machineId] },
    request: async (method, args, signal) => {
      reads++
      assert.equal(signal, caller.signal)
      assert.deepEqual(args, { path: "/docs", offset: 17, revision: "r" })
      caller.abort()
      return folder
    },
  }
  const read = () => readSidebarFolder(ch, userId, machineId, "/docs", 17, "r", caller.signal)
  await assert.rejects(read(), { name: "AbortError" })
  await assert.rejects(read(), { name: "AbortError" })
  assert.equal(reads, 1)
  const create = () => createDeviceFolder(ch, userId, machineId, "/docs", "sub")
  for (const reply of [{ path: "/docs/other", target: identity }, { path: "/docs/sub", target: { ...identity, serverId: machineId } }]) {
    ch.request = async () => reply
    await assert.rejects(create(), /未确认/)
  }
  ch.request = async () => { connection.abort(); return { path: "/docs/sub", target: identity } }
  await assert.rejects(create(), /未确认/)
})

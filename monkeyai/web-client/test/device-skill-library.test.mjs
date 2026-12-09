import assert from "node:assert/strict"
import test from "node:test"
import { deviceSkillLibrary, receiveDeviceSkills } from "../src/lib/device-skill-library.ts"
import { bindComposerSkill } from "../src/lib/device-skills.ts"

const flushed = () => new Promise(resolve => setImmediate(resolve))
const key = "skill/server/weekly"
const state = (id, revision = 1, enabled = false) => ({ sessionId: id, instance: 1, configurationRevision: revision,
  preferencesRevision: revision, preferences: { enabled: { [key]: enabled } } })
const directory = (name = "weekly", revision = 1) => ({ viewRevision: revision,
  server: { skills: [{ id: "weekly", resourceId: key, version: "1", name, command_name: "weekly" }] }, resourceSkills: [] })

test("同一连接反复打开 / 和技能面板不读取，切会话只读自己的选择，重连不复用旧授权", async () => {
  const reads = [], sessions = [], abort = new AbortController()
  const ch = { canWrite: true, connectionSignal: abort.signal, skillConfig: async sync => { reads.push(sync); return directory() },
    request: async (method, { sessionId }) => { assert.equal(method, "_monkeyai/session/resources"); sessions.push(sessionId); return state(sessionId) } }
  const lib = deviceSkillLibrary(ch)
  const home = lib.watch(""); const a = lib.watch("a"); await flushed()
  for (let i = 0; i < 8; i++) {
    assert.equal(lib.view("", "", { [key]: true }).catalog.items[0].enabled, true)
    assert.equal(lib.view("a", "").catalog.catalog[0].enabled, false)
  }
  a(); home(); const b = lib.watch("b"); await flushed(); b()
  const again = lib.watch("a"); await flushed()
  assert.deepEqual(reads, [false]); assert.deepEqual(sessions, ["a", "b"])
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("a", 7, true))
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("a", 6, false))
  assert.equal(lib.view("a", "").catalog.items[0].enabled, true); assert.equal(lib.view("b", "").catalog.items[0].enabled, false)
  abort.abort(); again(); assert.equal(lib.view("a", "").catalog, undefined)
  assert.equal(deviceSkillLibrary({ ...ch, connectionSignal: new AbortController().signal }).view("a", "").catalog, undefined)
})

test("并发通知合并、在途目录变化补读，旧会话响应不得盖过推送；只浏览不会启用或下载", async () => {
  const first = Promise.withResolvers(), oldSession = Promise.withResolvers(), reads = []
  const ch = { canWrite: true, skillConfig: async sync => { reads.push(sync); return reads.length === 1 ? first.promise : directory("更新后的技能", 2) },
    request: async method => { assert.equal(method, "_monkeyai/session/resources"); return oldSession.promise } }
  const lib = deviceSkillLibrary(ch), unwatch = lib.watch("s")
  await flushed(); assert.deepEqual(reads, [false]); assert.equal(lib.view("s", "").loading, true)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("s", 2, true))
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {}); receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  first.resolve(directory()); oldSession.resolve(state("s")); await flushed()
  assert.deepEqual(reads, [false, false]); const current = lib.view("s", "")
  assert.equal(current.catalog.items[0].title, "更新后的技能"); assert.equal(current.catalog.items[0].enabled, true)
  receiveDeviceSkills(ch, "_monkeyai/resources/skills/packages/changed", { items: [{ status: "downloading" }] })
  await flushed(); assert.equal(reads.length, 2)
  lib.refresh("s"); await flushed(); assert.equal(reads.at(-1), true)
  unwatch()
})

test("首次解析命令只准备选中的包，使用包中命令名；再选已就绪技能不再下载", async () => {
  const calls = [], config = directory("封面技能")
  delete config.server.skills[0].command_name
  const ch = { canWrite: true, skillConfig: async () => config, request: async (method, p) => {
    calls.push([method, p]); assert.equal(method, "_monkeyai/resources/skills/prepare")
    config.resourceSkills = [{ id: key, version: "1", commandName: "make-cover", name: "封面", invokable: true }]; return {}
  } }
  const lib = deviceSkillLibrary(ch), close = lib.watch(""); await flushed()
  const changes = {}, choose = () => lib.prepare("", "", changes, lib.view("", "", changes).catalog.items[0], (id, enabled) => { changes[id] = enabled }, () => true)
  assert.deepEqual(await choose(), { id: key, command: "make-cover" }); assert.deepEqual(changes, { [key]: true })
  await choose(); assert.deepEqual(calls, [["_monkeyai/resources/skills/prepare", { id: "weekly" }]])
  close()
})

test("已知命令的选择、启用和发送共用已确认的状态；目录撤回后原草稿不可误发", async () => {
  let reads = 0, available = true
  const requests = []
  const ch = { canWrite: true, skillConfig: async () => { reads++; return available ? directory() : { ...directory(), server: { skills: [] } } },
    request: async (method, params) => {
      requests.push(method)
      if (method === "_monkeyai/session/resources") return state("s")
      assert.equal(method, "_monkeyai/session/resources/set"); assert.deepEqual(params.change, { kind: "resource", id: key, enabled: true })
      assert.equal(params._meta.expectedRevision, 1); return state("s", 2, true)
    } }
  const lib = deviceSkillLibrary(ch), close = lib.watch("s"); await flushed()
  const chosen = await lib.prepare("s", "", undefined, lib.view("s", "").catalog.items[0], () => assert.fail(), () => true)
  const bind = () => bindComposerSkill(ch, "s", "", chosen, "/weekly 写周报", undefined, () => true, lib)
  await bind(); await bind()
  assert.deepEqual(requests, ["_monkeyai/session/resources", "_monkeyai/session/resources/set"]); assert.equal(reads, 1)
  available = false; receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await assert.rejects(bind(), /不支持|冲突|重新选择/); assert.equal(reads, 2)
  close()
})

test("历史先报告新配置修订时仅补读会话选择，不接受落后的回执", async () => {
  let configReads = 0, reads = 0
  const ch = { canWrite: true, skillConfig: async () => { configReads++; return directory() },
    request: async () => { reads++; return state("s", 1) } }
  const lib = deviceSkillLibrary(ch); const first = lib.watch("s", 1); await flushed(); first()
  const next = lib.watch("s", 4); await flushed()
  assert.equal(lib.view("s", "").catalog, undefined); assert.match(lib.view("s", "").error, /更新/)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("s", 4, true))
  assert.equal(lib.view("s", "").catalog.items[0].enabled, true); assert.equal(lib.view("s", "").error, "")
  assert.equal(reads, 2); assert.equal(configReads, 1); next()
})

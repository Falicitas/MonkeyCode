import assert from "node:assert/strict"
import test from "node:test"
import { readComposerSkills } from "../src/lib/device-skills.ts"

const config = skills => ({ server: { skills }, resourceSkills: [], resourceSyncStatus: { skills: { state: "ok" } } })
const grilling = { id: "personal", resourceId: "skill/server/personal", name: "grilling", version: "published" }

test("OAuth 回跳后的首次浏览只读设备现有目录，不需要等控制面同步", async () => {
  for (const visible of [[grilling], []]) {
    const channel = { skillConfig: async sync => {
      assert.equal(sync, false, "浏览输入框不应强制同步")
      return config(visible)
    } }
    const view = await readComposerSkills(channel, "", "")
    assert.deepEqual(view.items.map(item => item.title), visible.map(item => item.name))
  }
})

test("尚未初始化时先显示已有快照，同步回来后才加入新技能", async () => {
  const current = { ...config([]), resourceSyncStatus: { skills: { state: "idle" } } }
  const refreshed = Promise.withResolvers(), shown = Promise.withResolvers()
  const calls = []
  const ch = { skillConfig: async sync => { calls.push(sync); return sync ? refreshed.promise : current } }
  const result = readComposerSkills(ch, "", "", false, undefined, { onCurrent: shown.resolve })
  assert.deepEqual((await shown.promise).items, [])
  assert.deepEqual(calls, [false, true])
  refreshed.resolve(config([grilling]))
  assert.equal((await result).items[0].title, "grilling")
})

test("卡住的目录读取有截止时间；上次迟到的回执不会覆盖重试结果", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const hung = Promise.withResolvers()
  let previousSignal, calls = 0, previews = 0
  const ch = { skillConfig: async (_sync, signal) => {
    if (++calls === 1) { previousSignal = signal; return hung.promise }
    return config([grilling])
  } }
  const initial = readComposerSkills(ch, "", "", false, undefined, { onCurrent: () => previews++ })
  const timedOut = assert.rejects(initial, /15 秒.*刷新/)
  t.mock.timers.tick(15_000)
  await timedOut
  assert.equal(previousSignal.aborted, true)
  const result = await readComposerSkills(ch, "", "", true)
  assert.equal(result.items[0].title, "grilling")
  hung.resolve({ ...config([]), resourceSyncStatus: { skills: { state: "idle" } } })
  await Promise.resolve()
  assert.equal(previews, 0)
  assert.equal(calls, 2)
})

test("关闭选择器或断开设备会取消目录和会话读取，不触发技能准备或消息发送", async () => {
  for (const source of ["picker", "connection"]) {
    const connection = new AbortController(), picker = new AbortController()
    let configSignal, sessionSignal
    const ch = {
      connectionSignal: connection.signal,
      skillConfig: async (_sync, signal) => { configSignal = signal; return config([]) },
      request: async (method, params, signal) => {
        assert.equal(method, "_monkeyai/session/resources"); assert.equal(params.sessionId, "s")
        sessionSignal = signal
        return new Promise(() => {})
      },
    }
    const result = readComposerSkills(ch, "s", "", false, undefined, { signal: picker.signal })
    const canceled = assert.rejects(result, { name: "AbortError" })
    ;(source === "picker" ? picker : connection).abort()
    await canceled
    assert.equal(configSignal.aborted, true); assert.equal(sessionSignal.aborted, true)
  }
})

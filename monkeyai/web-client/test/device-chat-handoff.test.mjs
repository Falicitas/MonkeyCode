import test from "node:test"
import assert from "node:assert/strict"
import { conversationFrame, readHistory, recentTranscripts } from "../src/lib/device-workspace.ts"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"
import {
  chatEntry, chatTimeline, queueForChat, readDeviceQueue, readQueueRow, reconcileChatArrival,
} from "../src/pages/client/device-queue-row.ts"
import { atChatBottom, chatBottomAnchor, followChatBottom, revealChatHistory } from "../src/pages/client/device-chat-scroll.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }

const at = Date.UTC(2026, 4, 10, 12)
const text = "这是一条会折叠的长消息。".repeat(22)
const item = (id, extra = {}) => ({ id, text, ...extra })
const arrival = (id, extra = {}) => ({ id, at, optimistic: true, preview: readQueueRow(item(id), {}), ...extra })
const snapshot = (eventSeq, messages, fields = {}) => readDeviceQueue({
  sessionId: "s", eventSeq, queue: { paused: false, messages, ...fields },
}, "s")
const history = async (messages) => (await readHistory({ history: async () => ({
  session: { id: "s" }, messages,
}) }, "s")).messages
const record = (id, extra = {}) => ({ id, at, role: "user", parts: [{ type: "text", text }], ...extra })

test("新建页首发到路由接管始终是同一聊天流，切到别处不借用这次创建", () => {
  const first = { from: "home", session: "", arrival: arrival("a") }
  const created = { from: first.from, session: "s" }
  const pending = chatEntry("home", "", first)
  const handoff = chatEntry("home", "", created)
  const routed = chatEntry("new-route", "s", created)
  assert.equal(pending.first.arrival.preview.text, text)
  assert.equal(chatEntry("home", "", { from: "home", session: "", goal: text }).first.goal, text)
  assert.deepEqual([pending.session, handoff.session, routed.session], ["", "s", "s"])
  assert.equal(pending.key, handoff.key)
  assert.equal(handoff.key, routed.key)
  assert.equal(chatEntry("other", "", created).session, "")
  assert.equal(chatEntry("other", "", first).first, undefined)
  assert.equal(chatEntry("other", "another", created).first, undefined)
  assert.notEqual(chatEntry("other", "another", created).key, routed.key)
})

test("无缓存首屏历史先展示，队列同步前仍锁定输入；重连不用旧通道的队列", () => {
  const channel = {}
  const frame = changes => conversationFrame({ channel, received: [], queueRead: false, localPreview: false, error: "", ...changes })
  assert.equal(frame().queueSource, undefined)
  const watching = { watching: channel }
  assert.equal(frame(watching).queueSource, channel)
  assert.equal(frame({ ...watching, synced: channel }).ready, true)
  assert.equal(frame({ ...watching, synced: channel }).syncing, true)
  assert.equal(frame({ ...watching, queueRead: true }).ready, false)
  const ready = { ...watching, synced: channel, queueRead: true }
  assert.equal(frame(ready).ready, true)
  assert.equal(frame(ready).live, true)
  const reconnect = frame({ ...ready, channel: {} })
  assert.equal(reconnect.live, false)
  assert.equal(reconnect.queueSource, undefined)
  assert.equal(reconnect.ready, true)
  assert.equal(frame({ localPreview: true }).ready, true)
  assert.equal(frame({ error: "读取失败" }).ready, true)
})

test("切回缓存只借用输入区实测高度，历史和队列任一先到都不提前撤掉，错误或同步完成释放", async () => {
  const recent = recentTranscripts(), channel = {}
  const messages = await history([record("m")])
  recent.remember("s", messages)
  recent.measure("s", 265)
  recent.remember("s", messages)
  const frame = changes => conversationFrame({ channel, received: messages, preview: recent.get("s"),
    queueRead: false, localPreview: false, error: "", ...changes })
  for (const state of [{}, { synced: channel }, { queueRead: true }]) {
    const view = frame(state)
    assert.equal(view.ready, true)
    assert.equal(view.replyHeight, 265)
    assert.equal(view.syncing, true)
    assert.deepEqual(view.messages, messages)
  }
  for (const state of [{ synced: channel, queueRead: true }, { error: "历史读取失败" }]) {
    assert.equal(frame(state).replyHeight, undefined)
    assert.equal(frame(state).syncing, false)
  }
  recent.forget("s")
  assert.equal(frame().replyHeight, undefined)
})

test("一条直发在本地、回执、提交位、空队列和正式历史中始终只占原来那一行", async () => {
  const prior = await history([record("old"), record("reply", { role: "assistant" })])
  let a = arrival("a"), links = new Map()
  function frame(q, messages = prior, arrivals = [a]) {
    const view = queueForChat(q, arrivals, [])
    if (arrivals.length) a = reconcileChatArrival(a, { ...view, previews: view.queue.previews })
    const next = chatTimeline(messages, view.queue.previews, arrivals.length ? [a] : [], view.waiting, links)
    links = next.links
    assert.deepEqual(view.waiting, [])
    assert.deepEqual(next.rows.map(r => r.key), ["history:old", "history:reply", "queue:a"])
    const last = next.rows.at(-1)
    assert.equal(last.message.at, at)
    assert.deepEqual(last.message.parts, [{ type: "text", text }])
    return last
  }
  assert.equal(frame(snapshot(1, [])).preview.id, "a")
  a = { ...a, receiptSeq: 4 }
  frame(snapshot(2, [item("a")]))
  frame(snapshot(3, [item("a")], { submittingId: "a" }))
  frame(snapshot(4, [item("a")], { submittingId: "a", submittingMessageId: "echo" }))
  frame(snapshot(5, []))
  // 历史先给了编号但还没有能显示的消息体，也不能让气泡消失。
  frame(snapshot(5, []), [...prior, ...await history([record("echo", { parts: [] })])])
  const landed = [...prior, ...await history([record("echo")])]
  assert.equal(frame(snapshot(5, []), landed).message.id, "echo")
  assert.equal(frame(snapshot(6, []), landed, []).preview, undefined)
})

test("目标输出期间的排队消息在尝试提交、遇忙退回和重试时不离开待发送列表", async () => {
  const reply = await history([record("reply", { role: "assistant" })])
  let a = arrival("a", { optimistic: false })
  function frame(seq, fields) {
    const view = queueForChat(snapshot(seq, [item("a")], fields), [a], [])
    a = reconcileChatArrival(a, { ...view, previews: view.queue.previews })
    const chat = chatTimeline(reply, view.queue.previews, [a], view.waiting, new Map())
    return { waiting: view.waiting, chat: chat.rows.map(r => r.key) }
  }
  const queued = { waiting: ["a"], chat: ["history:reply"] }
  assert.deepEqual(frame(1), queued)
  a = { ...a, receiptSeq: 1 }
  assert.deepEqual(frame(2, { submittingId: "a", preparationId: "p" }), queued)
  assert.deepEqual(frame(3, { submittingId: "a", dispatchingId: "a" }), queued)
  assert.deepEqual(frame(4), queued)
  assert.deepEqual(frame(5, { submittingId: "a" }), queued)
  assert.deepEqual(frame(6, { submittingId: "a", submittingMessageId: "echo" }), {
    waiting: [], chat: ["history:reply", "queue:a"],
  })
})

test("历史比回执早、两条正文相同也不串行，引用与附件跟着各自的消息", async () => {
  const quote = { sessionId: "s", messageId: "source", at, role: "assistant", text: "原文" }
  const local = item("b", { quote, attachments: [{ name: "资料.pdf" }] })
  const arrivals = [arrival("a"), arrival("b", { preview: readQueueRow(local, {}) })]
  const landedA = await history([record("echo1", { queueMessageId: "a" })])
  const first = chatTimeline(landedA, [], arrivals, [], new Map())
  assert.deepEqual([...first.landed], ["a"])
  assert.deepEqual(first.rows.map(r => r.key), ["queue:a", "queue:b"])
  const preview = first.rows[1].message
  assert.equal(preview.parts.find(p => p.type === "file").file.target, "")
  const landedB = await history([record("echo2", { queueMessageId: "b", quote, parts: [
    { type: "file", name: "资料.pdf", uri: "files/doc.pdf" }, { type: "text", text },
  ] })])
  const final = chatTimeline([...landedA, ...landedB], [arrivals[1].preview], [], [], first.links)
  assert.deepEqual(final.rows.map(r => r.key), ["queue:a", "queue:b"])
  assert.deepEqual(final.rows[1].message.references, preview.references)
  assert.equal(final.rows[1].message.parts.find(p => p.type === "file").file.target, "files/doc.pdf")
})

test("权威等待、编辑和结果未确认都留在队列；移除真排队项不留下气泡", () => {
  const a = arrival("a", { receiptSeq: 5 })
  const queued = snapshot(5, [item("a")])
  for (const q of [queued, snapshot(4, [item("a")], { paused: true }),
    snapshot(4, [item("a")], { dispatchingId: "a" }), snapshot(4, [item("a")], { editingIds: ["a"] })]) {
    const view = queueForChat(q, [a], [])
    assert.deepEqual(view.waiting, ["a"])
    const updated = reconcileChatArrival(a, { ...view, previews: view.queue.previews })
    assert.equal(chatTimeline([], [], [updated], view.waiting, new Map()).rows.length, 0)
    const removed = queueForChat(snapshot(6, []), [updated], [])
    assert.equal(reconcileChatArrival(updated, { ...removed, previews: [] }), undefined)
  }
  const mixed = queueForChat(snapshot(6, [item("a"), item("other")], { submittingId: "a" }), [a], [])
  assert.deepEqual(mixed.waiting, ["other"])
  const oldDevice = snapshot(undefined, [item("a")])
  assert.deepEqual(queueForChat(oldDevice, [{ ...a, receiptSeq: null }], []).waiting, [])
  assert.deepEqual(queueForChat(oldDevice, [{ ...a, receiptSeq: null }], ["a"]).waiting, ["a"])
})

test("切回只预览本连接目标会话的末页，空历史和删除清除旧记录", async () => {
  const recent = recentTranscripts()
  const messages = await history(Array.from({ length: 40 }, (_, i) => record(String(i))))
  recent.remember("a", messages)
  assert.equal(recent.get("b"), undefined)
  assert.equal(recentTranscripts().get("a"), undefined)
  recent.remember("b", [messages[0]])
  assert.deepEqual(recent.get("a").messages, messages.slice(10))
  recent.remember("a", [])
  assert.equal(recent.get("a"), undefined)
  recent.forget("b")
  assert.equal(recent.get("b"), undefined)
})

test("最近六条之外淘汰最久未更新的会话，切回再刷新不占两个位置", async () => {
  const recent = recentTranscripts()
  const first = await history([record("first")]), latest = await history([record("latest")])
  for (const id of "abcdefg") recent.remember(id, first)
  recent.remember("a", latest)
  recent.remember("h", first)
  assert.equal(recent.get("b"), undefined)
  assert.deepEqual(recent.get("a").messages, latest)
  for (const id of "cdefgh") assert.deepEqual(recent.get(id).messages, first)
})

test("先到的授权不能揭开首屏，也不能挂在缓存、本地预览或上次连接的消息后面", async () => {
  const inbox = createDeviceInteractions({ read: assert.fail, request: assert.fail, reply: assert.fail })
  const channel = { canWrite: true, interactions: inbox }
  inbox.receive(1, "session/request_permission", {
    sessionId: "s", toolCall: { toolCallId: "call", title: "读取文件" },
    options: [{ optionId: "once", kind: "allow_once", name: "允许这次" }],
  })
  const interaction = inbox.current("s")
  const preview = await history([record("old")])
  const received = await history([record("new"), record("tool", {
    role: "assistant", parts: [{ type: "tool_call", toolCallId: "call" }],
  })])
  const frame = changes => conversationFrame({ channel, interaction, received: [], queueRead: true, localPreview: false, error: "", ...changes })
  assert.equal(frame().ready, false)
  assert.equal(frame().card, undefined)
  assert.equal(frame({ received: received.slice(-1) }).ready, false, "流式分片不算首屏历史")
  assert.equal(frame({ preview: { messages: preview } }).messages, preview)
  for (const state of [{ preview: { messages: preview } }, { localPreview: true }, { synced: {}, received }, { error: "读取失败" }]) {
    const view = frame(state)
    assert.equal(view.ready, true)
    assert.equal(view.awaiting, "permission")
    assert.equal(view.card, undefined)
    assert.equal(view.pendingNotice, undefined)
  }
  const view = frame({ synced: channel, received, preview: { messages: preview } })
  assert.equal(view.messages, received)
  assert.equal(view.card.permission.toolCall.toolCallId, view.messages.at(-1).parts[0].id)
})

test("单选、多选和文本问题随历史一起出现；等历史时已撤回的问题不会闪回", () => {
  const inbox = createDeviceInteractions({ read: assert.fail, request: assert.fail, reply: () => {} })
  const channel = { canWrite: true, interactions: inbox }
  const questions = [
    { header: "主题", question: "选哪个？", options: [{ label: "浅色" }] },
    { header: "范围", question: "应用到哪里？", options: [{ label: "主页" }, { label: "详情" }], multiSelect: true },
    { header: "补充", question: "还有什么要求？", options: [] },
  ]
  const frame = synced => conversationFrame({ channel, synced, received: [], queueRead: true, localPreview: false, error: "", interaction: inbox.current("s") })
  const request = { sessionId: "s", requestId: "q", questions }
  inbox.receive(1, "_monkeyai/session/question", request)
  assert.equal(frame().card, undefined)
  inbox.cancel(request)
  assert.equal(frame(channel).card, undefined)
  inbox.receive(2, "_monkeyai/session/question", { ...request, requestId: "next" })
  assert.equal(frame().ready, false)
  const view = frame(channel)
  assert.equal(view.ready, true, "已同步的空历史不应卡在加载中")
  assert.deepEqual(view.card.questions, questions)
})

test("历史先到不等卡片正文，摘要、加载、失败重试和正文共用同一个位置", async () => {
  const channel = { canWrite: true }, received = await history([record("user")])
  const frame = (synced, interaction) => conversationFrame({ channel, synced, received, queueRead: true, localPreview: false, error: "", reported: "question", interaction })
  assert.equal(frame().pendingNotice, undefined)
  assert.equal(frame(channel).ready, true)
  assert.match(frame(channel).pendingNotice, /未收到问题卡片/)
  const loading = { kind: "question", key: "q", load: assert.fail }
  const loaded = { kind: "question", key: "q", questions: [{ header: "补充", question: "如何继续？", options: [] }] }
  for (const interaction of [loading, { ...loading, error: "请重试" }, loaded]) {
    assert.equal(frame(undefined, interaction).card, undefined)
    const view = frame(channel, interaction)
    assert.equal(view.messages, received)
    assert.equal(view.pendingNotice, undefined)
    assert.equal(view.card, interaction)
  }
})

test("翻看历史只定位真实审批和问题，连接器在输入区回答；十语只读摘要不冒充可操作卡片", () => {
  const channel = { canWrite: true }, old = { canWrite: true }
  for (const [language, { activity }] of Object.entries(locales)) {
    assert.ok(activity.latest.trim())
    for (const kind of ["permission", "question"]) {
      const frame = (synced, interaction) => conversationFrame({ channel, synced, interaction, reported: kind,
        received: [], queueRead: true, localPreview: false, error: "", language })
      assert.equal(frame(old, { kind }).pendingJump, undefined)
      assert.equal(frame(channel).pendingJump, undefined)
      const missing = kind === "permission" ? activity.approvalUnavailable : activity.questionUnavailable
      assert.ok(missing.trim())
      assert.equal(frame(channel).pendingNotice, missing)
      const key = frame(channel, { kind, load: assert.fail }).pendingJump
      assert.equal(key, kind === "permission" ? "activity.pendingApproval" : "activity.pendingQuestion")
      assert.ok(activity[key.split(".")[1]].trim())
    }
    const access = { kind: "question", connectorAccess: {}, answer: assert.fail }
    const frame = conversationFrame({ channel, synced: channel, interaction: access, reported: "question",
      received: [], queueRead: true, localPreview: false, error: "", language })
    assert.equal(frame.card, access)
    assert.equal(frame.pendingJump, undefined)
    assert.equal(frame.pendingNotice, undefined)
  }
})

test("点回到最新时按动态偏好定位，途中上翻不被卡片高度变化拉回，到达后才继续贴底", t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "window")
  t.after(() => prior ? Object.defineProperty(globalThis, "window", prior) : delete globalThis.window)
  for (const reduced of [true, false]) {
    globalThis.window = { matchMedia(query) {
      assert.equal(query, "(prefers-reduced-motion: reduce)")
      return { matches: reduced }
    } }
    const calls = [], bottom = chatBottomAnchor()
    const el = { scrollTop: 180, scrollHeight: 1600, clientHeight: 400, scrollTo: args => calls.push(args) }
    bottom.release()
    bottom.follow(el)
    assert.equal(el.scrollTop, 180)
    bottom.latest(el)
    if (reduced) {
      assert.equal(el.scrollTop, 1200)
      assert.deepEqual(calls, [])
    } else {
      assert.deepEqual(calls, [{ top: 1200, behavior: "smooth" }])
      assert.equal(bottom.pinned, false)
      el.scrollTop = 400
      assert.equal(bottom.onScroll(el), false)
      el.scrollTop = 300
      el.scrollHeight += 40
      bottom.follow(el)
      assert.equal(el.scrollTop, 300)
      el.scrollTop = 1240
      assert.equal(bottom.onScroll(el), true)
    }
    assert.ok(bottom.pinned)
    el.scrollHeight += 80
    bottom.follow(el)
    assert.ok(atChatBottom(el))
    bottom.latest(el)
    assert.equal(calls.length, reduced ? 0 : 1)
  }
})

test("首屏按两帧内的高度变化校准后才显示，快速切走取消旧会话的回调", t => {
  const frames = new Map()
  let id = 0
  globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); return id }
  globalThis.cancelAnimationFrame = key => frames.delete(key)
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame })
  const tick = () => {
    for (const [key, fn] of [...frames]) { frames.delete(key); fn() }
  }
  const el = { scrollHeight: 900, clientHeight: 400, scrollTop: 0 }
  const bottom = chatBottomAnchor()
  const align = () => bottom.follow(el)
  const cancel = revealChatHistory(align, () => assert.fail("已切走"))
  assert.equal(el.scrollTop, 500)
  tick()
  cancel()
  assert.equal(frames.size, 0)
  const shown = []
  revealChatHistory(align, () => shown.push(el.scrollTop))
  el.scrollHeight += 80
  bottom.onScroll(el)
  tick()
  assert.equal(el.scrollTop, 580)
  assert.deepEqual(shown, [])
  el.clientHeight -= 20
  tick()
  assert.deepEqual(shown, [600])
  assert.equal(frames.size, 0)
})

test("短首屏只在仍贴底且不足一屏时允许一次补页", () => {
  const el = { scrollHeight: 400, clientHeight: 400, scrollTop: 0 }
  const bottom = chatBottomAnchor()
  assert.equal(bottom.takeOpeningPrefill(el), true)
  assert.equal(bottom.takeOpeningPrefill(el), false, "补页后仍然不足一屏也不能追读")
  el.scrollHeight += 600
  bottom.follow(el)
  assert.equal(el.scrollTop, 600, "补页后仍保持最新消息可见")

  const full = chatBottomAnchor()
  assert.equal(full.takeOpeningPrefill(el), false)
  el.scrollHeight = 401
  el.scrollTop = 1
  assert.equal(full.takeOpeningPrefill(el), false, "不是首屏时不因内容收起而补页")
  const next = chatBottomAnchor()
  assert.equal(next.takeOpeningPrefill({ scrollHeight: 0, clientHeight: 0, scrollTop: 0 }), false)
  assert.equal(next.takeOpeningPrefill(el), true, "新会话独立判断，容许 1px 误差")
  const released = chatBottomAnchor()
  released.release()
  assert.equal(released.takeOpeningPrefill(el), false)
})

test("已显示缓存后，审批摘要换成权限正文、按钮换行，旧 scroll 不打断贴底", () => {
  const el = { scrollHeight: 1240, clientHeight: 540, scrollTop: 0 }
  const bottom = chatBottomAnchor()
  bottom.follow(el)
  assert.equal(el.scrollTop, 700)
  // 上一次写入 scrollTop 的事件在下一次排版后、尺寸观察回调前才送达。
  for (const extra of [184, 44, 320]) {
    el.scrollHeight += extra
    assert.equal(atChatBottom(el), false)
    assert.equal(bottom.onScroll(el), undefined)
    assert.equal(bottom.pinned, true)
    bottom.follow(el)
    assert.equal(atChatBottom(el), true)
  }
})

test("多选题随历史出现，补页和输入区增高后仍贴底；上翻、回到底部和切换会话相互独立", () => {
  const el = { scrollHeight: 480, clientHeight: 480, scrollTop: 0 }
  const bottom = chatBottomAnchor()
  bottom.follow(el)
  el.scrollHeight += 820
  bottom.follow(el)
  assert.equal(el.scrollTop, 820)
  el.clientHeight -= 32
  bottom.onScroll(el)
  bottom.follow(el)
  assert.equal(el.scrollTop, 852)
  el.scrollTop -= 4
  el.scrollHeight += 100
  bottom.follow(el)
  assert.equal(el.scrollTop, 848, "卡片布局先于上翻的 scroll 事件也不能抢回位置")
  assert.equal(bottom.onScroll(el), false)
  el.scrollHeight += 500
  bottom.follow(el)
  assert.equal(el.scrollTop, 848)
  const next = chatBottomAnchor()
  assert.equal(next.pinned, true)
  assert.equal(bottom.pinned, false)
  bottom.jump(el)
  assert.equal(el.scrollTop, 1452)
  el.scrollHeight += 60
  bottom.onScroll(el)
  bottom.follow(el)
  assert.equal(el.scrollTop, 1512)
})

test("卡片收起后浏览器压低滚动位置不算上翻，下一张卡仍能跟随", () => {
  const el = { scrollHeight: 1180, clientHeight: 400, scrollTop: 780 }
  const bottom = chatBottomAnchor()
  bottom.follow(el)
  el.scrollHeight = 900
  el.scrollTop = 500
  bottom.follow(el)
  el.scrollHeight += 250
  bottom.onScroll(el)
  bottom.follow(el)
  assert.equal(el.scrollTop, 750)
})

test("主动查看更早的消息或展开详情后不跟随新卡片，手动滚到底才恢复", () => {
  const el = { scrollHeight: 960, clientHeight: 400, scrollTop: 560 }
  const bottom = chatBottomAnchor()
  bottom.follow(el)
  bottom.release()
  el.scrollHeight += 300
  bottom.follow(el)
  assert.equal(el.scrollTop, 560)
  el.scrollTop = 860
  assert.equal(bottom.onScroll(el), true)
  el.scrollHeight += 120
  bottom.follow(el)
  assert.equal(el.scrollTop, 980)
})

test("等高刷新不写滚动位置；贴底才跟随新内容，上翻几像素也不被拉回", () => {
  let top = 600, writes = 0
  const el = { scrollHeight: 1000, clientHeight: 400,
    get scrollTop() { return top }, set scrollTop(v) { writes++; top = v },
  }
  const pinned = atChatBottom(el)
  followChatBottom(el, pinned)
  assert.equal(writes, 0)
  el.scrollHeight += 80
  followChatBottom(el, pinned)
  followChatBottom(el, pinned)
  assert.equal(top, 680)
  assert.equal(writes, 1)
  top -= 8
  const reading = !atChatBottom(el)
  el.scrollHeight += 600
  el.clientHeight -= 22
  followChatBottom(el, !reading)
  assert.equal(top, 672)
  assert.equal(writes, 1)
})

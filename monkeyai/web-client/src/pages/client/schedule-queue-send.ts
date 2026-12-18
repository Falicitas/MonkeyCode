import type { DeviceChannel } from "../../lib/device-connection"
import { isRecord } from "../../lib/device-models.ts"
import { queueReceipt, type QueueState } from "../../lib/device-workspace.ts"
import { readScheduleRunRef, type ScheduleRunRef } from "../../lib/schedule-chat.ts"
import { replyChatId } from "../../lib/schedule-reply-destination.ts"
import { readDeviceQueue, type readQueueRow } from "./device-queue-row.ts"

type Row = ReturnType<typeof readQueueRow>
type Slot = { id: string; operation: string; server: string; ref: ScheduleRunRef }
type Entry = Slot & { state: QueueState; busy?: boolean; failedCheck?: boolean }
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function decode(raw: string | null): Entry[] {
  const slots: unknown = raw === null ? [] : JSON.parse(raw)
  if (!Array.isArray(slots) || slots.length > 64) throw new Error("invalid_queue_operations")
  const seen = new Set<string>()
  return slots.map(slot => {
    const ref = isRecord(slot) && readScheduleRunRef(slot.ref)
    if (!ref || !replyChatId(slot.id) || seen.has(slot.id) || typeof slot.server !== "string" ||
      typeof slot.operation !== "string" || !uuid.test(slot.operation) || slot.operation === slot.id || seen.has(slot.operation))
      throw new Error("invalid_queue_operation")
    seen.add(slot.id)
    seen.add(slot.operation)
    return { id: slot.id, operation: slot.operation, server: slot.server, ref, state: "pending" }
  })
}

// sendNow 没有可恢复的正文。只记录原操作和队列条目的对应关系，不使用入队草稿的重试槽。
export function scheduleQueueSends(channel: DeviceChannel, session: string, changed: () => void, confirmed: (id: string) => void) {
  const source = channel.schedules
  const [origin, user, , machine] = source?.scope ?? []
  const key = "monkeyai.web.schedule-send-now:" + JSON.stringify([origin, user, machine, session])
  let entries: Entry[] = [], saved: string | null = null, storageError = false, sending = false
  let generation = 0, mounted = false
  const live = (gen: number) => mounted && generation === gen && !channel.connectionSignal?.aborted && !!source &&
    channel.schedules === source && source.scope[0] === origin && source.scope[1] === user && source.scope[3] === machine
  const matches = (entry: Entry) => source?.scopeReady && source.scope[2] === entry.server
  const find = (id: string) => entries.find(e => e.id === id)

  // 旧页面的回执不能删除另一个页面后来保存的操作。写入前后均检查实际存储。
  function save(next: Entry[]) {
    try {
      if (storageError || next.length > 64 || localStorage.getItem(key) !== saved) throw new Error("queue_storage_changed")
      const value = next.length ? JSON.stringify(next.map(({ id, operation, server, ref }) => ({ id, operation, server, ref }))) : null
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
      if (localStorage.getItem(key) !== value) throw new Error("queue_storage_changed")
      saved = value
      entries = next
      return true
    } catch {
      storageError = true
      return false
    } finally { changed() }
  }

  async function query(entry: Entry, gen: number) {
    entry.failedCheck = false
    try {
      if (!source || !user || !machine || !channel.scheduleSendNow) return
      if (!source.scopeReady) await source.ensureScope()
      if (!live(gen) || !matches(entry) || !channel.scheduleSendNow) return
      const state = await queueReceipt(channel, session, entry.operation, user, machine, entry.server, entry)
      if (!live(gen) || !matches(entry) || find(entry.id) !== entry) return
      entry.state = state
      if (state === "completed") confirmed(entry.id)
      return state
    } catch {
      entry.failedCheck = true
    }
  }

  async function check(entry: Entry) {
    if (entry.busy || find(entry.id) !== entry || storageError || !live(generation)) return
    const gen = generation
    entry.busy = true
    changed()
    try { await query(entry, gen) }
    finally {
      entry.busy = false
      if (live(gen)) changed()
    }
  }

  function restore() {
    if (!source || !replyChatId(session)) return
    mounted = true
    generation++
    try {
      saved = localStorage.getItem(key)
      entries = decode(saved)
      storageError = false
    } catch { storageError = true }
    changed()
    if (!storageError) for (const entry of entries) void check(entry)
  }

  function access(row: Row) {
    const entry = find(row.id)
    const retry = entry?.state === "not_found"
    const locked = !!entry && (!matches(entry) || entry.busy || entry.failedCheck ||
      entry.ref.plan !== row.scheduleRun?.plan || entry.ref.run !== row.scheduleRun?.run ||
      (!retry && entry.state !== "failed"))
    const unsupported = !!row.scheduleRun && (!channel.scheduleSendNow || !replyChatId(session) || !replyChatId(row.id))
    return { retry, unsupported, blockSend: locked || unsupported || (!!row.scheduleRun && storageError),
      blockChange: !!entry && (locked || retry) }
  }

  async function send(row: Row, current: (seq?: number) => boolean) {
    const ref = readScheduleRunRef(row.scheduleRun), gen = generation
    const valid = () => live(gen) && current() && channel.canWrite && channel.scheduleSendNow
    if (!source || sending || !ref || !replyChatId(row.id) || !replyChatId(session) || !valid() || access(row).blockSend) return
    const prior = find(row.id)
    sending = true
    if (prior) prior.busy = true
    try {
      if (!source.scopeReady) await source.ensureScope()
      if (!valid() || !source.scopeReady || (prior && !matches(prior))) return
      const server = source.scope[2]
      if (prior?.state === "not_found" && await query(prior, gen) !== "not_found") return
      if (!valid() || !source.scopeReady || source.scope[2] !== server) return
      // 校验期间可能已出队、被编辑、或进入另一轮。使用带实例校验的当前队列，不能只信点击时的快照。
      const queue = readDeviceQueue(await channel.queue(session, channel.connectionSignal, true), session)
      const fresh = queue.messages.find(m => m.id === row.id)
      if (!valid() || !current(queue.eventSeq ?? -1) || !source.scopeReady || source.scope[2] !== server || queue.submitting || !fresh ||
        fresh.actions === "hidden" || fresh.actions === "locked" || fresh.scheduleRun?.plan !== ref.plan ||
        fresh.scheduleRun.run !== ref.run || fresh.manualRetry !== row.manualRetry || fresh.uncertain !== row.uncertain ||
        fresh.text !== row.text || JSON.stringify(fresh.parts) !== JSON.stringify(row.parts)) return
      const operation = prior?.state === "not_found" ? prior.operation : crypto.randomUUID()
      const entry: Entry = { id: row.id, operation, server, ref, state: "pending", busy: true }
      if (!save([...entries.filter(e => e !== prior), entry])) return
      try {
        const result = await channel.request("_monkeyai/session/queue", {
          sessionId: session, action: "sendNow", id: row.id, _meta: { operationId: operation },
        })
        if (!live(gen) || !matches(entry)) return
        if (!isRecord(result) || result.sessionId !== session) throw new Error("invalid_queue_reply")
        if (result.queueChanged !== true || !Number.isSafeInteger(result.eventSeq)) readDeviceQueue(result, session)
        confirmed(entry.id)
        entry.state = "completed"
        save(entries.filter(e => e !== entry))
      } catch {
        // 断线、超时和无效回包均只核对刚保存的操作，不能另起编号。
        if (live(gen) && matches(entry)) await query(entry, gen)
      } finally { entry.busy = false }
    } finally {
      sending = false
      if (prior) prior.busy = false
      if (live(gen)) changed()
    }
  }

  function canForget(entry: Entry) {
    return !storageError && live(generation) && !!matches(entry) && !entry.busy && !entry.failedCheck &&
      !["pending", "accepted", "running"].includes(entry.state)
  }

  return {
    key, restore, check, access, send, matches, canForget,
    get entries() { return entries },
    get supported() { return !!channel.scheduleSendNow },
    get storageError() { return storageError },
    stop() { mounted = false; generation++ },
    forget(entry: Entry) {
      if (find(entry.id) === entry && canForget(entry)) save(entries.filter(e => e !== entry))
    },
  }
}

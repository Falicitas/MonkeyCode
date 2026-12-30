import type { DeviceChannel } from "../../lib/device-connection"
import { isRecord } from "../../lib/device-models.ts"
import { pendingStyleChoice, queueReceipt, sendMessage, type QueueState } from "../../lib/device-workspace.ts"
import { readScheduleRunRef, type ScheduleRunRef } from "../../lib/schedule-chat.ts"
import { noticeTarget } from "../../lib/schedule-notices.ts"
import { replyNeedsReview, type ReplyActivity, type ReplySource, type RunningRow } from "./schedule-reply-progress.ts"
import { createReplyChat, creationReceipt, replyChatId } from "../../lib/schedule-reply-destination.ts"
import { draftKey, receiptAction, resultDraftKey, type composerDrafts, type FollowUpRetry } from "./composer-drafts.ts"

type Drafts = ReturnType<typeof composerDrafts>
type Submission = ReturnType<Drafts["read"]>
export type ResultReplies = ReturnType<typeof resultReplies>
export type ReplyIssue = "handleRequest" | "reviewChat" | "runReadFailed" | "chatReadFailed" | "missingRun" | "saveReplyFailed" | "checkReplyFailed" | "session_unavailable"

// 普通消息仍按原有的账号、设备、会话恢复。追问和快捷去向还要匹配提交时的执行实例。
// operations/get 的未找到错误不带 target，不能等拿到回执后才判断是不是原设备。
export function submissionIssue(channel: DeviceChannel | undefined, user: string, machine: string,
  entry: Pick<Submission, "pendingScheduleRun" | "pendingServer">, quick: boolean) {
  if (!quick && !entry.pendingScheduleRun && entry.pendingServer === undefined) return
  if (!channel || channel.connectionSignal?.aborted) return "disconnected"
  const source = channel.schedules
  if (!source) return "unsupported"
  const [, account, server, device] = source.scope
  if (account !== user || device !== machine) return "receiptOtherDevice"
  if (source.scopeReady === false) return "loading"
  if (entry.pendingServer !== undefined && entry.pendingServer !== server) return "receiptOtherDevice"
}

export function retryMatches(retry: FollowUpRetry, session: string, ref?: ScheduleRunRef | null) {
  return session === retry.session && ref?.plan === retry.ref.plan && ref.run === retry.ref.run
}

export function supportsQuickDraft(channel: DeviceChannel, ref?: ScheduleRunRef) {
  return channel.canWrite && !!channel.schedules && (channel.schedules.options.runFollowUp === true || (!ref && channel.quickChatAdd === true))
}

export function replyTarget(channel: DeviceChannel, row: ReplySource) {
  // 快捷发送依赖 add 操作回执。追问引用和已有队列的 sendNow 是独立能力。
  if (channel.quickChatAdd !== true || channel.connectionSignal?.aborted) return
  // 目录的定时标记不是用户选中的运行，普通消息只要求设备能确认 add 操作。
  if ("running" in row) {
    if (!supportsQuickDraft(channel) || !replyChatId(row.running.session)) return
    return { session: row.running.session, ref: undefined }
  }
  if (!supportsQuickDraft(channel, "operation" in row ? row.ref : undefined)) return
  if ("operation" in row) {
    const ref = readScheduleRunRef(row.ref)
    if (!replyChatId(row.session) || !row.operation || (row.ref !== undefined && !ref)) return
    return { session: row.session, ref }
  }
  const { notice } = row
  if (!replyChatId(notice.session) || channel.schedules?.options.runFollowUp !== true) return
  const ref = readScheduleRunRef({ plan: notice.plan, run: notice.id })
  if (ref) return { session: notice.session, ref }
}

// 输入只在当前设备页保留；真正发包之前才持久化带操作编号的副本。菜单关闭可取消查证，不能取消已发出的写入。
export function resultReplies(drafts: Drafts, user: string, machine: string, changed: () => void,
  confirmed: (channel: DeviceChannel, row: ReplySource | undefined, session: string, ref: ScheduleRunRef | undefined,
    operation: string, eventSeq?: number) => void,
  activities: (channel: DeviceChannel) => readonly ReplyActivity[] = () => []) {
  const edits = new Map<string, string>()
  const checks = new Map<string, { channel: DeviceChannel; key: string; promise: Promise<QueueState> }>()
  const owners = new Map<string, ReplySource>()
  const queued = new Set<(key: string, operation: string) => void>()
  let sending: string | undefined

  const creationKey = resultDraftKey(user, machine, "")
  function keyFor(session: string, ref?: ScheduleRunRef) {
    if (!ref && session && drafts.read(creationKey).quickSession === session) return creationKey
    return resultDraftKey(user, machine, session, ref)
  }

  // 未指定去向才引用原运行。显式选择同一个聊天也是普通消息；空字符串单独表示新建。
  function read(channel: DeviceChannel, row: ReplySource, destination?: string) {
    const target = replyTarget(channel, row)
    if (!target || (destination !== undefined && destination !== "" && !replyChatId(destination))) return
    const ref = destination === undefined ? target.ref : undefined
    const key = keyFor(destination ?? target.session, ref)
    const entry = drafts.read(key)
    const blocked = entry.pending !== undefined ? submissionIssue(channel, user, machine, entry, true) : undefined
    if (blocked) return { session: destination ?? target.session, ref, key, blocked, pending: true, text: "", checking: false }
    const session = entry.quickSession ?? destination ?? target.session
    const id = entry.pendingOperation
    const created = !!entry.quickSession && entry.receiptState === "completed"
    const pending = entry.pending !== undefined && entry.receiptState !== "failed" && !created
    const text = pending ? entry.pending! : edits.get(key) ?? entry.pending ?? ""
    return { session, ref, key, id, pending, text, created, state: entry.receiptState, checking: !!id && checks.has(id) }
  }

  // 连续追问仍在原来的输入位置。退出后，只有该轮尚未发出的草稿或待核对的提交才默认选中原运行。
  function initialDestination(channel: DeviceChannel, row: ReplySource, pinned?: string) {
    if ("notice" in row) return
    if ("running" in row) return row.running.session
    if (row.ref) {
      const draft = read(channel, row)
      if (pinned === row.operation || draft?.text || draft?.pending) return
    }
    return row.session
  }

  function edit(key: string, value: string) {
    if (sending === key) return
    if (!value && drafts.read(key).pending === undefined) edits.delete(key)
    else edits.set(key, value)
  }

  // 前往原会话处理请求会消费结果。仅在同一轮次提供手动回填，绝不覆盖聊天当前的草稿。
  function unsent(session: string, ref?: ScheduleRunRef) {
    if (!edits.size) return
    const key = keyFor(session, ref)
    if (drafts.read(key).pending === undefined && key !== sending) return edits.get(key)
  }

  function restore(channel: DeviceChannel, session: string, ref?: ScheduleRunRef, operation?: string) {
    const key = keyFor(session, ref)
    const entry = drafts.read(key)
    if (!supportsQuickDraft(channel, ref) || channel.connectionSignal?.aborted ||
      (entry.quickSession && entry.quickSession !== session) ||
      (entry.pending !== undefined && (!operation || submissionIssue(channel, user, machine, entry, true)))) return "checkReplyFailed"
    if (session && channel.interactions.deleted(session)) return "session_unavailable"
    const text = edits.get(key) ?? entry.pending
    if (!text || key === sending || entry.pendingOperation !== operation ||
      (entry.pending !== undefined && entry.receiptState !== "failed" &&
        !(entry.quickSession === session && entry.receiptState === "completed"))) return "checkReplyFailed"
    const destination = draftKey(user, machine, session, "")
    const existing = drafts.read(destination)
    if (existing.text || existing.files?.length || existing.quotes?.length || existing.pending !== undefined || existing.goalArmed ||
      (!session && (existing.folder || existing.destination || existing.expertId || existing.knowledgeIds ||
        existing.connectorChoices?.length || Object.keys(existing.ruleChoices ?? {}).length || Object.keys(existing.skillChoices ?? {}).length)))
      return "draftOccupied"
    try { drafts.update(destination, { text }, true) } catch { return "saveReplyFailed" }
    forget(key)
    changed()
  }

  function forget(key: string) {
    const id = drafts.read(key).pendingOperation
    if (id) owners.delete(id)
    edits.delete(key)
    if (id) drafts.settle(key, true)
  }

  function complete(channel: DeviceChannel, key: string, id: string, session: string, row?: ReplySource, eventSeq?: number) {
    const entry = drafts.read(key)
    if (entry.pendingOperation !== id) return
    drafts.settle(key, true)
    edits.delete(key)
    owners.delete(id)
    for (const listener of queued) listener(key, id)
    // 先交给进度行接替当前位置，再收起原结果，避免最后一条消息入队时整个菜单先消失。
    confirmed(channel, row, session, entry.pendingScheduleRun, id, eventSeq)
    if (row && "notice" in row) channel.schedules?.results?.dismiss(row)
  }

  // 输入框和快捷追问共用核对中的请求；只让快捷追问的确认接替菜单位置。
  function check(channel: DeviceChannel, key: string, session: string, id: string): Promise<QueueState> {
    const entry = drafts.read(key)
    const ref = entry.pendingScheduleRun
    const quick = key !== draftKey(user, machine, session, "")
    const server = quick || ref ? entry.pendingServer ?? channel.schedules?.scope[2] ?? "" : undefined
    const same = () => !channel.connectionSignal?.aborted && drafts.read(key).pendingOperation === id &&
      !submissionIssue(channel, user, machine, entry, quick) &&
      (server === undefined || server === channel.schedules?.scope[2])
    if (!id || sending === key || !same() || (quick ? key !== keyFor(session, ref) : !session) ||
      (entry.quickSession && entry.quickSession !== session) || entry.receiptState === "completed")
      return Promise.reject(new Error("invalid_reply_receipt"))
    const existing = checks.get(id)
    if (existing?.channel === channel) return existing.key === key ? existing.promise : Promise.reject(new Error("invalid_reply_receipt"))
    const results = channel.schedules?.results
    const row = quick ? owners.get(id) ?? (ref && results?.snapshot().find(({ notice }) =>
      notice.session === session && notice.id === ref.run && notice.plan === ref.plan)) : undefined
    const receipt = session
      ? queueReceipt(channel, session, id, user, machine, server).then(state => ({ state, session: undefined }))
      : creationReceipt(channel, id, user, machine, server ?? "")
    const promise = receipt.then(({ state, session: created }) => {
      if (!same() || checks.get(id)?.promise !== promise) throw new Error("invalid_reply_receipt")
      if (ref && state === "completed") channel.followUpInputs?.remember(session, id)
      if (created) drafts.update(key, { receiptState: state, quickSession: created }, true)
      else if (quick && state === "completed") complete(channel, key, id, session, row)
      else if (state === "completed") drafts.settle(key, true)
      else {
        if (drafts.read(key).receiptState !== state) drafts.update(key, { receiptState: state })
        if (state === "failed") owners.delete(id)
      }
      return state
    }).finally(() => {
      if (checks.get(id)?.promise === promise) checks.delete(id)
      changed()
    })
    checks.set(id, { channel, key, promise })
    changed()
    return promise
  }

  // 只查原操作，不重发。快捷追问有自己的核对入口；普通消息未决时在前台退避复查。
  function watchReceipts(channel: DeviceChannel, rows: ReturnType<Drafts["records"]>, page: Document) {
    const signal = channel.connectionSignal
    if (!rows.length || signal?.aborted) return
    const pending = new Set(rows)
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false, running = false, delay = 2000
    function stop() {
      stopped = true
      clearTimeout(timer)
      page.removeEventListener("visibilitychange", visibilityChanged)
      signal?.removeEventListener("abort", stop)
    }
    function visibilityChanged() {
      clearTimeout(timer)
      if (!page.hidden) void run()
    }
    async function run() {
      if (stopped || running || page.hidden) return
      running = true
      for (const row of pending) {
        if (stopped || page.hidden) break
        const { key, session, quick, entry: { pendingOperation: id } } = row
        const live = drafts.read(key)
        if (!id || live.pendingOperation !== id || receiptAction({ entry: live, quick }) !== "check" ||
            (session && channel.interactions.deleted(session)) ||
            submissionIssue(channel, user, machine, live, quick)) {
          pending.delete(row)
          continue
        }
        try {
          const state = await check(channel, key, session, id)
          if (state === "completed" || state === "failed" || state === "not_found") pending.delete(row)
        } catch (error) {
          // 权限或协议不兼容时停止轮询；临时失败保留原编号，下轮只读核对。
          if (isRecord(error) && error.rejected === true &&
              (error.configAccessDenied || error.code === -32600 || error.code === -32601 || error.code === -32602))
            pending.delete(row)
        }
        if (quick) pending.delete(row)
      }
      running = false
      if (!pending.size) return stop()
      if (!stopped && !page.hidden) {
        timer = setTimeout(run, delay)
        delay = Math.min(delay * 2, 30_000)
      }
    }
    signal?.addEventListener("abort", stop, { once: true })
    page.addEventListener("visibilitychange", visibilityChanged)
    void run()
    return stop
  }

  // 只在用户再次发送原追问时核对。恢复草稿后迟到的确认不应再产生一次写入。
  async function prepareRetry(channel: DeviceChannel, session: string, ref: ScheduleRunRef, retry: FollowUpRetry,
    current: () => boolean) {
    const key = draftKey(user, machine, session, "")
    const same = () => {
      const live = drafts.read(key).retry
      return current() && channel.canWrite && channel.schedules?.options.runFollowUp && live?.id === retry.id &&
        live.server === retry.server && live.creatorTimeZone === retry.creatorTimeZone && retryMatches(live, session, ref) &&
        !submissionIssue(channel, user, machine, { pendingServer: retry.server }, false)
    }
    if (!same() || !retryMatches(retry, session, ref)) return
    let state: QueueState
    try { state = await queueReceipt(channel, session, retry.id, user, machine, retry.server) }
    catch { return same() ? "checkReplyFailed" : undefined }
    if (!same()) return
    const d = drafts.read(key)
    if (state === "not_found") {
      // 所有 RPC 字段都进入运行时摘要；重新上传同一文件也会改变 uploadId。
      const uploads = d.uploads ?? []
      if (d.retryCanvas === null || (retry.creatorTimeZone !== undefined) !== !!channel.schedules?.options.fixedTimeZone ||
        uploads.length !== (d.files?.length ?? 0) ||
        uploads.some((file, i) => !d.files?.[i].file || file.name !== d.files[i].name)) return "checkReplyFailed"
      return { id: retry.id, uploads, creatorTimeZone: retry.creatorTimeZone, ...(d.retryCanvas && { canvas: d.retryCanvas }) }
    }
    try {
      if (state === "completed") {
        channel.followUpInputs?.remember(session, retry.id)
        drafts.update(key, { text: "", skill: undefined, files: undefined, quotes: undefined, retry: undefined, uploads: undefined }, true)
      } else if (state === "failed") {
        drafts.update(key, { retry: undefined, uploads: undefined }, true)
      } else {
        drafts.begin(key, d.text, d.quotes, d.files, retry.id, ref, retry.server, d.uploads, retry.creatorTimeZone, d.retryCanvas)
        drafts.update(key, { receiptState: state })
      }
    } catch { return "checkReplyFailed" }
    changed()
    return state === "completed" ? "receiptDone" : state === "failed" ? "receiptFailed" :
      state === "outcome_unknown" ? "pendingReceipt" : "receiptAccepted"
  }

  async function submit(channel: DeviceChannel, row: ReplySource, text: string, signal: AbortSignal,
    current: () => boolean, review: (session: string) => boolean, destination?: string,
    knownChat?: (id: string) => boolean, currentTurn?: (turn: RunningRow["running"]) => boolean): Promise<ReplyIssue | undefined> {
    const source = channel.schedules
    const draft = read(channel, row, destination)
    if (sending || !source || !draft || !text.trim() || draft.pending || draft.checking || text !== draft.text) return
    const { key, ref } = draft
    let { session, id: prior } = draft
    if (!session && !channel.quickChatCreation) return
    // 未核实实例与已核实的旧端空标识不同。首次精确读取后也要固定它，不能跨实例续投。
    let server = source.scopeReady === false ? undefined : source.scope[2]
    const creating = !session
    // 阶段变化会换对象，不会换投递编号。已消失、同名或其他会话的进度不能接管当前输入。
    const activity = () => "operation" in row && activities(channel).find(item => item.operation === row.operation &&
      item.session === row.session && item.ref?.plan === row.ref?.plan && item.ref?.run === row.ref?.run)
    const active = () => !signal.aborted && !channel.connectionSignal?.aborted && current() &&
      source === channel.schedules && source.scope[1] === user && source.scope[3] === machine &&
      (server === undefined || (source.scopeReady !== false && server === source.scope[2])) &&
      ("running" in row ? currentTurn?.(row.running) : "notice" in row ? source.results?.snapshot().includes(row) : !!activity()) &&
      !!replyTarget(channel, row) &&
      drafts.read(key).pendingOperation === prior && read(channel, row, destination)?.text === text
    const issue = (): ReplyIssue | undefined => {
      if (session && channel.interactions.deleted(session)) return "session_unavailable"
      const live = activity()
      if (channel.interactions.pendingKind(session) || (live && live.session === session && live.phase === "handleRequest")) return "handleRequest"
      if (live && live.session === session && replyNeedsReview(live.phase)) return "reviewChat"
      if (review(session) || drafts.read(draftKey(user, machine, session, "")).pending !== undefined) return "reviewChat"
    }
    if (!active()) return
    sending = key
    changed()
    try {
      if (!session) {
        if (source.scopeReady === false) {
          try { await source.ensureScope() } catch { return "checkReplyFailed" }
          if (!active() || !source.scopeReady) return
          server = source.scope[2]
        }
        const creation = crypto.randomUUID()
        try { drafts.begin(key, text, undefined, undefined, creation, undefined, server) }
        catch { return "saveReplyFailed" }
        prior = creation
        edits.delete(key)
        try {
          session = await createReplyChat(channel, creation)
          if (drafts.read(key).pendingOperation !== creation) return
          if (session === replyTarget(channel, row)?.session || knownChat?.(session)) throw new Error("invalid_creation_receipt")
          // 先把设备确认的聊天编号写回同一槽，再允许投递。关闭/改选后只留下可恢复的文本。
          drafts.update(key, { quickSession: session, receiptState: "completed" }, true)
        } catch {
          if (drafts.read(key).pendingOperation === creation) drafts.settle(key, false)
          return
        }
        if (!active()) return
      }
      const blocked = issue()
      if (blocked) return blocked
      try {
        if (ref) {
          const run = await noticeTarget(source, { plan: ref.plan, id: ref.run, session }, signal)
          if (!active()) return
          if (!run) return "missingRun"
          if (source.scopeReady === false) return "checkReplyFailed"
          server ??= source.scope[2]
          if (channel.interactions.deleted(session)) return "session_unavailable"
        }
        // state/get 只有大字段，不含切换标记。只读短历史页，不切换当前聊天或订阅。
        const page = await channel.history(session, undefined, { reading: "result", signal })
        if (!active()) return
        if (source.scopeReady === false) return "checkReplyFailed"
        server ??= source.scope[2]
        if (!isRecord(page) || !isRecord(page.session) || page.session.id !== session || !Array.isArray(page.messages))
          return ref ? "runReadFailed" : "chatReadFailed"
        if (page.session.pendingInteraction || page.pendingInteraction || (page.session.status === "running" && pendingStyleChoice(page.toolCalls))) return "handleRequest"
        if ("running" in row && row.running.session === session && (page.session.status !== "running" || page.newerCursor)) return "reviewChat"
        if (page.expertSwitchPending || page.session.pendingExpertSwitch) return "reviewChat"
        if (creating && page.messages.some(m => isRecord(m) && m.role === "user")) return "reviewChat"
      } catch { return active() ? (ref ? "runReadFailed" : "chatReadFailed") : undefined }
      const conflict = issue()
      if (conflict) return conflict
      const id = crypto.randomUUID()
      try { drafts.begin(key, text, undefined, undefined, id, ref, server) }
      catch { return "saveReplyFailed" }
      const continuingChat = "operation" in row && !row.ref && row.session === session
      const owner = ref || continuingChat ? row : undefined
      if (owner) owners.set(id, owner)
      edits.delete(key)
      let seq: number | null
      try {
        seq = await sendMessage(channel, session, text.trim(), [], [], id, [], ref)
      } catch {
        // 回执中断交给提交记录只读核对。不按网络错误猜测送达，也不在重连时重发。
        if (drafts.read(key).pendingOperation === id) drafts.settle(key, false)
        return
      }
      complete(channel, key, id, session, owner, seq ?? undefined)
    } finally {
      sending = undefined
      changed()
    }
  }

  return {
    read, initialDestination, edit, submit, check, watchReceipts, prepareRetry, unsent, restore, forget,
    onQueued(listener: (key: string, operation: string) => void) {
      queued.add(listener)
      return () => { queued.delete(listener) }
    },
    createdSession(channel: DeviceChannel) {
      const entry = drafts.read(creationKey)
      return submissionIssue(channel, user, machine, entry, true) ? undefined : entry.quickSession
    },
    get sending() { return sending },
  }
}

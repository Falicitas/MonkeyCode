import type { ToastInput } from "@/components/motion/animated-toast-stack"
import type { DeviceSchedules, ScheduleRun } from "../../lib/device-schedules.ts"
import { atChatBottom } from "./device-chat-scroll.ts"
import { noticePresentation, noticeTarget, type ScheduleNotice, type ScheduleResult, type ScheduleResults } from "../../lib/schedule-notices.ts"
import type { ScheduleRunRef } from "../../lib/schedule-chat.ts"
import type { InteractionAlert } from "../../lib/device-interactions.ts"
import type { RunningChat } from "../../lib/device-sidebar-activity.ts"

export type RequestRow = { alert: InteractionAlert; name: string; scheduled?: boolean; turn?: RunningChat; plan?: string }

// 菜单只用任务名。多个请求共用一次列表读取，不拉每个任务的历史、附件或交互正文。
export async function requestPlanNames(source: Pick<DeviceSchedules, "list">, ids: ReadonlySet<string>, signal: AbortSignal) {
  const names = new Map<string, string>()
  if (!ids.size) return names
  signal.throwIfAborted()
  const plans = await source.list(signal)
  signal.throwIfAborted()
  for (const { id, name } of plans) if (ids.has(id) && name.trim()) names.set(id, name)
  return names
}

type NoticePage = {
  text: (key: string) => string
  hasSession: (id: string) => boolean
  canOpen?: (id: string) => boolean
  open: (session: string, run?: ScheduleRunRef) => void
  openRequest: (alert: InteractionAlert) => boolean
  finished?: (notice: ScheduleNotice) => void
}

export function notificationPermission() {
  try { return window.Notification?.permission } catch { return undefined }
}

function backgroundNotification(title: string, name: string) {
  if (notificationPermission() !== "granted" || (!document.hidden && document.hasFocus())) return
  try { return new Notification(title.slice(0, 160), { body: name.slice(0, 300), silent: true }) }
  catch { /* 浏览器可能只支持服务工作线程通知，保留页内入口。 */ }
}

// 浏览会话只收起本连接的结果，不把它当成设备会话的已读或运行复核。
export function watchResultReading(timeline: HTMLElement, results: Pick<ScheduleResults, "viewed">, session: string, run?: Pick<ScheduleRun, "id" | "plan" | "anchor">) {
  function viewed() {
    if (document.hidden || !document.hasFocus() || !timeline.isConnected || !timeline.clientHeight || timeline.closest('[inert], [aria-hidden="true"]')) return
    // 平滑滚动开始不等于目标已可见；切回窗口时也不能沿用失焦前的位置。
    if (run) {
      if (!run.anchor) return
      const row = timeline.querySelector('[data-message-id="' + CSS.escape(run.anchor) + '"]')?.getBoundingClientRect()
      const view = timeline.getBoundingClientRect()
      if (!row || Math.min(row.bottom, view.bottom) <= Math.max(row.top, view.top)) return
    } else if (!atChatBottom(timeline)) return
    results.viewed(session, run)
  }
  viewed()
  timeline.addEventListener("scroll", viewed)
  window.addEventListener("focus", viewed)
  document.addEventListener("visibilitychange", viewed)
  document.addEventListener("focusin", viewed)
  return () => {
    timeline.removeEventListener("scroll", viewed)
    window.removeEventListener("focus", viewed)
    document.removeEventListener("visibilitychange", viewed)
    document.removeEventListener("focusin", viewed)
  }
}

export function scheduleNotifications(
  source: Pick<DeviceSchedules, "onFinished" | "runs" | "results">,
  { showToast, dismissToast }: { showToast: (input: ToastInput) => string; dismissToast: (id: string) => void },
  page: () => NoticePage,
  connection?: AbortSignal,
) {
  const native = new Map<string, { item: Notification; notice: ScheduleNotice }>()
  const pending: ScheduleNotice[] = []
  const showing = new Map<ScheduleNotice, { id: string; timer: ReturnType<typeof setTimeout> }>()
  let stopped = false
  let opening: { request: AbortController; notice: ScheduleNotice } | undefined
  let feedback: string | undefined

  function invalidate() {
    opening?.request.abort()
    opening = undefined
    if (feedback) dismissToast(feedback)
    feedback = undefined
  }
  function closeNative(session: string) {
    const previous = native.get(session)
    native.delete(session)
    try { previous?.item.close() } catch { /* 浏览器也可能已自行关闭。 */ }
  }
  function dismiss(notice: ScheduleNotice) {
    const visible = showing.get(notice)
    if (visible) {
      clearTimeout(visible.timer)
      dismissToast(visible.id)
      showing.delete(notice)
      publish()
    } else {
      const index = pending.indexOf(notice)
      if (index >= 0) pending.splice(index, 1)
    }
  }
  async function open(notice: ScheduleNotice, verify: boolean, result?: ScheduleResult, caller?: AbortSignal) {
    const { session, plan, id } = notice
    const stale = () => stopped || caller?.aborted || (result && !source.results?.snapshot().includes(result))
    if (!session || stale() || page().canOpen?.(session) === false) return
    invalidate()
    const withdraw = () => {
      if (native.get(session)?.notice === notice) closeNative(session)
      dismiss(notice)
    }
    if (!result) withdraw()
    if (verify && plan) {
      const request = new AbortController()
      opening = { request, notice }
      const cancel = () => request.abort()
      caller?.addEventListener("abort", cancel, { once: true })
      try {
        const found = await noticeTarget(source, notice, request.signal)
        if (request.signal.aborted || stale() || page().canOpen?.(session) === false) return
        if (!found) {
          // 链接不匹配不等于用户删除了运行。只移走这条旧提醒，不能屏蔽其他来源的合法结果。
          const invalid = source.results?.snapshot().find(row => row.notice === notice)
          if (invalid) source.results?.dismiss(invalid)
          feedback = showToast({ status: "error", title: page().text("missingRun") })
          return "missing" as const
        }
      } catch {
        if (request.signal.aborted || stale() || page().canOpen?.(session) === false) return
        if (result) return "failed" as const
        feedback = showToast({
          status: "error", title: page().text("runReadFailed"), duration: 0, dismissible: true,
          action: { label: page().text("retry"), onClick: () => { if (!request.signal.aborted) void open(notice, true) } },
        })
        return
      } finally {
        caller?.removeEventListener("abort", cancel)
      }
    } else if (verify && !page().hasSession(session)) return "failed" as const
    if (result) withdraw()
    source.results?.viewed(session, notice)
    page().open(session, plan ? { plan, run: id } : undefined)
    return "opened" as const
  }

  function announce(notice: ScheduleNotice, title: string) {
    const session = notice.session
    if (!session) return
    closeNative(session)
    const item = backgroundNotification(title, notice.name)
    if (!item) return
    native.set(session, { item, notice })
    item.onclick = () => {
      if (native.get(session)?.item !== item) return
      try { window.focus() } catch { /* 浏览器可能禁止自动聚焦，仍在原页面打开。 */ }
      void open(notice, true)
    }
    item.onclose = item.onerror = () => { if (native.get(session)?.item === item) native.delete(session) }
  }

  // 请求属于当前会话，不属于上一次运行。查看只撤下弹条，不消费结果、不作答。
  const announced = new WeakSet<InteractionAlert>()
  const requests = new Map<InteractionAlert, { id: string; item?: Notification }>()
  let rows: readonly RequestRow[] = [], viewing = ""
  function withdrawRequest(alert: InteractionAlert) {
    const shown = requests.get(alert)
    if (!shown) return
    requests.delete(alert)
    dismissToast(shown.id)
    try { shown.item?.close() } catch { /* 系统已关闭。 */ }
  }
  function syncRequests() {
    if (stopped) return
    const visible = !document.hidden && document.hasFocus() ? viewing : ""
    const active = new Set(rows.map(row => row.alert))
    for (const alert of requests.keys()) if (!active.has(alert) || visible === alert.session) withdrawRequest(alert)
    for (const { alert, name } of rows) {
      if (visible === alert.session || announced.has(alert)) continue
      announced.add(alert)
      const { text } = page()
      const title = text(alert.kind === "permission" ? "activity.awaitingApproval" : "activity.awaitingInput")
      const visit = () => {
        if (!requests.has(alert) || !page().openRequest(alert)) return false
        invalidate()
        withdrawRequest(alert)
        return true
      }
      const id = showToast({ title, description: name.slice(0, 300), status: "info", duration: 0, dismissible: true,
        action: { label: text("handleRequest"), onClick: visit } })
      const item = backgroundNotification(title, name)
      requests.set(alert, { id, item })
      if (!item) continue
      item.onclick = () => {
        if (requests.get(alert)?.item !== item || !visit()) return
        try { window.focus() } catch { /* 保留页内导航。 */ }
      }
      item.onclose = item.onerror = () => {
        const shown = requests.get(alert)
        if (shown?.item === item) shown.item = undefined
      }
    }
  }
  function updateRequests(next: readonly RequestRow[], session: string) {
    if (stopped) return
    if (!rows.length && next.length) {
      window.addEventListener("focus", syncRequests)
      window.addEventListener("blur", syncRequests)
      document.addEventListener("visibilitychange", syncRequests)
    } else if (rows.length && !next.length) {
      window.removeEventListener("focus", syncRequests)
      window.removeEventListener("blur", syncRequests)
      document.removeEventListener("visibilitychange", syncRequests)
    }
    rows = next
    viewing = session
    if (rows.length || requests.size) syncRequests()
  }

  // 补领一次最多返回 32 条，分批展示，避免提示栈截去尚未显示的记录。
  function publish() {
    while (!stopped && showing.size < 3 && pending.length) {
      const notice = pending.shift()!
      const display = noticePresentation(notice)!
      const { text } = page()
      const id = showToast({
        title: text(display.title), description: notice.name, status: display.tone,
        duration: display.duration, dismissible: true,
        action: notice.session ? { label: text("open"), onClick: () => {
          if (showing.has(notice)) void open(notice, false)
        } } : undefined,
      })
      const timer = setTimeout(() => { showing.delete(notice); publish() }, display.duration)
      showing.set(notice, { id, timer })
    }
  }
  // 从结果列表收起或删除运行时，同步撤下这一轮尚未过期的入口；不影响同一会话的其他轮次。
  const offWithdraw = source.results?.onWithdraw(match => {
    if (opening && match(opening.notice)) invalidate()
    for (const [session, { notice }] of native) if (match(notice)) closeNative(session)
    for (let i = pending.length - 1; i >= 0; i--) if (match(pending[i])) pending.splice(i, 1)
    for (const notice of showing.keys()) if (match(notice)) dismiss(notice)
  })
  const off = source.onFinished(notice => {
    const display = noticePresentation(notice)
    if (!display || stopped) return
    if (display.tone !== "neutral" || notice.status === "interrupted") page().finished?.(notice)
    pending.push(notice)
    publish()
    announce(notice, page().text(display.title))
  })
  function stop() {
    if (stopped) return
    updateRequests([], "")
    stopped = true
    off()
    offWithdraw?.()
    invalidate()
    connection?.removeEventListener("abort", stop)
    for (const session of native.keys()) closeNative(session)
    pending.length = 0
    for (const notice of showing.keys()) dismiss(notice)
  }
  if (connection?.aborted) stop()
  else connection?.addEventListener("abort", stop, { once: true })
  return { invalidate, stop, updateRequests, openResult: (row: ScheduleResult, signal: AbortSignal) => open(row.notice, true, row, signal) }
}

import { isRecord } from "./device-models.ts"
import { runStatus, type DeviceSchedules } from "./device-schedules.ts"

export type ScheduleNotice = {
  id: string
  plan?: string
  session?: string
  name: string
  status: string
  detail?: string
}

const identifier = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,160}$/.test(id)

// 通知不携带模型输出。旧设备没有计划编号，补领的无会话记录则会带空字符串。
export function readScheduleNotice(value: unknown): ScheduleNotice | undefined {
  if (!isRecord(value)) return
  const { id, plan, name, status, detail, session } = value
  if (!identifier(id) || typeof name !== "string" || !name.trim() || typeof status !== "string" || !status.trim() ||
    (plan !== undefined && !identifier(plan)) || (session !== undefined && session !== "" && !identifier(session)) ||
    (detail !== undefined && typeof detail !== "string")) return
  return { id, name, status, ...(plan && { plan }), ...(session && { session }), ...(detail && { detail }) }
}

export function noticePresentation(notice: ScheduleNotice) {
  const status = runStatus({ status: notice.status, detail: notice.detail ?? "" })
  if (!status && notice.status !== "unknown") return
  // 会话本身成功不代表自动跟进还在继续。
  const stopped = (status === "idle" || status === "error") && notice.detail === "adaptive_decision_missing"
  const attention = stopped || status === "error"
  const tone = attention ? "error" : status === "idle" ? "success" : "neutral"
  const title = stopped ? "adaptive_decision_missing" : !status ? "runStatusUnavailable"
    : status === "idle" ? "status_success" : "status_" + status
  return { tone, title, duration: attention ? 8000 : 4000 } as const
}

export type ScheduleResult = { notice: ScheduleNotice; received: number; order: number }
type Matches = (notice: ScheduleNotice) => boolean

export function noticeKey(n: ScheduleNotice) {
  return JSON.stringify([n.plan, n.id, n.session])
}

// 与会话已读标记和设备运行历史相互独立。只保存本次连接收到的终态，不读取或持久化聊天正文。
function resultInbox(signal: AbortSignal) {
  let rows: ScheduleResult[] = []
  // 一批补领结果可以同时到达，不能用毫秒时间戳定位追问所替换的那一行。
  let order = 0
  const nextOrder = () => ++order
  const listeners = new Set<() => void>()
  const removals = new Set<(match: Matches) => void>()
  const hidden = new Set<string>()
  // 已确认的删除不能被后续收起操作挤掉。只保留编号，到本连接结束为止。
  const deletedSessions = new Set<string>()
  const deletedPlans = new Set<string>()
  const deletedRuns = new Map<string, Set<string>>()
  function hide(id: string) {
    hidden.add(id)
    if (hidden.size > 512) hidden.delete(hidden.values().next().value!)
  }
  function update(next: ScheduleResult[]) {
    rows = next
    for (const fn of listeners) fn()
  }
  function clear(match: Matches, withdraw: boolean) {
    const next = rows.filter(({ notice }) => !match(notice))
    if (next.length !== rows.length) update(next)
    if (withdraw) for (const fn of removals) fn(match)
  }
  function forgetSessions(ids: readonly string[]) {
    const gone = new Set(ids)
    if (!gone.size) return
    for (const id of gone) deletedSessions.add(id)
    clear(n => !!n.session && gone.has(n.session), true)
  }
  signal.addEventListener("abort", () => {
    update([])
    hidden.clear()
    deletedSessions.clear()
    deletedPlans.clear()
    deletedRuns.clear()
    listeners.clear()
    removals.clear()
  }, { once: true })
  const results = {
    nextOrder,
    snapshot: () => rows as readonly ScheduleResult[],
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    onWithdraw(fn: (match: Matches) => void) { removals.add(fn); return () => { removals.delete(fn) } },
    dismiss(row: ScheduleResult) {
      if (!rows.includes(row)) return
      hide(noticeKey(row.notice))
      clear(n => n === row.notice, true)
    },
    viewed(session: string, run?: Pick<ScheduleNotice, "plan" | "id">) {
      clear(n => n.session === session && (!run || (n.id === run.id && n.plan === run.plan)), false)
    },
    forgetRun({ plan, id }: { plan: string; id: string }) {
      const plans = deletedRuns.get(id) ?? new Set<string>()
      plans.add(plan)
      deletedRuns.set(id, plans)
      clear(n => n.id === id && (!n.plan || n.plan === plan), true)
    },
    forgetPlan(plan: string) {
      deletedPlans.add(plan)
      clear(n => n.plan === plan, true)
    },
    forgetSessions,
  }
  function receive(notice: ScheduleNotice, terminal: boolean) {
    const key = noticeKey(notice)
    const removed = deletedRuns.get(notice.id)
    if (hidden.has(key) || (removed && (!notice.plan || removed.has(notice.plan))) ||
        (notice.session && deletedSessions.has(notice.session))) return false
    if (!terminal) return true
    // 即使旧结果已读或挤出列表，仍须撤下它的旧通知和正在查证的跳转。
    for (const fn of removals) fn(n => noticeKey(n) === key)
    if (!notice.session) return true
    const row = { notice, received: Date.now(), order: nextOrder() }
    update([row, ...rows.filter(r => noticeKey(r.notice) !== key)].slice(0, 50))
    return true
  }
  return { receive, results, deletedPlans }
}

export type ScheduleResults = ReturnType<typeof resultInbox>["results"]

// 每条设备连接独占一份接收队列。补领会消耗设备上的记录，不能通过可重试的 HTTP 读通道。
export function scheduleNoticeFeed(signal: AbortSignal, take?: () => Promise<unknown>) {
  const inbox = resultInbox(signal)
  const listeners = new Set<(notice: ScheduleNotice) => void>()
  const buffered: ScheduleNotice[] = []
  inbox.results.onWithdraw(match => {
    for (let i = buffered.length - 1; i >= 0; i--) if (match(buffered[i])) buffered.splice(i, 1)
  })
  const seen = new Map<string, { titles: Set<string>; terminal: boolean }>()
  let busy = false, again = false, delay = 1000
  let retry: ReturnType<typeof setTimeout> | undefined
  const listening = () => !signal.aborted && listeners.size > 0
  function publish() {
    while (listening() && buffered.length) {
      const notice = buffered.shift()!
      for (const listener of listeners) listener(notice)
    }
  }
  function receive(value: unknown, recovered = false) {
    if (signal.aborted) return
    const notice = readScheduleNotice(value)
    if (!notice) return
    const removed = !!notice.plan && inbox.deletedPlans.has(notice.plan)
    if (removed && recovered) return
    const display = noticePresentation(notice)
    if (!display) return
    const key = noticeKey(notice)
    const previous = seen.get(key)
    const terminal = display.tone !== "neutral"
    // 补领快照不能倒退实时终态。同义状态不重复提醒，但同一状态补报跟进停止要更新。
    if (previous?.titles.has(display.title) || (previous?.terminal && (recovered || !terminal))) return
    if (!inbox.receive(notice, terminal && !removed)) return
    const titles = previous?.titles ?? new Set<string>()
    titles.add(display.title)
    seen.delete(key)
    seen.set(key, { titles, terminal })
    if (seen.size > 512) seen.delete(seen.keys().next().value!)
    // 删除计划不取消已开始的运行。仍展示完成状态，但不再提供设备已隐藏的轮次入口。
    buffered.push(removed ? { ...notice, session: undefined } : notice)
    publish()
  }
  async function check() {
    if (!listening() || !take) return
    if (busy) { again = true; return }
    busy = true
    clearTimeout(retry)
    try {
      do {
        again = false
        const batch = await take()
        if (signal.aborted || !isRecord(batch) || !Array.isArray(batch.items)) return
        delay = 1000
        for (const item of batch.items) receive(item, true)
        // 已隐藏的运行可能令整批为空，仍按设备 more 标记继续。
        again ||= batch.more === true
      } while (again && listening())
    } catch (error) {
      // 握手早于登录就绪时，运行时在领取前明确拒绝。超时等结果不明的请求不重发。
      if (listening() && error instanceof Error && "code" in error && error.code === -32600 && error.message === "permission_denied") {
        retry = setTimeout(check, delay)
        delay = Math.min(60000, delay * 2)
      }
    } finally { busy = false }
  }
  signal.addEventListener("abort", () => {
    clearTimeout(retry)
    listeners.clear()
    buffered.length = 0
    seen.clear()
  }, { once: true })
  return {
    receive, check, results: inbox.results,
    subscribe(listener: (notice: ScheduleNotice) => void) {
      if (!signal.aborted) {
        listeners.add(listener)
        publish()
        void check()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) clearTimeout(retry)
      }
    },
  }
}

// 系统通知可能长期驻留。不要用同一聊天的最新一轮替代已删除或失效的记录。
export async function noticeTarget(source: Pick<DeviceSchedules, "runs">, notice: Pick<ScheduleNotice, "plan" | "id" | "session">, signal: AbortSignal) {
  if (!notice.plan || !notice.session) return
  signal.throwIfAborted()
  const rows = await source.runs({ id: notice.plan, run: notice.id }, signal)
  signal.throwIfAborted()
  return rows.find(row => row.id === notice.id && row.plan === notice.plan && row.session === notice.session)
}

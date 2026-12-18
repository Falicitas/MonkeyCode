import { excludedFromRunHistory, runReason, type DeviceSchedules, type RunReason, type SchedulePlan, type ScheduleRun, type ScheduleSession } from "./device-schedules.ts"

type Source = Pick<DeviceSchedules, "scope" | "run" | "runs" | "onSessionReady" | "canOpenSession">
type Plan = Pick<SchedulePlan, "id" | "rule">
export type RunPhase = "checkingReceipt" | "submitting" | "queued" | "starting"
export type RunOutcome = "runConfirmed" | "runStatusUnavailable" | "runUnconfirmed" | "reviewRequired" | "noSession"
type Callbacks = {
  progress: (phase: RunPhase) => void
  open: (run: ScheduleSession) => void
  finish: (result: RunOutcome, detail?: RunReason, excluded?: boolean) => void
}

// 回执属于当前标签页的执行目标，不随连接票据刷新而失效。
const receipts = new Map<string, string>()
function receiptKey(source: Source, id: string) {
  return "schedule.receipt." + JSON.stringify([...source.scope, id])
}
function readReceipt(key: string) {
  try { return receipts.get(key) ?? sessionStorage.getItem(key) }
  catch { return receipts.get(key) }
}
export function hasScheduleReceipt(source: Source, id: string) {
  return !!readReceipt(receiptKey(source, id))
}
function remember(key: string, requestId: string) {
  receipts.set(key, requestId)
  try { sessionStorage.setItem(key, requestId) } catch { /* 存储受限时在内存中核对 */ }
}
function forget(key: string, requestId: string) {
  if (readReceipt(key) !== requestId) return
  receipts.delete(key)
  try {
    if (sessionStorage.getItem(key) === requestId) sessionStorage.removeItem(key)
  } catch { /* 存储不可用 */ }
}

export function manualSchedules(source: Source) {
  let active: { id: string; stop: () => void } | undefined
  function start({ id, rule }: Plan, callbacks: Callbacks) {
    if (rule === "adaptive" || active?.id === id) return
    active?.stop()
    const key = receiptKey(source, id)
    const previous = readReceipt(key)
    const requestId = previous || crypto.randomUUID()
    remember(key, requestId)
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    let confirmed = false, delay = 500
    // 事件可能先于运行 RPC 返回。停止跟踪只能取消读取，不能取消设备执行。
    const off = source.onSessionReady(open)
    function stop() {
      active = undefined
      off()
      clearTimeout(timer)
      controller.abort()
    }
    function open(run: ScheduleSession) {
      if (signal.aborted || run.id !== requestId || run.plan !== id || !run.session.trim()) return
      forget(key, requestId)
      stop()
      if (source.canOpenSession(run.session)) callbacks.open(run)
      else callbacks.finish("noSession", "session_unavailable", false)
    }
    function finish(result: RunOutcome, run?: ScheduleRun) {
      if (result !== "runUnconfirmed" && result !== "runStatusUnavailable") forget(key, requestId)
      stop()
      callbacks.finish(result, run && runReason(run), run && excludedFromRunHistory(run))
    }
    async function check() {
      try {
        let run: ScheduleRun | undefined
        if (previous || confirmed) {
          const rows = await source.runs({ id, run: requestId }, signal)
          if (signal.aborted) return
          run = rows.find(row => row.id === requestId)
          if (!run && confirmed) return finish("runConfirmed")
        }
        // 仅首次运行，或旧回执已成功查询且没有匹配时，才提交同一个幂等编号。
        if (!run) {
          callbacks.progress("submitting")
          run = await source.run({ id, requestId })
          if (signal.aborted) return
        }
        if (run.id !== requestId || run.plan !== id || !run.manual) throw new Error("schedule_unconfirmed")
        confirmed = true
        if (run.session) return open(run)
        if (!["queued", "starting", "running"].includes(run.status)) return finish("noSession", run)
        callbacks.progress(run.status === "queued" ? "queued" : "starting")
        timer = setTimeout(check, delay)
        delay = Math.min(4000, delay * 2)
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof Error && error.message === "schedule_review_required") return finish("reviewRequired")
        finish(confirmed ? "runStatusUnavailable" : "runUnconfirmed")
      }
    }
    active = { id, stop }
    if (previous) callbacks.progress("checkingReceipt")
    void check()
  }
  return { start, stop: () => active?.stop() }
}

export function scheduleSessionSearch({ id, plan, session }: ScheduleSession) {
  return new URLSearchParams({ session, schedule: plan, run: id }).toString()
}

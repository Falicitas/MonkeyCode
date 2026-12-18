import type { Session, SessionSnapshot } from "./device-workspace"
import type { ResultNotice } from "./device-sidebar-status"
import type { ScheduleSession } from "./device-schedules"

// 只标识本连接内连续的 running 区间，不能用作设备的执行编号或追问引用。
export type RunningChat = { session: string; serial: number }

type Activity = {
  session: string
  running?: RunningChat
  manual?: ScheduleSession & { received: number }
  seq: number
  version: number
  status?: string
  agentsRunning?: boolean
  processesRunning?: boolean
  viewAgents?: boolean
  viewProcesses?: boolean
  styleChoice?: boolean
  goalStatus?: string
  goalVersion?: number
  goalTurn?: boolean
  result?: ResultNotice
  updatedAt?: string
  seenAt: number
  finishSeq?: number
  preparing?: boolean
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

// 目录、当前会话历史和推送共用同一份投影；快照能恢复运行状态，但不能把历史空闲或失败冒充新结果。
export function sidebarActivity() {
  const rows = new Map<string, Activity>()
  let serial = 0
  let version = 0
  function entry(id: string) {
    let row = rows.get(id)
    if (!row) { row = { session: id, seq: -1, version: 0, seenAt: -Infinity }; rows.set(id, row) }
    return row
  }
  function setStatus(row: Activity, status: string) {
    if (row.status === status) return
    if (row.running && status !== "running") row.manual = undefined
    row.running = status === "running" ? { session: row.session, serial: ++serial } : undefined
    if ((row.result === "success" && status !== "idle") || (row.result === "error" && status !== "error")) row.result = undefined
    if (status !== "running") row.styleChoice = false
    if (status === "running") row.goalTurn = row.goalStatus === "active"
    row.status = status
  }
  function setGoal(row: Activity, status?: string, version?: number) {
    if (status !== undefined && (version === undefined || version >= (row.goalVersion ?? -1))) {
      if (version !== undefined) row.goalVersion = version
      row.goalStatus = status
      if (status === "active") row.goalTurn = true
    }
    // 结束事件和目标状态可以分两次到达，不把暂停、阻塞或清除报成成功。
    if (row.goalTurn && row.result === "success" && row.goalStatus !== "active" && row.goalStatus !== "complete") row.result = undefined
  }
  function goalNotice(row: Activity, goal: unknown) {
    if (record(goal)) setGoal(row, goal.is_current === true && typeof goal.status === "string" ? goal.status : "",
      typeof goal.state_version === "number" ? goal.state_version : undefined)
    else setGoal(row, goal === null ? "" : undefined)
  }
  function read(id: string, updatedAt: string) {
    const row = rows.get(id), at = Date.parse(updatedAt)
    if (!row || !Number.isFinite(at)) return false
    row.seenAt = Math.max(row.seenAt, at)
    if (!row.result || !(row.seenAt >= Date.parse(row.updatedAt ?? ""))) return false
    row.result = undefined
    return true
  }
  return {
    get version() { return version },
    running(id: string) { return rows.get(id)?.running },
    // 手动试跑可能先于目录更新。仅用于提醒名称，不改变侧栏分组、路由和追问目标。
    scheduleReady(run: ScheduleSession) {
      const row = entry(run.session)
      row.manual = { ...run, received: ++version }
    },
    scheduleEnded({ session, plan, id }: { session?: string; plan?: string; id: string }) {
      const row = session ? rows.get(session) : undefined
      if (!row?.manual || row.manual.plan !== plan || row.manual.id !== id) return false
      row.manual = undefined
      return true
    },
    canMarkRead(id: string, updatedAt: string) {
      const row = rows.get(id)
      return !!row && (row.status === "idle" || row.status === "error" || row.status === "interrupted") &&
        Number.isFinite(Date.parse(updatedAt)) && Date.parse(updatedAt) === Date.parse(row.updatedAt ?? "")
    },
    read,
    consumeSuccess(id: string, displayedVersion: number) {
      const row = rows.get(id)
      if (!row || row.version > displayedVersion || row.result !== "success" || row.status !== "idle" ||
        row.agentsRunning || row.goalStatus === "active") return false
      if (row.updatedAt) read(id, row.updatedAt)
      row.result = undefined
      return true
    },
    goal(id: string, goal: SessionSnapshot["goal"]) {
      const row = entry(id)
      goalNotice(row, goal)
      row.version = ++version
    },
    observe(id: string, params: Record<string, unknown>) {
      const { state, eventSeq: seq } = params
      if (!record(state) || state.parent || typeof seq !== "number" || !Number.isSafeInteger(seq)) return false
      const row = entry(id)
      const goal = Object.hasOwn(params, "goalSummary") ? params.goalSummary : state.goal
      if (seq < row.seq) {
        if (!record(goal) || typeof goal.state_version !== "number" || goal.state_version <= (row.goalVersion ?? -1)) return false
        goalNotice(row, goal)
        row.version = ++version
        return true
      }
      const status = state.status, prior = row.status
      const queue = record(params.queue) ? params.queue : undefined
      if (queue && status !== "running" && prior !== "running") {
        row.preparing = typeof queue.submittingId === "string" && !queue.dispatchingId && Array.isArray(queue.messages) &&
          queue.messages.some(m => record(m) && m.id === queue.submittingId)
        if (row.preparing) row.result = undefined
      }
      const finish = params.finish === true && row.finishSeq !== seq
      row.seq = seq
      row.version = ++version
      if (typeof status === "string") setStatus(row, status)
      if (typeof state.updatedAt === "string") row.updatedAt = state.updatedAt
      const summary = record(params.taskSummary) ? params.taskSummary : undefined
      const tasks = Array.isArray(state.tasks) ? state.tasks.filter(record) : undefined
      if (typeof summary?.agentsRunning === "boolean") row.agentsRunning = summary.agentsRunning
      else if (tasks) row.agentsRunning = tasks.some(t => t.type === "agent" && t.status === "running")
      if (typeof summary?.processesRunning === "boolean") row.processesRunning = summary.processesRunning
      else if (tasks) row.processesRunning = tasks.some(t => t.type === "process" && t.status === "running")
      if (finish) {
        row.finishSeq = seq
        row.manual = undefined
      }
      if (finish && (params.queueContinues === true || params.scheduleFinished === true)) row.result = undefined
      else if (finish && status === "idle") row.result = "success"
      else if (status === "error" && (finish || prior === "running" || row.preparing)) row.result = "error"
      if (finish || status === "running" || status === "error" || status === "interrupted") row.preparing = false
      goalNotice(row, goal)
      if (typeof state.readAt === "string") read(id, state.readAt)
      if (row.result && row.seenAt >= Date.parse(row.updatedAt ?? "")) row.result = undefined
      return true
    },
    list(sessions: Session[], started: number) {
      const ids = new Set(sessions.map(s => s.id))
      for (const [id, row] of rows) if (!ids.has(id) && row.version <= started && (row.manual?.received ?? 0) <= started) rows.delete(id)
      for (const s of sessions) {
        const row = entry(s.id)
        if (row.version > started || Date.parse(s.updatedAt) < Date.parse(row.updatedAt ?? "")) continue
        if (row.manual && row.manual.received <= started && (s.schedulePlanId || s.previousScheduleSession)) row.manual = undefined
        setStatus(row, s.status)
        row.updatedAt = s.updatedAt
        row.agentsRunning = s.agentsRunning
        row.processesRunning = s.processesRunning
        setGoal(row, s.goalStatus ?? "", s.goalVersion)
        read(s.id, s.readAt)
      }
    },
    history(id: string, view: SessionSnapshot, updatedAt: string) {
      const row = entry(id)
      if ((view.eventSeq !== undefined && view.eventSeq < row.seq) || Date.parse(updatedAt) < Date.parse(row.updatedAt ?? "")) return
      if (view.eventSeq !== undefined) row.seq = view.eventSeq
      if (view.turn.status && view.turn.status !== row.status) {
        // 详情可能比同一时刻发出的目录先返回，不能让旧目录把新一轮运行改回空闲。
        row.version = ++version
        setStatus(row, view.turn.status)
      }
      if (view.goal !== undefined) goalNotice(row, view.goal)
      row.updatedAt = updatedAt
      row.styleChoice = view.turn.status === "running" && view.pendingStyleChoice === true
      row.viewAgents = view.runningTasks?.some(t => t.type === "agent")
      row.viewProcesses = view.runningTasks?.some(t => t.type === "process")
    },
    get(s: Session) {
      const row = rows.get(s.id)
      return {
        running: row?.running,
        requestPlan: s.schedulePlanId || (row?.running && !s.previousScheduleSession ? row.manual?.plan : undefined),
        updatedAt: row?.updatedAt ?? s.updatedAt,
        status: row?.status ?? s.status,
        agentsRunning: row?.agentsRunning ?? s.agentsRunning ?? row?.viewAgents,
        processesRunning: row?.processesRunning ?? s.processesRunning ?? row?.viewProcesses,
        styleChoice: row?.styleChoice,
        result: row?.result === "success" && row.goalStatus === "active" ? undefined : row?.result,
      }
    },
  }
}

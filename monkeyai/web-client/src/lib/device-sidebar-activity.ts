import type { Session, SessionSnapshot } from "./device-workspace"
import type { ResultNotice } from "./device-sidebar-status"

type Activity = {
  seq: number
  version: number
  status?: string
  agentsRunning?: boolean
  processesRunning?: boolean
  viewAgents?: boolean
  viewProcesses?: boolean
  styleChoice?: boolean
  goalStatus?: string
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
  let version = 0
  function entry(id: string) {
    let row = rows.get(id)
    if (!row) { row = { seq: -1, version: 0, seenAt: -Infinity }; rows.set(id, row) }
    return row
  }
  function setStatus(row: Activity, status: string) {
    if (row.status === status) return
    if ((row.result === "success" && status !== "idle") || (row.result === "error" && status !== "error")) row.result = undefined
    if (status !== "running") row.styleChoice = false
    if (status === "running") row.goalTurn = false
    row.status = status
  }
  function setGoal(row: Activity, status: string) {
    row.goalStatus = status
    if (status === "active") row.goalTurn = true
    if (row.goalTurn && row.result === "success" && status !== "active" && status !== "complete") row.result = undefined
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
    canMarkRead(id: string, updatedAt: string) {
      const row = rows.get(id)
      return !!row && (row.status === "idle" || row.status === "error" || row.status === "interrupted") &&
        Number.isFinite(Date.parse(updatedAt)) && Date.parse(updatedAt) === Date.parse(row.updatedAt ?? "")
    },
    read,
    observe(id: string, params: Record<string, unknown>) {
      const { state, eventSeq: seq } = params
      if (!record(state) || state.parent || typeof seq !== "number" || !Number.isSafeInteger(seq)) return false
      const row = entry(id)
      if (seq < row.seq) return false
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
      if (finish) row.finishSeq = seq
      if (finish && (params.queueContinues === true || params.scheduleFinished === true)) row.result = undefined
      else if (finish && status === "idle") row.result = "success"
      else if (status === "error" && (finish || prior === "running" || row.preparing)) row.result = "error"
      if (finish || status === "running" || status === "error" || status === "interrupted") row.preparing = false
      const goal = Object.hasOwn(params, "goalSummary") ? params.goalSummary : state.goal
      if (goal === null || record(goal)) setGoal(row, record(goal) && goal.is_current === true && typeof goal.status === "string" ? goal.status : "")
      if (typeof state.readAt === "string") read(id, state.readAt)
      if (row.result && row.seenAt >= Date.parse(row.updatedAt ?? "")) row.result = undefined
      return true
    },
    list(sessions: Session[], started: number) {
      const ids = new Set(sessions.map(s => s.id))
      for (const [id, row] of rows) if (!ids.has(id) && row.version <= started) rows.delete(id)
      for (const s of sessions) {
        const row = entry(s.id)
        if (row.version > started || Date.parse(s.updatedAt) < Date.parse(row.updatedAt ?? "")) continue
        setStatus(row, s.status)
        row.updatedAt = s.updatedAt
        row.agentsRunning = s.agentsRunning
        row.processesRunning = s.processesRunning
        setGoal(row, s.goalStatus ?? "")
        read(s.id, s.readAt)
      }
    },
    history(id: string, view: SessionSnapshot, updatedAt: string) {
      const row = entry(id)
      if ((view.eventSeq !== undefined && view.eventSeq < row.seq) || Date.parse(updatedAt) < Date.parse(row.updatedAt ?? "")) return
      if (view.eventSeq !== undefined) row.seq = view.eventSeq
      if (view.turn.status) setStatus(row, view.turn.status)
      row.updatedAt = updatedAt
      row.styleChoice = view.turn.status === "running" && view.pendingStyleChoice === true
      row.viewAgents = view.runningTasks?.some(t => t.type === "agent")
      row.viewProcesses = view.runningTasks?.some(t => t.type === "process")
    },
    get(s: Session) {
      const row = rows.get(s.id)
      return {
        status: row?.status ?? s.status,
        agentsRunning: row?.agentsRunning ?? s.agentsRunning ?? row?.viewAgents,
        processesRunning: row?.processesRunning ?? s.processesRunning ?? row?.viewProcesses,
        styleChoice: row?.styleChoice,
        result: row?.result === "success" && row.goalStatus === "active" ? undefined : row?.result,
      }
    },
  }
}

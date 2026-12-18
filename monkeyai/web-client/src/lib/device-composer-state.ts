import type { PlanStep } from "./device-workspace"
import type { SessionGoal } from "./device-goal"

export const activityLabels = {
  uploading: "正在上传附件…",
  preparing: "正在准备会话…",
  running: "任务执行中",
  awaitingApproval: "等待你的授权",
  awaitingInput: "等待你的回答",
  compacting: "正在压缩上下文…",
  interrupted: "本轮已中断",
  error: "执行出错",
}

export type SubmissionPhase = "creating" | "uploading" | "submitting"
export type Awaiting = "permission" | "question"

export function composerActivity(state: {
  awaiting?: Awaiting
  dispatch?: { preparing: boolean }
  submission?: SubmissionPhase
  status?: string
  goal?: SessionGoal
  compacting: boolean
}): keyof typeof activityLabels | undefined {
  if (state.awaiting) return state.awaiting === "permission" ? "awaitingApproval" : "awaitingInput"
  if (state.dispatch) return state.dispatch.preparing ? "preparing" : undefined
  if (state.submission) return state.submission === "uploading" ? "uploading" : undefined
  if (state.status === "error" || state.status === "running") return state.status
  if (state.compacting) return "compacting"
  if (state.status === "interrupted") {
    // 旧轮次已停止，但引擎已经将目标排入下一轮。保留聊天记录，不把旧状态当成当前进度。
    const goal = state.goal
    if (goal?.is_current && goal.status === "active" && goal.phase === "runnable" && !goal.current_execution_id) return
    return "interrupted"
  }
}

export type InputStage = "session" | "skill" | "files" | "resources"

export type SessionTask = {
  id: string
  type: "agent" | "process"
  status: "running" | "completed" | "error" | "stopped"
  subject: string
  command?: string
  sessionId?: string
  background: boolean
  ready: boolean
  startedAt?: number
  finishedAt?: number
  exitCode?: number
}

type TaskSummary = { agentsRunning: boolean; processesRunning?: boolean; settled?: boolean }
export type ComposerTasks = { plan: PlanStep[]; tasks?: SessionTask[]; runningTasks?: SessionTask[]; taskSummary?: TaskSummary; taskStatus?: string }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const sequence = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : -1

export function planSteps(value: unknown): PlanStep[] | undefined {
  if (!Array.isArray(value)) return
  const result: PlanStep[] = []
  for (const step of value) {
    if (!record(step) || typeof step.content !== "string" || (step.status !== "pending" && step.status !== "in_progress" && step.status !== "completed")) return
    result.push({ content: step.content, status: step.status })
  }
  return result
}
export function sessionTask(task: unknown): SessionTask | undefined {
  if (!record(task) || typeof task.id !== "string" || !task.id.trim() || (task.type !== "agent" && task.type !== "process")) return
  const { status } = task
  if (status !== "running" && status !== "completed" && status !== "error" && status !== "stopped") return
  return {
    id: task.id, type: task.type, status,
    subject: typeof task.subject === "string" ? task.subject : "",
    command: typeof task.command === "string" ? task.command : undefined,
    sessionId: typeof task.sessionId === "string" && task.sessionId.trim() ? task.sessionId : undefined,
    background: task.background === true, ready: task.ready === true,
    startedAt: typeof task.startedAt === "number" && Number.isFinite(task.startedAt) ? task.startedAt : undefined,
    finishedAt: typeof task.finishedAt === "number" && Number.isFinite(task.finishedAt) ? task.finishedAt : undefined,
    exitCode: typeof task.exitCode === "number" && Number.isSafeInteger(task.exitCode) ? task.exitCode : undefined,
  }
}

function taskFields(tasks?: SessionTask[]) {
  const runningTasks = tasks?.filter(task => task.status === "running")
  const taskSummary = runningTasks && {
    agentsRunning: runningTasks.some(t => t.type === "agent"),
    processesRunning: runningTasks.some(t => t.type === "process"),
  }
  return { tasks, runningTasks, taskSummary }
}

export function taskSnapshot(value: unknown) {
  return taskFields(Array.isArray(value) ? value.map(sessionTask).filter(t => t !== undefined) : undefined)
}

// 计划和子任务可在不同通知中更新，分别按版本合并，不能用旧历史覆盖较新的推送。
export function composerTaskFeed() {
  let value: ComposerTasks = { plan: [] }
  let planSeq = -1, tasksSeq = -1, statusSeq = -1
  return {
    get current() { return value },
    history(page: ComposerTasks & { eventSeq?: number; status?: string }) {
      const seq = sequence(page.eventSeq)
      if (seq >= statusSeq && page.status) { statusSeq = seq; value = { ...value, taskStatus: page.status } }
      if (seq >= planSeq) { planSeq = seq; value = { ...value, plan: page.plan } }
      if (seq >= tasksSeq) {
        const sameRevision = seq === tasksSeq
        tasksSeq = seq
        value = { ...value, tasks: page.tasks, runningTasks: page.runningTasks,
          taskSummary: page.taskSummary ?? (sameRevision ? value.taskSummary : undefined) }
      }
      return value
    },
    // 任务操作不带 eventSeq，只能更新发请求时的原记录，不能覆盖新快照或推送。
    receipt(original: SessionTask, next: SessionTask) {
      if (!value.tasks?.includes(original) || original.id !== next.id || original.type !== next.type ||
        original.status !== "running" || (next.status === original.status && next.ready === original.ready)) return
      value = { ...value, ...taskFields(value.tasks.map(task => task === original ? next : task)) }
      return value
    },
    notice(method: string, params: Record<string, unknown>): ComposerTasks | undefined {
      const update = record(params.update) ? params.update : undefined
      const state = method === "_monkeyai/session/state" && record(params.state) ? params.state : undefined
      const planOnly = method === "session/update" && update?.sessionUpdate === "plan"
      if (!planOnly && !state) return
      const seq = sequence(planOnly && record(params._meta) ? params._meta.eventSeq : params.eventSeq)
      if (seq < 0) return // 无修订的旧设备仍使用原有历史读取。
      const before = value
      if (state && seq >= statusSeq && typeof state.status === "string" && state.status) {
        statusSeq = seq; value = { ...value, taskStatus: state.status }
      }
      const plan = planSteps(planOnly ? update?.entries : state?.plan)
      if (plan && seq >= planSeq) { planSeq = seq; value = { ...value, plan } }
      if (state && seq >= tasksSeq) {
        const fields = taskSnapshot(state.tasks)
        const raw = params.taskSummary
        const summary = record(raw) && typeof raw.agentsRunning === "boolean" ? { agentsRunning: raw.agentsRunning,
          settled: raw.settled === true,
          ...(typeof raw.processesRunning === "boolean" ? { processesRunning: raw.processesRunning } : {}) } : undefined
        if (fields.tasks || summary || (Array.isArray(params.stateDeferred) && params.stateDeferred.includes("tasks"))) {
          tasksSeq = seq
          value = { ...value, ...fields, taskSummary: summary ?? fields.taskSummary ?? value.taskSummary }
        }
      }
      return value !== before ? value : undefined
    },
  }
}

export function backgroundActivity(tasks?: SessionTask[], summary?: { agentsRunning?: boolean; processesRunning?: boolean }) {
  const agents = tasks?.filter(task => task.type === "agent").length ?? 0
  const processes = (tasks?.length ?? 0) - agents
  const hasAgents = summary?.agentsRunning ?? !!agents
  const hasProcesses = summary?.processesRunning ?? !!processes
  if (!hasAgents && !hasProcesses) return
  // 摘要先到而清单还没跟上时，只报类型，不显示上一份清单的数量。
  if (!tasks || hasAgents !== !!agents || hasProcesses !== !!processes) return {
    label: hasAgents && hasProcesses ? "后台命令和任务运行中" : hasAgents ? "后台任务运行中" : "后台命令运行中",
  }
  const items = [processes && processes + " 条后台命令", agents && agents + " 个后台任务"].filter(Boolean)
  return { label: items.join("、") + "运行中", tasks }
}

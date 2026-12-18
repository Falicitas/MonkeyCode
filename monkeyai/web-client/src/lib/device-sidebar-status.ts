import type { Session } from "./device-workspace"

export const sidebarLabels = {
  awaitingApproval: "待确认", awaitingInput: "待回复", error: "出错", running: "执行中", success: "已完成",
  backgroundMixed: "后台命令和任务运行中", backgroundAgents: "后台任务运行中", backgroundCommands: "后台命令运行中",
} as const
export type SidebarStatus = keyof typeof sidebarLabels
export type ResultNotice = "success" | "error"

// 页头保留真实错误和中断；侧栏则只展示仍需关注的结果。
export function chatHeaderStatus(status: string | undefined, mark: SidebarStatus | undefined) {
  if (status === "error") return "error"
  if (mark === "awaitingApproval" || mark === "awaitingInput") return mark
  if (status === "running") return "running"
  if (mark === "error") return "error"
  if (status === "interrupted") return "interrupted"
  if (mark === "success") return "success"
}
const priority: SidebarStatus[] = ["awaitingApproval", "awaitingInput", "error", "running", "success", "backgroundMixed", "backgroundAgents", "backgroundCommands"]

export function sidebarStatus(s: Pick<Session, "status" | "agentsRunning" | "processesRunning">, request?: Session["pendingInteraction"], result?: ResultNotice): SidebarStatus | undefined {
  if (request === "permission") return "awaitingApproval"
  if (request === "question") return "awaitingInput"
  if (s.status === "running") return "running"
  if (result === "error") return "error"
  if (result === "success" && !s.agentsRunning) return "success"
  if (s.agentsRunning) return s.processesRunning ? "backgroundMixed" : "backgroundAgents"
  if (s.processesRunning) return "backgroundCommands"
}

export function rollupStatuses(statuses: Iterable<SidebarStatus | undefined>,
  describe = (key: SidebarStatus, count: number) => count + " 个" + sidebarLabels[key], separator = "、") {
  const counts = new Map<SidebarStatus, number>()
  for (const status of statuses) if (status) counts.set(status, (counts.get(status) ?? 0) + 1)
  const status = priority.find(key => counts.has(key))
  if (status) return { status, count: counts.get(status)!, summary: priority.filter(key => counts.has(key)).map(key => describe(key, counts.get(key)!)).join(separator) }
}

import type { DeviceChannel } from "./device-connection"
import { sessionTask, type SessionTask } from "./device-composer-state.ts"
import { isRecord } from "./device-models.ts"
import { stopTurn } from "./device-turn.ts"
import { readHistory } from "./device-workspace.ts"

const outputRefreshMs = 2000
export const taskKey = (task: SessionTask) => JSON.stringify([task.type, task.id, task.sessionId, task.startedAt])

export function canStopTask(channel: DeviceChannel, session: string, task: SessionTask) {
  return channel.canWrite && !!session && task.status === "running" &&
    (task.type === "process" || (task.background && !!task.sessionId && task.sessionId !== session))
}

async function processAction(channel: DeviceChannel, sessionId: string, task: SessionTask, action: "get" | "cancel", signal?: AbortSignal) {
  if (!sessionId || task.type !== "process") throw new Error("没有可操作的后台命令。")
  const result = await channel.request("_monkeyai/session/task", { sessionId, taskId: task.id, action }, signal)
  if (!isRecord(result) || (result.sessionId !== undefined && result.sessionId !== sessionId))
    throw new Error("设备返回的任务与当前会话不符。")
  const current = sessionTask(result.task)
  if (!current || current.type !== "process" || current.id !== task.id ||
    (task.startedAt !== undefined && current.startedAt !== task.startedAt)) throw new Error("设备返回的后台命令与所选任务不符。")
  if (action === "cancel" && current.status === "running" && result.stopped !== true)
    throw new Error("设备未确认停止，请核对任务状态。")
  const { output } = result
  if (output !== undefined && typeof output !== "string") throw new Error("设备返回的命令输出无效。")
  return { task: current, output }
}

// 仅在本次连接的当前会话内复用最近查看的输出，不缓存控制权限或任务回执。
export function taskOutputs(channel: DeviceChannel, session: string) {
  const entries = new Map<string, { text: string; at: number; finalStatus?: SessionTask["status"]; finishedAt?: number }>()
  return {
    get: (task: SessionTask) => entries.get(taskKey(task))?.text,
    async read(task: SessionTask, signal: AbortSignal) {
      const { task: current, output } = await processAction(channel, session, task, "get", signal)
      signal.throwIfAborted()
      const key = taskKey(task)
      // 设备有时只回任务状态，不能用它清空上次输出或判定已拿到最终文本。
      const text = output ?? entries.get(key)?.text ?? ""
      entries.delete(key)
      entries.set(key, {
        text, at: Date.now(), finishedAt: current.finishedAt,
        finalStatus: current.status !== "running" && output !== undefined ? current.status : undefined,
      })
      if (entries.size > 16) entries.delete(entries.keys().next().value!)
      return { task: current, output: text }
    },
    watch(task: SessionTask, read: (signal: AbortSignal) => Promise<void>, failed: () => void) {
      const cached = entries.get(taskKey(task))
      if (cached?.finalStatus === task.status && cached.finishedAt === task.finishedAt) return
      const running = task.status === "running"
      const delay = running && cached ? outputRefreshMs - Math.max(0, Date.now() - cached.at) : 0
      return watchTaskOutput(running, read, failed, delay)
    },
  }
}

export async function readAgentHistory(channel: DeviceChannel, session: string, task: SessionTask, signal: AbortSignal, cursor?: string) {
  if (task.type !== "agent" || !task.sessionId || task.sessionId === session) throw new Error("没有可读取的子代理会话。")
  const page = await readHistory(channel, task.sessionId, cursor, signal)
  const parent = page.sessionFields.parent
  if (!isRecord(parent) || parent.sessionId !== session || (parent.toolCallId !== undefined && parent.toolCallId !== task.id))
    throw new Error("子代理与所选任务不符。")
  return page
}

export async function stopBackgroundTask(channel: DeviceChannel, session: string, task: SessionTask, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!canStopTask(channel, session, task)) throw new Error("当前无法停止该任务。")
  if (task.type === "process") return (await processAction(channel, session, task, "cancel")).task

  // 远程取消必须绑定子会话自己的执行 ID，不能用父会话轮次或无条件取消兜底。
  const { turn } = await readAgentHistory(channel, session, task, signal)
  signal.throwIfAborted()
  if (!task.sessionId || !turn.executionId) throw new Error("未找到子代理的当前执行，请核对任务状态。")
  const result = await stopTurn(channel, task.sessionId, { field: "executionId", id: turn.executionId })
  if (result !== "stopped") throw new Error("子代理执行已变化或未能停止，请核对任务状态。")
}

// 响应后再安排下一次读取，避免慢设备上轮询重叠。终态只取最后一次输出。
export function watchTaskOutput(running: boolean, read: (signal: AbortSignal) => Promise<void>, failed: () => void, delay = 0) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout>, failures = 0
  async function refresh() {
    try {
      await read(signal)
      failures = 0
    } catch {
      if (signal.aborted) return
      if (++failures >= 3) failed()
    }
    if (!signal.aborted && (running || (failures > 0 && failures < 3))) timer = setTimeout(refresh, outputRefreshMs)
  }
  if (delay > 0) timer = setTimeout(refresh, delay)
  else void refresh()
  return () => { controller.abort(); clearTimeout(timer) }
}

import type { DeviceChannel } from "./device-connection"
import type { Session } from "./device-workspace"
import { validMachineId } from "./workspace-oauth.ts"

export type SidebarAction =
  | {
      kind: "renameSession" | "renameProject" | "relocate"
      id: string
      value: string
    }
  | { kind: "removeProject"; id: string }
  | {
      kind: "flag"
      ids: string[]
      field: "pinned" | "archived"
      value: boolean
    }
  | { kind: "delete"; ids: string[]; operationId: string }

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
export type SidebarActionResult = {
  succeeded: string[]
  failures: { id: string; reason: string; unconfirmed?: boolean }[]
}

// 设备 sessions/delete 每次最多接受 200 项。缩小选区必须是独立操作，不自动分批删除。
export const sidebarDeleteLimit = 200

// 确认框绑定原始集合；不能跳过已失效或刚开始运行的某一项，悄悄删除剩余会话。
export function sidebarDeleteIssue(ids: readonly string[], sessions: readonly Session[] | undefined,
  status: (session: Session) => string = session => session.status) {
  const pending = new Set(ids)
  if (!sessions || !pending.size || pending.size > sidebarDeleteLimit || pending.size !== ids.length || ids.some(id => !id.trim())) return "chatReadFailed"
  for (const row of sessions) {
    if (!pending.delete(row.id)) continue
    const state = status(row)
    if (state === "running") return "session_running"
    if (!["created", "idle", "error", "interrupted"].includes(state)) return "chatReadFailed"
  }
  if (pending.size) return "chatReadFailed"
}

// flags 返回写入后的真实状态；归档期间收到新消息可能会使它重新变为未归档。
function flagConfirmed(value: unknown, id: string, op: Extract<SidebarAction, { kind: "flag" }>) {
  if (!object(value) || typeof value.pinned !== "boolean" || (value.sessionId !== undefined && value.sessionId !== id)) return false
  if (op.field === "pinned") return value.pinned === op.value
  if (!op.value) return value.archivedAt === null
  return value.pinned === false && typeof value.archivedAt === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value.archivedAt) && Number.isFinite(Date.parse(value.archivedAt))
}

export async function applySidebarAction(
  ch: DeviceChannel,
  op: SidebarAction
): Promise<SidebarActionResult> {
  if (!ch.canWrite) throw new Error("当前设备连接为只读。")
  const result: SidebarActionResult = {
    succeeded: [],
    failures: [],
  }
  switch (op.kind) {
    case "renameSession":
      await ch.request("_monkeyai/session/rename", {
        sessionId: op.id,
        title: op.value,
      })
      break
    case "renameProject":
      await ch.request("_monkeyai/projects/update", {
        id: op.id,
        name: op.value,
      })
      break
    case "relocate":
      await ch.request("_monkeyai/projects/update", {
        id: op.id,
        cwd: op.value,
      })
      break
    case "removeProject":
      await ch.request("_monkeyai/projects/remove", { id: op.id })
      break
    case "flag": {
      const replies = await Promise.allSettled(
        op.ids.map(async (id) =>
          ch.request("_monkeyai/session/flags", {
            sessionId: id,
            [op.field]: op.value,
          })
        )
      )
      replies.forEach((reply, i) => {
        const id = op.ids[i]
        if (reply.status === "rejected") {
          result.failures.push({ id, reason: reply.reason instanceof Error ? reply.reason.message : "设备操作失败。" })
        } else if (flagConfirmed(reply.value, id, op)) result.succeeded.push(id)
        else result.failures.push({ id, reason: "设备未确认修改。", unconfirmed: true })
      })
      break
    }
    case "delete": {
      if (ch.connectionSignal?.aborted || !op.ids.length || op.ids.length > sidebarDeleteLimit || new Set(op.ids).size !== op.ids.length ||
          op.ids.some(id => !id.trim()) || !op.operationId.trim()) throw new Error("不能确认删除目标。")
      const _meta = { operationId: op.operationId }
      if (op.ids.length === 1) {
        const response = await ch.request("session/delete", {
          sessionId: op.ids[0],
          _meta,
        })
        if (
          !object(response) ||
          response.sessionId !== op.ids[0] ||
          response.deleted !== true
        )
          throw new Error("设备未确认删除，请刷新列表核对。")
        result.succeeded.push(op.ids[0])
        break
      }
      const response = await ch.request("_monkeyai/sessions/delete", {
        sessionIds: op.ids,
        _meta,
      })
      if (
        !object(response) ||
        !Array.isArray(response.deleted) ||
        !Array.isArray(response.failed)
      )
        throw new Error("设备未确认批量删除结果。")
      const pending = new Set(op.ids)
      for (const id of response.deleted) {
        if (typeof id !== "string" || !pending.delete(id))
          throw new Error("删除结果与所选会话不符。")
        result.succeeded.push(id)
      }
      for (const f of response.failed) {
        if (
          !object(f) ||
          typeof f.sessionId !== "string" ||
          typeof f.reason !== "string" ||
          !pending.delete(f.sessionId)
        )
          throw new Error("删除结果与所选会话不符。")
        result.failures.push({ id: f.sessionId, reason: f.reason })
      }
      if (pending.size) throw new Error("设备未返回完整的删除结果。")
    }
  }
  if ("id" in op) result.succeeded.push(op.id)
  return result
}

export type FolderPage = {
  path: string
  parent: string | null
  roots: { name: string; path: string; home: boolean }[]
  entries: { name: string; path: string }[]
  nextOffset: number | null
  revision: string
}

const folderServers = new WeakMap<DeviceChannel, string>()
const validPath = (value: unknown): value is string =>
  typeof value === "string" && !/[\0\r\n\uD800-\uDFFF]/u.test(value) &&
  /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+(?:\\|$))/i.test(value) && new TextEncoder().encode(value).length <= 16384

// 只对设备已返回的父路径校验单层子目录，不用浏览器所在系统的路径规则。
export function folderChild(path: string, name: string) {
  if (!validPath(path) || !name.trim() || name === "." || name === ".." || /[\\/\0\r\n]/.test(name)) return
  if (!path.startsWith("/") && (/[<>:"|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name))) return
  const separator = path.startsWith("/") || path[2] === "/" ? "/" : "\\"
  const child = path + (path.endsWith(separator) ? "" : separator) + name
  return validPath(child) ? child : undefined
}

function folderConnection(ch: DeviceChannel) {
  const server = folderServers.get(ch)
  const schedule = ch.schedules?.scope[2].toLowerCase()
  return !ch.connectionSignal?.aborted && (!server || !schedule || server === schedule)
}

function folderTarget(ch: DeviceChannel, target: unknown, user: string, machine: string) {
  if (!object(target) || !folderConnection(ch)) return false
  if (typeof target.userId !== "string" || target.userId.toLowerCase() !== user.toLowerCase() ||
    typeof target.machineId !== "string" || target.machineId.toLowerCase() !== machine.toLowerCase()) return false
  const expected = folderServers.get(ch) || ch.schedules?.scope[2].toLowerCase()
  if (target.serverId === undefined) return !expected && !ch.folderPageLimit
  return validMachineId(user) && validMachineId(machine) && Object.keys(target).length === 3 &&
    typeof target.serverId === "string" && validMachineId(target.serverId) && (!expected || expected === target.serverId.toLowerCase())
}

function folderEntry(entry: unknown) {
  if (!object(entry) || typeof entry.name !== "string" || !entry.name || entry.name.length > 1024 ||
    !validPath(entry.path) || (entry.home !== undefined && typeof entry.home !== "boolean"))
    throw new Error("设备目录条目无效。")
  return { name: entry.name, path: entry.path, home: entry.home === true }
}

export async function readSidebarFolder(
  ch: DeviceChannel,
  user: string,
  machine: string,
  path: string,
  offset = 0,
  revision?: string,
  signal?: AbortSignal
): Promise<FolderPage> {
  if (!ch.canBrowseFolders || !folderConnection(ch)) throw new Error("当前连接不支持浏览设备目录。")
  if (signal?.aborted) throw new DOMException("已取消读取。", "AbortError")
  if ((path && !validPath(path)) || !Number.isSafeInteger(offset) || offset < 0 || (offset > 0 && (!path || !revision)))
    throw new Error("directory_path_invalid")
  const v = await ch.request("_monkeyai/directories/list", {
    ...(path ? { path } : {}),
    ...(offset ? { offset, revision } : {}),
  }, signal)
  if (signal?.aborted) throw new DOMException("已取消读取。", "AbortError")
  if (!ch.canBrowseFolders || !object(v) || !object(v.target) || !folderTarget(ch, v.target, user, machine))
    throw new Error("目录与当前设备不符。")
  if (revision !== undefined && (revision !== v.revision || path !== v.path)) throw new Error("directory_changed")
  if (
    !validPath(v.path) ||
    (v.parent !== null && !validPath(v.parent)) ||
    typeof v.revision !== "string" ||
    !v.revision || v.revision.length > 128 ||
    ((ch.folderPageLimit || v.roots !== undefined) && !Array.isArray(v.roots)) ||
    (Array.isArray(v.roots) && v.roots.length > 32) ||
    !Array.isArray(v.entries) || v.entries.length > (ch.folderPageLimit ?? 100) ||
    (v.nextOffset !== null &&
      (typeof v.nextOffset !== "number" ||
        !Number.isSafeInteger(v.nextOffset) ||
        v.nextOffset <= offset))
  )
    throw new Error("设备目录已变化或返回数据无效，请重新打开。")
  const roots = Array.isArray(v.roots) ? v.roots.map(folderEntry) : []
  const entries = v.entries.map(folderEntry).map(({ name, path }) => ({ name, path }))
  if (new Set(entries.map(entry => entry.path)).size !== entries.length) throw new Error("设备目录条目重复。")
  if (typeof v.target.serverId === "string") folderServers.set(ch, v.target.serverId.toLowerCase())
  return { path: v.path, parent: v.parent, revision: v.revision, nextOffset: v.nextOffset, roots, entries }
}

export async function createDeviceFolder(
  ch: DeviceChannel,
  user: string,
  machine: string,
  path: string,
  name: string
) {
  if (!ch.canCreateFolders || !folderConnection(ch))
    throw new Error("当前设备连接不支持新建文件夹或未获写入授权。")
  const expected = folderChild(path, name)
  if (!expected)
    throw new Error("请输入单个文件夹名称，不要包含路径。")
  const v = await ch.request("_monkeyai/directories/create", { path, name })
  if (!ch.canCreateFolders || !object(v) || !object(v.target) || !folderTarget(ch, v.target, user, machine) || v.path !== expected)
    throw new Error("设备未确认新文件夹，请刷新目录核对。")
  if (typeof v.target.serverId === "string") folderServers.set(ch, v.target.serverId.toLowerCase())
  return v.path
}

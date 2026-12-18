import type { DeviceChannel } from "./device-connection.ts"
import type { ScheduleSpec } from "./device-schedules.ts"
import { cleanConnectorChanges, knowledgeConnectorId } from "./device-connectors.ts"
import { isRecord } from "./device-models.ts"

type Target = { id: string; project: string; expert: string; revision?: number }
type Directory = { rules?: { id: string; required: boolean }[]; local?: string[] }
type OriginFloor = { revision: number; preferences: number; deleted?: boolean }
export type OriginPreferences = ReturnType<typeof readScheduleOrigin>
export type ReadScheduleOrigin = (target: Target, signal: AbortSignal) => Promise<OriginPreferences>

function invalid(): never { throw new Error("来源聊天资源未确认。") }
const version = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const utf8 = new TextEncoder()

// Go 按 UTF-8 字节排序；不能使用界面语言排序，也不能将缺字段的精简页当成空偏好。
function entries<T>(value: unknown, parse: (item: unknown) => T) {
  if (!isRecord(value)) invalid()
  const keys = Object.keys(value).sort((a, b) => {
    let i = 0
    while (i < a.length && i < b.length) {
      const x = a.codePointAt(i)!, y = b.codePointAt(i)!
      if (x !== y) return x - y
      i += x > 0xffff ? 2 : 1
    }
    return a.length - b.length
  })
  return new Map(keys.map(key => {
    if (!key || utf8.encode(key).length > 256) invalid()
    return [key, parse(value[key])] as const
  }))
}
const flags = (value: unknown) => entries(value, item => typeof item === "boolean" ? item : invalid())

export function readScheduleOrigin(page: unknown, target: Target) {
  if (!isRecord(page) || page.readingPage !== true || !isRecord(page.session) || page.expertSwitchPending) invalid()
  const s = page.session
  if (!target.id || s.id !== target.id || s.archivedAt || s.parent || s.pendingExpertSwitch ||
      (s.projectId === undefined ? "" : s.projectId) !== target.project ||
      (s.expertId === undefined ? "" : s.expertId) !== target.expert) invalid()
  const { configurationRevision: revision = 0, resourcePreferencesRevision: preferencesRevision = 1 } = s
  const prefs = s.resourcePreferences
  if (!version(revision) || revision < (target.revision ?? 0) || !version(preferencesRevision) ||
      !isRecord(prefs) || !isRecord(prefs.builtin_tools)) invalid()
  // 不持有消息或知识库范围。内置过滤仅用于对照保存结果，绝不作为草稿选项传回。
  const filter: NonNullable<ScheduleSpec["frozenBuiltinTools"]> = {}
  for (const key of ["blacklist", "whitelist"] as const) {
    const names = prefs.builtin_tools[key]
    if (names === undefined) continue
    if (!Array.isArray(names) || !names.every(name => typeof name === "string")) invalid()
    filter[key] = [...names]
  }
  return {
    revision, preferencesRevision, filter,
    enabled: flags(prefs.enabled),
    bindings: entries(prefs.connector_bindings, item => typeof item === "string" ? item : invalid()),
    tools: entries(prefs.tool_states, flags),
  }
}

// 对齐 scheduledChatChoices。凭证重置工具，所以绑定必须在前，工具例外必须在最后。
export function scheduleOriginChoices(prefs: OriginPreferences, directory: Directory) {
  const rows: object[] = [], skills: string[] = []
  const rules = directory.rules && new Map(directory.rules.map(item => [item.id, item.required]))
  const local = directory.local && new Set(directory.local)
  const knowledge = "mcp/server/" + knowledgeConnectorId
  for (const [connectorId, credentialId] of prefs.bindings) {
    if (connectorId === knowledgeConnectorId || !prefs.enabled.get("mcp/server/" + connectorId)) continue
    const binding = { kind: "connector_credential", connectorId, credentialId }
    if (!cleanConnectorChanges([binding]).length) return
    rows.push(binding)
  }
  for (const [id, enabled] of prefs.enabled) {
    if (id.startsWith("skill/")) {
      if (enabled) skills.push(id)
    } else if (id.startsWith("rule/")) {
      if (!rules) return
      if (rules.get(id) === false) rows.push({ kind: "resource", id, enabled })
    } else if (id.startsWith("mcp/") && id !== knowledge) {
      if (!enabled) {
        if (id.startsWith("mcp/server/")) continue
        if (!local) return
        if (local.has(id.slice(4))) continue
      }
      const item = { kind: "resource", id, enabled }
      if (!cleanConnectorChanges([item]).length) return
      rows.push(item)
    }
  }
  rows.push({ kind: "skill_selection", ids: skills })
  for (const [server, tools] of prefs.tools) {
    const on = prefs.enabled.get("mcp/" + server)
    if (on === false || (on === undefined && server.startsWith("server/"))) continue
    for (const [name, enabled] of tools) {
      const item = { kind: "mcp_tool", server, name, enabled }
      // 设备保留已启用的知识库工具例外，但不复制选库。该行也不能被普通连接器的重置清除。
      if (server !== "server/" + knowledgeConnectorId && !cleanConnectorChanges([item]).length) return
      rows.push(item)
    }
  }
  return JSON.stringify(rows)
}

// 设备比较原串决定是否捕获。独立选择恰好与旧串相同时，保留相同 JSON 值但明确发送替换。
export function independentResources(raw: string, origin: string) {
  if (raw !== origin) return raw
  if (!raw) return "[]"
  return raw === "[]" ? "" : raw + " "
}

// 仅用于核对设备重新编码的捕获结果。保留行序、数组顺序与缺字段/空数组区别。
export function sameCapturedResources(raw: string, saved: string) {
  function rows(value: string) {
    const list: unknown = value ? JSON.parse(value) : []
    if (!Array.isArray(list) || !list.every(isRecord)) invalid()
    return JSON.stringify(list.map(row => Object.keys(row).sort().map(key => [key, row[key]])))
  }
  try { return rows(raw) === rows(saved) } catch { return false }
}

// 常规页面计划由 Spec.Valid 校验原串；只有切出原聊天才由 chatResourceChoices 重新编码。
export function exceedsResourceLimit(raw: string | undefined, capture: boolean) {
  if (!raw) return false
  return capture ? exceedsCaptureLimit(raw) : utf8.encode(raw).length > 16 * 1024
}

export function exceedsCaptureLimit(raw: string) {
  if (!raw) return false
  // 设备会重新 marshal，HTML 特殊字符和两个行分隔符会转义为六字节。
  let rows: unknown
  try { rows = JSON.parse(raw) } catch { return true }
  if (!Array.isArray(rows) || rows.length > 1000 || !rows.every(isRecord)) return true
  const wire = JSON.stringify(rows).replace(/[<>&\u2028\u2029]/g, "\\u0000")
  return utf8.encode(wire).length > 16 * 1024
}

// 每次只跟踪当前来源；失效事件先废弃旧响应，重读不能接受低于已观察版本的页。
export function watchScheduleOrigin(device: Pick<DeviceChannel, "listen" | "connectionSignal">, read: ReadScheduleOrigin,
  target: Target, update: (value: OriginPreferences | "loading" | "failed") => void,
  floor: OriginFloor = { revision: 0, preferences: 0 }) {
  let request: AbortController | undefined
  floor.revision = Math.max(floor.revision, target.revision ?? 0)
  let closed = false
  function refresh() {
    if (closed || device.connectionSignal?.aborted) return
    if (floor.deleted) return update("failed")
    request?.abort()
    const current = request = new AbortController()
    update("loading")
    void read({ ...target, revision: floor.revision }, current.signal).then(value => {
      if (current.signal.aborted || device.connectionSignal?.aborted) return
      if (value.revision < floor.revision || value.preferencesRevision < floor.preferences) return update("failed")
      floor.revision = value.revision
      floor.preferences = value.preferencesRevision
      update(value)
    }, () => {
      if (!current.signal.aborted && !device.connectionSignal?.aborted) update("failed")
    })
  }
  const off = device.listen((method, id, params) => {
    if (id !== target.id || closed) return
    if (method === "_monkeyai/session/deleted") {
      floor.deleted = true
      close()
      update("failed")
      return
    }
    const state = method === "_monkeyai/session/state" && isRecord(params.state) ? params.state : undefined
    if (!state && method !== "_monkeyai/session/resources/changed" && method !== "_monkeyai/session/resources/invalidated") return
    const config = (state ?? params).configurationRevision
    const prefs = state ? state.resourcePreferencesRevision : params.preferencesRevision
    if (state || (version(config) && version(prefs))) {
      if ((!version(config) || config <= floor.revision) && (!version(prefs) || prefs <= floor.preferences)) return
    }
    if (version(prefs)) floor.preferences = Math.max(floor.preferences, prefs)
    if (version(config)) floor.revision = Math.max(floor.revision, config)
    refresh()
  })
  function close() {
    if (closed) return
    closed = true
    request?.abort()
    off()
    device.connectionSignal?.removeEventListener("abort", close)
  }
  if (device.connectionSignal?.aborted) close()
  else {
    device.connectionSignal?.addEventListener("abort", close, { once: true })
    refresh()
  }
  return { refresh, close }
}

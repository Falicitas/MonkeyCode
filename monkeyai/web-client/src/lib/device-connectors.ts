import {
  connectorPublicFieldIssue,
  type Connector,
  type ConnectorAuth,
  type ConnectorClient,
  type CreationReceipt,
} from "./workspace-connectors.ts"
import type { Message } from "./device-workspace"
import { scheduleService, type ScheduleConnector } from "./schedule-connector.ts"

export type ConnectorChange =
  | { kind: "resource"; id: string; enabled: boolean }
  | { kind: "connector_credential"; connectorId: string; credentialId: string }
  | { kind: "mcp_tool"; server: string; name: string; enabled: boolean }
  | { kind: "builtin_tool"; name: string; enabled: boolean }
export type ToolDefinition = { name: string; description?: string; enabled?: boolean }
type Row = Record<string, unknown>
const row = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v)
const rows = (v: unknown) => (Array.isArray(v) ? v.filter(row) : [])
const str = (v: unknown) => (typeof v === "string" ? v : "")
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [])
const pairs = (v: unknown) => (row(v) ? Object.entries(v) : [])
const flags = (v: unknown) =>
  new Map(pairs(v).flatMap(([k, b]) => (typeof b === "boolean" ? [[k, b] as const] : [])))
export const knowledgeConnectorId = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"
const kb = knowledgeConnectorId
const infrastructure = new Set([
  "CapabilitySearch",
  "ToolSearch",
  "ToolLoad",
  "SkillSearch",
  "SkillLoad",
  "Skill",
  "Workflow",
  "StructuredOutput",
])
const legacyScheduleTools = new Set(["CronCreate", "CronList", "CronDelete", "ScheduleWakeup"])
const id = (s: unknown): s is string => typeof s === "string" && /^[\w-]+$/.test(s) && s !== kb
const name = (s: unknown): s is string => typeof s === "string" && !!s.trim() && !/[\x00-\x1f\x7f]/.test(s)
const validKey = (s: unknown): s is string =>
  name(s) && (s.startsWith("server/") ? id(s.slice(7)) : !s.includes("/"))
const validAccessId = (k: unknown): k is string =>
  id(k) ||
  (typeof k === "string" && k.startsWith("local:") && validKey(k.slice(6)) && !k.slice(6).startsWith("server/"))
export function cleanConnectorChanges(value: unknown): ConnectorChange[] {
  const out: ConnectorChange[] = []
  for (const c of rows(value)) {
    if (c.kind === "connector_credential" && id(c.connectorId) && id(c.credentialId))
      out.push({ kind: c.kind, connectorId: c.connectorId, credentialId: c.credentialId })
    if (typeof c.enabled !== "boolean") continue
    if (c.kind === "resource" && typeof c.id === "string" && c.id.startsWith("mcp/") && validKey(c.id.slice(4)))
      out.push({ kind: c.kind, id: c.id, enabled: c.enabled })
    if (c.kind === "mcp_tool" && validKey(c.server) && name(c.name))
      out.push({ kind: c.kind, server: c.server, name: c.name, enabled: c.enabled })
    if (c.kind === "builtin_tool" && name(c.name) && !infrastructure.has(c.name))
      out.push({ kind: c.kind, name: c.name, enabled: c.enabled })
  }
  return out
}
export function changeKey(c: ConnectorChange) {
  return c.kind === "resource"
    ? c.id
    : c.kind === "connector_credential"
      ? "account/" + c.connectorId
      : JSON.stringify([c.kind, c.kind === "mcp_tool" ? c.server : "", c.name])
}
export function replaceConnectorChange(
  previous: ConnectorChange[],
  change: ConnectorChange,
  item?: Connection
): ConnectorChange[] {
  if (
    item?.personal &&
    item.server &&
    item.account &&
    (change.kind === "mcp_tool" || (change.kind === "resource" && change.enabled))
  ) {
    const pinned = replaceConnectorChange(previous, {
      kind: "connector_credential",
      connectorId: item.server,
      credentialId: item.account.id,
    })
    return change.kind === "mcp_tool" ? replaceConnectorChange(pinned, change) : pinned
  }
  const server = change.kind === "connector_credential" ? "server/" + change.connectorId : undefined
  // 同一凭证重新启用时去掉关闭标记，保留绑定在前、工具偏好在后的应用顺序。
  if (
    change.kind === "connector_credential" &&
    previous.some(
      (c) =>
        c.kind === "connector_credential" &&
        c.connectorId === change.connectorId &&
        c.credentialId === change.credentialId
    )
  )
    return previous.filter((c) => c.kind !== "resource" || c.id !== "mcp/" + server)
  return [
    ...previous.filter(
      (c) =>
        changeKey(c) !== changeKey(change) &&
        !(
          server &&
          ((c.kind === "resource" && c.id === "mcp/" + server) || (c.kind === "mcp_tool" && c.server === server))
        )
    ),
    change,
  ]
}
export function connectorDependencies(value: unknown) {
  return new Map(
    rows(value).flatMap((c) => {
      const key = c.connector_id ?? c.id
      return id(key)
        ? [
            [
              key,
              { required: c.required === true, allow: list(c.tool_allowlist), deny: list(c.tool_denylist) },
            ] as const,
          ]
        : []
    })
  )
}
export type Dependencies = ReturnType<typeof connectorDependencies>
function preferences(raw: unknown) {
  const p = row(raw) ? raw : {},
    builtin = row(p.builtin_tools) ? p.builtin_tools : {}
  return {
    enabled: flags(p.enabled),
    bindings: new Map(pairs(p.connector_bindings).map(([k, v]) => [k, str(v)])),
    tools: new Map(pairs(p.tool_states).map(([k, v]) => [k, flags(v)])),
    white: list(builtin.whitelist),
    black: list(builtin.blacklist),
  }
}
function definitions(v: unknown) {
  return Array.isArray(v)
    ? rows(v)
        .filter((t) => name(t.name) && t.enabled !== false)
        .map((t) => ({ name: str(t.name), description: str(t.description) }))
    : undefined
}
// 仅投影必要展示和版本字段，绝不保留 MCP 地址、请求头、环境变量或原始工具参数。
function service(c: Row) {
  const key = str(c.id),
    mode = c.authorization_mode
  const accounts = rows(c.credentials)
    .filter((a) => id(a.id) && a.authorization_status === "authorized" && row(a.mcp_gateway))
    .map((a) => ({
      id: str(a.id),
      name: str(a.name),
      revision: typeof a.revision === "number" ? a.revision : 0,
      version: [
        str(a.tools_version),
        str(a.config_revision),
        typeof a.config_revision === "number" ? a.config_revision : 0,
      ],
      tools: definitions(a.tools),
    }))
  return {
    id: key,
    name: str(c.name) || key,
    description: str(c.description),
    slug: str(c.slug),
    icon: str(c.icon_path),
    runtime: str(c.runtimeName),
    mode:
      mode === "none" || mode === "independent" || mode === "centralized"
        ? (mode as Connector["authorization_mode"])
        : undefined,
    authorized:
      mode === "none" || c.authorization_status === "authorized" || c.authorization_status === "not_required",
    account: str(c.credential_id),
    accounts,
    tools: definitions(c.tools),
    version: str(c.tools_version),
    count: typeof c.toolCount === "number" ? c.toolCount : undefined,
    search: [...pairs(c.name_i18n), ...pairs(c.description_i18n), ...rows(c.tags).map((t) => ["", t.name])]
      .map((pair) => str(pair[1]))
      .join(" "),
  }
}
export function connectorDirectory(config: Row) {
  const catalog = row(config.server) ? config.server.connectors : undefined,
    status = row(config.resourceSyncStatus) ? config.resourceSyncStatus.connectors : undefined
  const prefs = preferences(config.resourcePreferences)
  const local = rows(config.mcp)
    .filter((s) => validKey(s.name) && !str(s.name).startsWith("server/"))
    .map((s) => {
      const key = str(s.name)
      if (!prefs.enabled.has("mcp/" + key)) prefs.enabled.set("mcp/" + key, s.enabled !== false)
      prefs.tools.set(key, new Map([...flags(s.tool_states), ...(prefs.tools.get(key) ?? [])]))
      return { key, runtime: str(s.runtimeName) || key }
    })
  const capabilities = pairs(config.capabilities).flatMap(([cap, v]) =>
    row(v)
      ? list(v.servers).filter(validKey).map((key) => ({ key, cap, auto: v.auto === true }))
      : []
  )
  const services = rows(catalog)
    .filter((c) => id(c.id) && c.has_effective_content !== false)
    .map(service)
  const unavailable =
    !Array.isArray(catalog) ||
    !row(config.resourcePreferences) ||
    !row(config.resourcePreferences.enabled) ||
    (row(status) && status.state === "error")
  const hidden = rows(catalog)
    .filter((c) => c.id === kb)
    .map((c) => str(c.runtimeName))
    .filter(Boolean)
  return {
    prefs,
    services,
    // 刷新期间仍可能返回上一次发布的列表，不能用它认定计划中的服务已下架。
    catalogReady: !unavailable && (status === undefined || (row(status) && status.state === "ok")) &&
      Array.isArray(catalog) && catalog.every(c => row(c) && (id(c.id) || c.id === kb)) &&
      new Set(services.map(c => c.id)).size === services.length,
    local,
    localComplete: Array.isArray(config.mcp) && config.mcp.length === local.length && !config.mcpError,
    hidden,
    auto: new Map(capabilities.filter((c) => c.auto).map((c) => [c.key, c.cap])),
    hostServers: new Set(capabilities.map((c) => c.key)),
    experts: new Map(rows(config.expertSummaries).map((e) => [str(e.id), connectorDependencies(e.connectors)])),
    error: unavailable ? "设备连接器目录未确认，请刷新。" : "",
  }
}
function parent(item: Row) {
  const key = str(item.parent_id)
  if (!key.startsWith("mcp-server/")) return ""
  try {
    return decodeURIComponent(key.slice(11))
  } catch {
    return ""
  }
}
export function connectorState(value: Row) {
  const snapshot = row(value.snapshot) ? value.snapshot : undefined
  const items = rows(snapshot?.items)
    .filter((i) => i.kind === "mcp_server" || i.kind === "tool")
    .map((i) => ({
      kind: str(i.kind),
      id: str(i.id),
      name: str(i.name),
      source: i.source == null ? undefined : str(i.source),
      parent: parent(i),
      parentId: str(i.parent_id),
      enabled: i.enabled === true,
      available: i.available === true,
      reason: str(i.reason),
      status: str(i.status),
    }))
  const failures = new Map(
    pairs(value.connectorFailures).map(([key, reason]) => [
      key,
      { reason: str(reason), tool: row(value.failedConnectorTools) ? str(value.failedConnectorTools[key]) : "" },
    ])
  )
  return {
    prefs: preferences(value.preferences),
    missingSnapshot: value.snapshot === null || (Array.isArray(snapshot?.items) && !snapshot.items.length),
    dependencies: connectorDependencies(row(value.expert) ? value.expert.connectors : null),
    hidden: rows(value.connectors)
      .filter((c) => c.id === kb)
      .map((c) => str(c.runtimeName))
      .filter(Boolean),
    resolved: rows(value.connectors)
      .filter((c) => id(c.id))
      .map(service),
    items,
    failures,
    updating: value.updating === true,
    unsupported: new Map(
      rows(value.connectorIssues)
        .filter((i) => i.code === "tool_name_unsupported")
        .map((i) => [str(i.connector_id), list(i.tools)])
    ),
  }
}
type State = ReturnType<typeof connectorState> & { schedule?: ScheduleConnector | null }
type Directory = ReturnType<typeof connectorDirectory>
type Item = State["items"][number]

// 仅在会话快照被整份裁剪、或只剩下定时服务时补读，不给普通同名连接或草稿换来源。
export function needsScheduleConnector(directory: Directory, state: State) {
  if (directory.hostServers.has(scheduleService) ||
      directory.local.some(c => c.key === scheduleService || c.runtime === scheduleService) ||
      directory.services.some(c => c.runtime === scheduleService) || state.resolved.some(c => c.runtime === scheduleService) ||
      state.hidden.includes(scheduleService) || directory.hidden.includes(scheduleService) ||
      state.items.some(i => i.kind === "tool" && i.parent === scheduleService)) return false
  const server = state.items.find(i => i.kind === "mcp_server" && i.name === scheduleService)
  return server ? server.source === "mcp" : state.missingSnapshot
}

function issue(item?: Item) {
  if (!item) return ""
  if (item.reason === "session_policy" || item.reason === "filtered") return "restricted"
  if (item.status === "preparing" || item.status === "connecting") return "connecting"
  if (item.status === "draining") return "finishing"
  if (item.reason === "not_discovered" ||
    (item.kind === "mcp_server" && item.enabled && item.status === "disconnected" && !item.available && !item.reason))
    return "notDiscovered"
  return item.enabled &&
    !item.available &&
    !["resource_disabled", "tool_disabled", "workflow_internal"].includes(item.reason)
    ? "unavailable"
    : ""
}
function builtinSelected(p: State["prefs"], key: string) {
  return !p.black.includes(key) && (!p.white.length || p.white.includes(key))
}
export function projectConnectors(
  directory: Directory,
  expert: string,
  changes: ConnectorChange[] = [],
  state?: State,
  preview?: Dependencies,
  frozen = false
) {
  const deps = state?.dependencies ?? preview ?? directory.experts.get(expert)
  // 来自聊天的快照只叠加任务中显式保存的开关，不继承设备后来绑定的凭证与工具。
  const source = state?.prefs ?? directory.prefs
  const defaults = !state && frozen ? undefined : source
  const enabled = new Map(defaults?.enabled)
  const bindings = new Map(defaults?.bindings)
  const tools = new Map(defaults?.tools)
  if (!state) {
    for (const [id, d] of deps ?? []) if (d.required) enabled.set("mcp/server/" + id, true)
    for (const c of changes) {
      if (c.kind === "resource") enabled.set(c.id, c.enabled)
      if (c.kind === "connector_credential") {
        if (bindings.get(c.connectorId) !== c.credentialId) tools.delete("server/" + c.connectorId)
        bindings.set(c.connectorId, c.credentialId)
        enabled.set("mcp/server/" + c.connectorId, true)
      }
      if (c.kind === "mcp_tool") tools.set(c.server, new Map(tools.get(c.server)).set(c.name, c.enabled))
    }
  }
  const catalog = new Map(directory.services.map((s) => ["server/" + s.id, s])),
    resolved = new Map(state?.resolved.map((s) => ["server/" + s.id, s])),
    local = new Map(directory.local.map((s) => [s.key, s.runtime]))
  const keys = new Set([...local.keys(), ...catalog.keys(), ...resolved.keys()]),
    byRuntime = new Map(directory.local.map((s) => [s.runtime, s.key]))
  for (const s of [...directory.services, ...(state?.resolved ?? [])])
    if (s.runtime) byRuntime.set(s.runtime, "server/" + s.id)
  for (const hidden of [...directory.hidden, ...(state?.hidden ?? [])]) byRuntime.set(hidden, "server/" + kb)
  const items = state?.items ?? []
  if (state) for (const k of directory.auto.keys()) keys.add(k)
  for (const item of items) {
    const runtime = item.kind === "mcp_server" ? item.name : item.parent
    const key = byRuntime.get(runtime) ?? runtime
    if (validKey(key)) keys.add(key)
  }
  const supplement = state?.schedule !== undefined && needsScheduleConnector(directory, state) ? state.schedule : undefined
  if (supplement) keys.add(scheduleService)
  if (supplement === null) keys.delete(scheduleService)
  const connections = [...keys].filter(validKey).map((key) => {
    const c = catalog.get(key),
      r = resolved.get(key),
      service = c ?? r,
      server = service?.id
    const runtime = r?.runtime || c?.runtime || local.get(key) || key
    const item = items.find((i) => i.kind === "mcp_server" && i.name === runtime),
      change = { kind: "resource" as const, id: "mcp/" + key, enabled: true }
    const dep = (server && deps?.get(server)) || undefined
    const personal = c?.mode === "independent",
      choices = c?.accounts ?? [],
      bound = server ? bindings.get(server) : undefined
    const account = personal
      ? bound
        ? choices.find((a) => a.id === bound)
        : choices.length === 1
          ? choices[0]
          : undefined
      : undefined
    const same = !personal || (!!account && account.id === r?.account)
    const known = same ? r?.tools : undefined,
      listed = personal ? account?.tools : c?.tools
    const children = same ? items.filter((i) => i.kind === "tool" && i.parent === runtime) : []
    // 名称不是来源。宿主能力、本地服务和已解析的账号连接都可能使用同一运行名。
    const group = key === scheduleService ? supplement : undefined
    const deviceSchedule = !!group ||
      key === scheduleService && !service && !local.has(key) && !directory.hostServers.has(key) &&
      (item?.source ?? children[0]?.source) === "mcp"
    const restricted = group?.locked ?? (issue(item) === "restricted")
    const selected = group?.selected ?? (deviceSchedule && restricted ? !!item?.enabled : enabled.get(change.id) ?? item?.enabled ?? false)
    const allowed = (n: string) => (!dep?.allow.length || dep.allow.includes(n)) && !dep?.deny.includes(n)
    const unsupported = server ? state?.unsupported.get(server) : undefined
    function project(definitions: ToolDefinition[], authoritative = false) {
      const byName = new Map(
        definitions.filter((t) => t.enabled !== false && allowed(t.name)).map((t) => [t.name, t.description ?? ""])
      )
      if (!authoritative)
        for (const child of children) if (!byName.has(child.name) && allowed(child.name)) byName.set(child.name, "")
      return [...byName].map(([name, description]) => {
        const child = children.find((i) => i.name === name),
          invalid = unsupported?.includes(name)
        const preference = tools.get(key)?.get(name)
        // 关闭后宿主可能把工具从白名单移除。只有本会话明确关闭的项能恢复，不能解锁策略禁用项。
        const userDisabled = deviceSchedule && preference === false && child?.reason === "filtered"
        const problem = userDisabled ? "" : issue(child)
        const locked = problem === "restricted"
        return {
          name,
          description,
          selected: deviceSchedule && locked ? !!child?.enabled : preference ?? child?.enabled ?? true,
          locked: !!invalid || locked || (deviceSchedule && restricted),
          issue: invalid ? "toolNameUnsupported" : selected ? problem : "",
          change: { kind: "mcp_tool", server: key, name, enabled: true } as ConnectorChange,
        }
      })
    }
    // 首页需要核对授权，但只有展开菜单或校验具体工具时才需要生成完整工具列表。
    let projected: ReturnType<typeof project> | undefined
    const authorized = personal ? !!account : c?.authorized,
      required = !!dep?.required
    const authIssue =
      server && !c
        ? "请刷新设备目录"
        : c && !authorized
          ? personal && choices.length
            ? "请选择凭证"
            : "需要授权"
          : ""
    const failure = server ? state?.failures.get(server) : undefined
    const lookup =
      c && authorized && !known && !listed?.length && !children.length
        ? JSON.stringify([server, c.mode, account?.id ?? c.account, account?.revision, account?.version, c.version])
        : undefined
    const systemName =
      directory.auto.get(key) === "browser"
        ? "内置浏览器"
        : key === "monkeyai-office"
          ? "内置办公工具"
          : key === "desktop_skills"
            ? "技能、专家与连接器管理"
            : key === "monkeyai-canvas"
              ? "内置画布"
              : key === "monkeyai-media"
                ? "内置媒体"
                : key
    return {
      key,
      server,
      local: local.has(key),
      deviceSchedule,
      runtime,
      name: service?.name || (local.has(key) ? key : systemName),
      slug: c?.slug,
      description: service?.description || (local.has(key) ? "设备本地" : ""),
      search: [key, c?.slug, c?.search].join(" "),
      icon: c?.icon,
      selected,
      required,
      restricted,
      issue: group?.issue ?? issue(item),
      authIssue,
      change,
      personal,
      account,
      bound,
      choices,
      mode: c?.mode,
      failure,
      lookup,
      project,
      count: c?.count,
      get tools() {
        return projected ??= group ? group.tools.map(t => ({
            ...t, locked: restricted || t.locked, description: "",
            change: { kind: "mcp_tool", server: key, name: t.name, enabled: true } as ConnectorChange,
          })) : project(known ?? listed ?? [], !!known)
      },
      set tools(value: ReturnType<typeof project>) { projected = value },
      allowed,
    }
  })
  // 同一会话只给出一套可操作的定时工具；旧引擎独立运行的聊天仍保留原开关。
  const hasSchedule = connections.some((c) => c.deviceSchedule)
  const builtin = items
    .filter((i) => i.kind === "tool" && i.id.startsWith("builtin-tool/") && !infrastructure.has(i.name) &&
      !(hasSchedule && legacyScheduleTools.has(i.name)))
    .map((i) => ({
      name: i.name,
      description: "",
      locked: issue(i) === "restricted",
      issue: issue(i),
      selected: builtinSelected(source, i.name),
      change: { kind: "builtin_tool", name: i.name, enabled: true } as ConnectorChange,
    }))
  return { connections, builtin }
}
export type ConnectorView = ReturnType<typeof projectConnectors>
export type Connection = ConnectorView["connections"][number]

// 切换语言只影响当前菜单，详情和开关仍用同一个服务键。原名也能命中搜索。
export function connectorMenuRows<T extends Connection>(rows: T[], scheduleTitle: string) {
  return rows.map((c) => c.deviceSchedule ? { ...c, name: scheduleTitle } : c)
}

export function matchesConnector(query: string, ...fields: string[]) {
  const text = fields.join(" ").normalize("NFKC").toLowerCase()
  return query.normalize("NFKC").trim().toLowerCase().split(/\s+/u).every((word) => text.includes(word))
}

// 远程设备会拒绝向页面直接发接入请求，但会把失败的工具调用写入本轮历史。
// 仅用于提示用户自行处理；不是待回答的问题，不能凭工具参数创建服务或发起授权。
export type ConnectorRecovery = { call: string; connector?: string; label?: string; requiredTool?: string }
export function failedConnectorAccess(messages: readonly Message[]): ConnectorRecovery | undefined {
  const turn = messages.at(-1)?.turnId
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== "assistant" || message.turnId !== turn) return
    for (let j = message.parts.length - 1; j >= 0; j--) {
      const call = message.parts[j]
      if (call.type !== "tool_call" || call.name !== "mcp__desktop_skills__RequestConnectorAccess") continue
      const input = call.input
      if (
        call.status !== "failed" ||
        !call.id ||
        !row(input) ||
        !["user", "expert", "skill"].includes(str(input.source))
      )
        return
      if (
        (input.connector_id != null && typeof input.connector_id !== "string") ||
        (input.name != null && typeof input.name !== "string")
      )
        return
      const connector = str(input.connector_id),
        label = str(input.name).trim(),
        tool = str(input.required_tool).trim()
      if (
        !!connector === !!label ||
        (connector && !validAccessId(connector)) ||
        (label && (!name(label) || label.length > 200))
      )
        return
      if (
        input.required_tool != null &&
        (typeof input.required_tool !== "string" || (tool && !/^[A-Za-z0-9_.-]{1,256}$/.test(tool)))
      )
        return
      return {
        call: JSON.stringify([message.id, call.id]),
        connector: connector || undefined,
        label: label || undefined,
        requiredTool: tool || undefined,
      }
    }
  }
}
export function recoveryCandidates(recovery: ConnectorRecovery, items: Connection[]) {
  const label = recovery.label?.toLowerCase()
  // 与设备目录一致，只剥离目录名称上的服务标注，不模糊匹配描述或地址。同名项交给用户选择。
  function matches(value?: string) {
    if (!label || !value) return false
    const full = value.trim().toLowerCase()
    const short = full.replace(/(?: mcp server|mcp|连接器|連接器| connector|开放平台|開放平台)$/, "").trim()
    return full === label || (short === label && Array.from(short).length >= 2)
  }
  return items.filter((c) => {
    if (!c.local && !c.mode) return false
    const target = c.local ? "local:" + c.key : c.server
    if (recovery.connector) return target === recovery.connector
    return target?.toLowerCase() === label || matches(c.name) || matches(c.slug) || matches(c.runtime)
  })
}

export function connectorKey(change: Exclude<ConnectorChange, { kind: "builtin_tool" }>) {
  return change.kind === "connector_credential" ? "server/" + change.connectorId :
    change.kind === "resource" ? change.id.slice(4) : change.server
}

export function connectorTarget(view: ConnectorView, change: ConnectorChange) {
  if (!cleanConnectorChanges([change]).length) throw new Error("无效的连接器选择。")
  if (change.kind === "builtin_tool") {
    if (!view.builtin.some((t) => t.name === change.name && !t.locked)) throw new Error("当前不能更改此内置工具。")
    return
  }
  const key = connectorKey(change)
  const item = view.connections.find((c) => c.key === key)
  if (!item || item.restricted || (!item.server && key.startsWith("server/")))
    throw new Error("连接器不可用，请刷新后重新选择。")
  if (change.kind === "resource" && !change.enabled) {
    if (item.required) throw new Error("专家需要此连接器。")
    return item
  }
  if (change.kind === "connector_credential") {
    if (!item.personal || !item.choices.some((c) => c.id === change.credentialId))
      throw new Error("凭证已失效，请重新选择。")
  } else if (item.authIssue) throw new Error(item.name + "：" + item.authIssue)
  if (
    change.kind === "mcp_tool" &&
    (!item.selected || !item.allowed(change.name) || !item.tools.some((t) => t.name === change.name && !t.locked))
  )
    throw new Error("工具不可用，请重新选择。")
  return item
}
export function confirmedConnector(state: State, c: ConnectorChange) {
  const p = state.prefs
  switch (c.kind) {
    case "resource":
      return p.enabled.get(c.id) === c.enabled
    case "connector_credential":
      return (
        p.bindings.get(c.connectorId) === c.credentialId && p.enabled.get("mcp/server/" + c.connectorId) === true
      )
    case "builtin_tool":
      return builtinSelected(p, c.name) === c.enabled
    case "mcp_tool":
      return p.tools.get(c.server)?.get(c.name) === c.enabled
  }
}
export function loadedConnector(state: State, c: Connection, requiredTool?: string) {
  const server = state.items.find(
    (i) => i.kind === "mcp_server" && i.name === c.runtime && i.enabled && i.available
  )
  return (
    !!server &&
    !state.updating &&
    c.selected &&
    !c.restricted &&
    !c.authIssue &&
    (!c.personal || state.resolved.some((r) => r.id === c.server && r.account === c.account?.id)) &&
    state.items.some(
      (i) =>
        i.kind === "tool" &&
        i.parentId === server.id &&
        (!requiredTool || i.name === requiredTool) &&
        i.enabled &&
        i.available &&
        c.tools.some((t) => t.name === i.name && t.selected && !t.locked)
    )
  )
}
export async function connectorTools(
  client: Pick<ConnectorClient, "check" | "inspect" | "toolSnapshot">,
  c: Connection,
  signal: AbortSignal,
  probe = false,
  credentialId = c.account?.id,
  requiredTool?: string
) {
  if (!c.server || !c.mode) throw new Error("请刷新连接器目录。")
  const choice = c.choices.find((a) => a.id === credentialId)
  if (c.personal && !choice) throw new Error("请选择可用凭证。")
  const account =
    c.personal && choice
      ? {
          id: choice.id,
          name: choice.name,
          revision: choice.revision,
          authorization_status: "authorized",
          connection_status: "",
        }
      : undefined
  const service: Connector = {
    id: c.server,
    name: c.name,
    ownership_type: "",
    authorization_mode: c.mode,
    credentials: account ? [account] : [],
  }
  signal.throwIfAborted()
  const timeout = AbortSignal.timeout(probe ? 90000 : 15000)
  const readSignal = AbortSignal.any([signal, timeout])
  if (probe) {
    await client.check(service, readSignal, account)
    readSignal.throwIfAborted()
  }
  const tools = await (probe ? client.inspect : client.toolSnapshot)(service, readSignal, account)
  readSignal.throwIfAborted()
  const available = tools.filter((t) => c.allowed(t.name))
  if (probe && !available.length) throw new Error("已连接，但没有可用工具。请检查工具权限。")
  if (requiredTool && !available.some((t) => t.name === requiredTool))
    throw new Error("连接器未提供所需工具：" + requiredTool)
  return available
}
// 新建成功不等于已启用。只凭本次回执决定下一步，不能用目录里的首个账号代替保存结果。
export function connectorCreationStep(result: CreationReceipt, auth: ConnectorAuth) {
  if (result.pending) return { kind: "pending" } as const
  if (result.unverified || result.credential === "skipped")
    return { kind: "review" } as const
  if (auth === "oauth") return { kind: "configure" } as const
  if (auth === "http_header" && (result.credential !== "saved" || !result.credentialId))
    return { kind: "select" } as const
  return { kind: "enable", account: auth === "http_header" ? result.credentialId : undefined } as const
}

export type AccessSetup = {
  name: string
  conflict?: boolean
  url?: string
  keyPage?: string
  description?: string
  auth?: "none" | "http_header" | "oauth"
  header?: string
  scheme?: string
  authorizationUrl?: string
  tokenUrl?: string
}
export type ConnectorAccess = {
  id: string
  name: string
  action: string
  credentialId?: string
  requiredTool?: string
  evidence?: string
  repair?: string
  candidates: { id: string; name: string }[]
  setup?: AccessSetup
}

// 只接收专用接入请求里的公开说明，不从工具输入、原始请求头或凭证推导默认值。
function readAccessSetup(name: string, setup: unknown): AccessSetup {
  if (!row(setup)) return { name }
  if (setup.conflict) return { name, conflict: true }
  function publicUrl(value: unknown) {
    const raw = str(value)
    if (raw.length > 512 || !/^https:\/\//i.test(raw) || /[\s?#%\\@]/.test(raw)) return
    try {
      const url = new URL(raw)
      if (/^(?:\/[a-z][a-z0-9._~-]{0,31})*\/?$/i.test(url.pathname)) return url.href
    } catch {
      return
    }
  }
  const auth = setup.auth
  const description = str(setup.description)
  const header = str(setup.header)
  const scheme = str(setup.scheme)
  return {
    name,
    url: publicUrl(setup.url),
    keyPage: publicUrl(setup.keyPage),
    description: connectorPublicFieldIssue("description", description) ? "" : description,
    auth: auth === "oauth" || auth === "http_header" || auth === "none" ? auth : undefined,
    ...(auth === "http_header" && /^[a-z][a-z0-9-]{0,63}$/i.test(header) && {
      header,
      scheme: /^(Bearer|Token|Basic)$/i.test(scheme) ? scheme : undefined,
    }),
    ...(auth === "oauth" && {
      authorizationUrl: publicUrl(setup.authorizationUrl),
      tokenUrl: publicUrl(setup.tokenUrl),
    }),
  }
}

export function readConnectorAccess(v: unknown): ConnectorAccess | undefined {
  if (!row(v) || !Array.isArray(v.candidates)) return
  const action = str(v.action) || "enable",
    target = str(v.id),
    repair = row(v.repair) ? v.repair : undefined
  if (
    !["enable", "create", "create_credential", "select_credential", "authorize_credential", "repair"].includes(
      action
    ) ||
    (target && !validAccessId(target))
  )
    return
  const candidates = rows(v.candidates).flatMap((c) =>
    validAccessId(c.id) && name(c.name) ? [{ id: c.id, name: c.name }] : []
  )
  if (
    candidates.length !== v.candidates.length ||
    (repair && (!target || repair.id !== target)) ||
    (target && !candidates.some((c) => c.id === target))
  )
    return
  if (action === "create" && (target || candidates.length || !name(v.name) || !name(v.requiredTool))) return
  const account = repair?.credentialId || v.credentialId
  return {
    action,
    id: target,
    name: str(v.name),
    requiredTool: str(v.requiredTool),
    credentialId: id(account) ? account : undefined,
    evidence: target ? undefined : str(v.evidence),
    repair: repair ? str(repair.reason) || "unknown" : undefined,
    candidates: target ? candidates.filter((c) => c.id === target) : candidates,
    setup: action === "create" ? readAccessSetup(str(v.name), v.setup) : undefined,
  }
}

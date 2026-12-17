import type { Connector, ConnectorClient } from "./workspace-connectors"
import type { Message } from "./device-workspace"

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
const kb = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"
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
  const auto = pairs(config.capabilities).flatMap(([cap, v]) =>
    row(v) && v.auto === true
      ? list(v.servers)
          .filter(validKey)
          .map((key) => [key, cap] as const)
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
    local,
    hidden,
    auto: new Map(auto),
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
type State = ReturnType<typeof connectorState>
type Directory = ReturnType<typeof connectorDirectory>
type Item = State["items"][number]
function issue(item?: Item) {
  if (!item) return ""
  if (item.reason === "session_policy" || item.reason === "filtered") return "受会话策略限制"
  if (item.status === "preparing" || item.status === "connecting") return "正在连接"
  if (item.status === "draining") return "正在结束"
  if (item.reason === "not_discovered" || (item.enabled && item.status === "disconnected" && !item.available))
    return "尚未发现工具"
  return item.enabled &&
    !item.available &&
    !["resource_disabled", "tool_disabled", "workflow_internal"].includes(item.reason)
    ? "暂不可用"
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
  preview?: Dependencies
) {
  const deps = state?.dependencies ?? preview ?? directory.experts.get(expert)
  const source = state?.prefs ?? directory.prefs,
    enabled = new Map(source.enabled),
    bindings = new Map(source.bindings),
    tools = new Map(source.tools)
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
  const builtin = items
    .filter((i) => i.kind === "tool" && i.id.startsWith("builtin-tool/") && !infrastructure.has(i.name))
    .map((i) => ({
      name: i.name,
      description: "",
      locked: issue(i) === "受会话策略限制",
      issue: issue(i),
      selected: builtinSelected(source, i.name),
      change: { kind: "builtin_tool", name: i.name, enabled: true } as ConnectorChange,
    }))
  const connections = [...keys].filter(validKey).map((key) => {
    const c = catalog.get(key),
      r = resolved.get(key),
      service = c ?? r,
      server = service?.id
    const runtime = r?.runtime || c?.runtime || local.get(key) || key
    const item = items.find((i) => i.kind === "mcp_server" && i.name === runtime),
      change = { kind: "resource" as const, id: "mcp/" + key, enabled: true }
    const selected = enabled.get(change.id) ?? item?.enabled ?? false,
      dep = (server && deps?.get(server)) || undefined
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
        return {
          name,
          description,
          selected: tools.get(key)?.get(name) ?? child?.enabled ?? true,
          locked: !!invalid || issue(child) === "受会话策略限制",
          issue: invalid ? "工具名称不受支持" : selected ? issue(child) : "",
          change: { kind: "mcp_tool", server: key, name, enabled: true } as ConnectorChange,
        }
      })
    }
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
          : key === "desktop_schedules"
            ? "定时任务"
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
      runtime,
      name: service?.name || (local.has(key) ? key : systemName),
      slug: c?.slug,
      description: service?.description || (local.has(key) ? "设备本地" : ""),
      search: [key, c?.slug, c?.search].join(" "),
      icon: c?.icon,
      selected,
      required,
      restricted: issue(item) === "受会话策略限制",
      issue: authIssue || issue(item),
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
      tools: project(known ?? listed ?? [], !!known),
      allowed,
    }
  })
  return { connections, builtin }
}
export type ConnectorView = ReturnType<typeof projectConnectors>
export type Connection = ConnectorView["connections"][number]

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

export function connectorTarget(view: ConnectorView, change: ConnectorChange) {
  if (!cleanConnectorChanges([change]).length) throw new Error("无效的连接器选择。")
  if (change.kind === "builtin_tool") {
    if (!view.builtin.some((t) => t.name === change.name && !t.locked)) throw new Error("当前不能更改此内置工具。")
    return
  }
  const key =
    change.kind === "connector_credential"
      ? "server/" + change.connectorId
      : change.kind === "resource"
        ? change.id.slice(4)
        : change.server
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
export type AccessSetup = {
  name: string
  url?: string
  description?: string
  auth?: "none" | "http_header" | "oauth"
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
  const setup = row(v.setup) ? v.setup : {}
  const publicUrl = (v: unknown) => {
    try {
      const url = new URL(str(v))
      if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash) return url.href
    } catch {
      return
    }
  }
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
    setup:
      action === "create"
        ? {
            name: str(v.name),
            ...(!setup.conflict && {
              url: publicUrl(setup.url),
              description: str(setup.description),
              auth:
                setup.auth === "oauth" || setup.auth === "http_header" || setup.auth === "none"
                  ? setup.auth
                  : undefined,
              authorizationUrl: publicUrl(setup.authorizationUrl),
              tokenUrl: publicUrl(setup.tokenUrl),
            }),
          }
        : undefined,
  }
}

import type { DeviceChannel } from "./device-connection"
import type { DefaultWriter } from "./device-defaults"
import { invalidateResourceImage, invalidateResourcePages, resourceImage, type FirstPage } from "./resource-first-pages.ts"
import type { Recipient, ShareReview } from "./workspace-skill-sharing"

export type ConnectorAccount = {
  id: string
  name: string
  revision: number
  authorization_status: string
  connection_status: string
  created_at?: string
  last_checked_at?: string | null
  header_names?: string[]
  mcp_gateway?: { url?: string }
  gatewayAvailable?: boolean
}

export type Connector = {
  id: string
  name: string
  description?: string
  name_i18n?: Record<string, string>
  description_i18n?: Record<string, string>
  tags?: { id: string; name: string }[]
  ownership_type: string
  user?: { id: string; name?: string; email?: string } | null
  shared_users?: { id: string }[]
  shared_groups?: { id: string }[]
  sharedUserCount?: number
  sharedGroupCount?: number
  review_status?: string
  approval_id?: string
  reason?: string
  has_effective_content?: boolean
  icon_path?: string
  authorization_mode?: "none" | "centralized" | "independent"
  authorization_method?: string
  auth_header_name?: string
  authorization_status?: string
  connection_status?: string
  credentials?: ConnectorAccount[]
}

export type ConnectorTool = { id: string; name: string; description?: string; credits_per_call: number }
export type Authorization = { id: string; authorization_url: string; expires_at: string }
export class WorkspaceAuthError extends Error {}
export class ConnectorRefreshRequired extends Error {}
type Policy = "allow" | "approval" | "deny" | "unknown"
export type ConnectorPolicies = { write: Policy; share: Policy }
export type ConnectorShare = Recipient & {
  state: "effective" | "pending" | "waiting_for_content"
  approvalId?: string
}
export type ConnectorShareOutcome = Recipient & {
  state: ConnectorShare["state"] | "denied" | "unconfirmed"
  approvalId?: string
}
type ResourceKind = "connector" | "expert" | "rule"
export type ConnectorSharing = {
  kind?: ResourceKind
  id: string
  owner: string
  shares: ConnectorShare[]
  history: ShareReview[]
}
export const rootGroupId = "00000000-0000-0000-0000-000000000000"
export const recipientKey = (recipient: Pick<Recipient, "type" | "id">) => recipient.type + "/" + recipient.id
export const shareLimit = 100
export type ConnectorAuth = "none" | "http_header" | "oauth"
export type CreationReceipt = {
  id: string
  pending: boolean
  credential?: "saved" | "skipped" | "unconfirmed"
  credentialId?: string
  unverified?: boolean
}

export type ConnectorEdit = {
  id: string
  owner: string
  etag?: string
  publishedName?: string
  approvalId?: string
  review?: "pending" | "rejected"
  reason?: string
  name: string
  description: string
  auth: ConnectorAuth
  url: string
  skipTlsVerify: boolean
  urlRedacted: boolean
  oauthRedacted: boolean
  secretConfigured: boolean
  oauth: {
    authorization_url: string
    token_url: string
    client_id: string
    scopes: string
    mode?: string
    registration_url?: string
    token_endpoint_auth_method?: string
  }
}

export class ConnectorFieldError extends Error {
  field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}

// 名称和描述会展示给其他人。表单与提交边界共用判断，不把命中内容带进提示。
export function connectorPublicFieldIssue(field: "name" | "description", text: string) {
  if (
    /\bbearer\s+\S{8,}|\bauthorization\s*[:=]|\b(?:api[-_ ]?key|token|secret|password)\s*[:=]\s*\S{8,}/i.test(text)
  )
    return (field === "name" ? "名称" : "描述") + "中可能含有密钥或认证请求头，请移除后再保存。"
}

function connectorDefinition(data: FormData, auth: ConnectorAuth, before?: ConnectorEdit) {
  const value = (field: string) => String(data.get(field) ?? "").trim()
  function address(field: string) {
    const text = value(field)
    let url: URL
    try {
      url = new URL(text)
    } catch {
      throw new ConnectorFieldError(field, "填写有效的 HTTP 或 HTTPS 地址")
    }
    if (!/^https?:\/\//i.test(text) || text.includes("#") || /[\s\\]/.test(text))
      throw new ConnectorFieldError(field, "填写有效的 HTTP 或 HTTPS 地址")
    if (
      url.username ||
      url.password ||
      [...url.searchParams.keys()].some((key) =>
        /^(?:api[-_]?key|key|token|access_token|secret|client_secret|password)$/i.test(key)
      )
    )
      throw new ConnectorFieldError(field, "请从地址中移除凭证")
    if (field !== "url" && url.protocol !== "https:")
      throw new ConnectorFieldError(field, "OAuth 端点需要 HTTPS 地址")
    return text
  }
  const name = value("name")
  if (!name) throw new ConnectorFieldError("name", "填写连接器名称")
  if (new TextEncoder().encode(name).length > 200) throw new ConnectorFieldError("name", "名称不能超过 200 字节")
  for (const field of ["name", "description"] as const) {
    const issue = connectorPublicFieldIssue(field, value(field))
    if (issue) throw new ConnectorFieldError(field, issue)
  }
  const sameAuth = auth === before?.auth
  const keepUrl = before && value("url") === before.url
  const tls = data.get("skip_tls_verify")
  const skipTlsVerify = tls === "true"
  const definition = {
    name,
    description: value("description"),
    url: keepUrl ? undefined : address("url"),
    ...((tls === "true" || tls === "false") && skipTlsVerify !== (before?.skipTlsVerify ?? false) && {
      skip_tls_verify: skipTlsVerify,
    }),
    ...(!sameAuth && {
      authorization_mode: auth === "none" ? "none" : "independent",
      authorization_method: auth === "none" ? null : auth,
    }),
  }
  if (auth !== "oauth") return definition
  const original = sameAuth ? before?.oauth : undefined
  if (original?.mode === "dynamic") return definition
  const secret = value("client_secret") || undefined
  const fields = ["authorization_url", "token_url", "client_id", "scopes"] as const
  if (original && fields.every((field) => value(field) === original[field]))
    return { ...definition, oauth_client_secret: secret }
  const authorization_url = address("authorization_url")
  const token_url = address("token_url")
  const client_id = value("client_id")
  if (!client_id && !original?.registration_url) throw new ConnectorFieldError("client_id", "填写 Client ID")
  return {
    ...definition,
    oauth_config: { ...original, authorization_url, token_url, client_id, scopes: value("scopes") },
    oauth_client_secret: secret,
  }
}

// 旧服务可能忽略新字段。缺省只可沿用原设置，不能据此确认开关已改变。
function checkConnectorTls(actual: unknown, requested?: boolean, previous = false) {
  if ((actual === undefined ? previous : actual) !== (requested ?? previous))
    throw new ConnectorRefreshRequired("连接器已保存，但未能确认 TLS 设置。请在「我创建的」中重新打开连接器核对。")
}

// 只存请求编号。授权地址仅供本次跳转，不随刷新恢复。
export function authorizationRecord(user: string, serviceId: string) {
  const key = "monkeyai.web.connector-auth:" + user + ":" + serviceId
  return {
    read() {
      try {
        const id = sessionStorage.getItem(key)
        return id ? segment(id) : undefined
      } catch {
        return undefined
      }
    },
    write(id?: string) {
      try {
        if (id) sessionStorage.setItem(key, segment(id))
        else sessionStorage.removeItem(key)
      } catch {
        /* 存储不可用时，仍能在当前面板继续查询。 */
      }
    },
  }
}

// 同一服务允许多份同名凭证，确认操作时沿用列表中相同的区分标记。
export function accountLabels(accounts: ConnectorAccount[], display: (name: string) => string) {
  const labels = new Map<string, string>()
  const counts = new Map<string, number>()
  for (const account of accounts) {
    const name = display(account.name)
    labels.set(account.id, name)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  for (const [id, name] of labels) {
    if (counts.get(name)! > 1) labels.set(id, name + " · " + id.slice(-6))
  }
  return labels
}

// 仅单账号可省去选择；刷新后从新目录取对应版本，不按备注或位置猜测。
export function selectedAccount(accounts: ConnectorAccount[], selectedId?: string) {
  if (selectedId) return accounts.find((account) => account.id === selectedId)
  return accounts.length === 1 ? accounts[0] : undefined
}

export const connectorSources = { 团队提供: "团队", 我创建的: "我创建的", 分享给我: "他人分享" } as const
export type ConnectorSource = keyof typeof connectorSources
export type ConnectorRow = { service: Connector } & ReturnType<typeof presentation>

function availableCredential(account: ConnectorAccount) {
  return (
    account.authorization_status === "authorized" &&
    (!!account.mcp_gateway?.url || account.gatewayAvailable === true)
  )
}

export function presentation(service: Connector, user: string, requestId?: string) {
  const title = service.name_i18n?.["zh-CN"]?.trim() || service.name
  const description = service.description_i18n?.["zh-CN"]?.trim() || service.description || ""
  const source: ConnectorSource =
    service.ownership_type === "system" ? "团队提供" : service.user?.id === user ? "我创建的" : "分享给我"
  const accounts = service.credentials ?? []
  const personal = service.authorization_mode === "independent"
  const authorizedAccounts = accounts.filter((a) => a.authorization_status === "authorized")
  const authorized = personal && authorizedAccounts.length > 0
  const draft =
    service.has_effective_content === false ||
    !["centralized", "independent", "none"].includes(service.authorization_mode ?? "")
  const teamAuth =
    service.authorization_mode === "centralized" &&
    service.authorization_status !== "authorized" &&
    service.authorization_status !== "not_required"
  const needsAuth = accounts.length - authorizedAccounts.length
  const failedChecks = authorizedAccounts.filter((a) => a.connection_status === "error").length
  const failed = service.connection_status === "error" || failedChecks > 0
  const pending = !!requestId && !draft && personal && service.authorization_method === "oauth"
  const rejected = service.review_status === "rejected"
  const review = rejected ? "审核未通过" : service.review_status === "pending" ? "等待审核" : ""
  const updateLabel = !draft && review ? (rejected ? "更新未通过" : "更新审核中") : ""
  const connectionAttention = pending || (!draft && (teamAuth || needsAuth > 0 || failed))
  const attention = rejected || connectionAttention
  const canAddAccount =
    personal && !draft && !pending && ["oauth", "http_header"].includes(service.authorization_method ?? "")
  const availableCount = personal && !draft ? accounts.filter(availableCredential).length : 0
  const mine = service.ownership_type === "user" && service.user?.id === user
  const authorReview =
    mine && user && review && typeof service.has_effective_content === "boolean"
      ? {
          label: (service.has_effective_content ? "修改" : "发布") + (rejected ? "被驳回" : "待审核"),
          rejected,
          reason: rejected && typeof service.reason === "string" ? service.reason.trim() : "",
          approvalId: reviewTicketId(service.approval_id),
        }
      : undefined
  const users = mine ? (service.shared_users?.length ?? service.sharedUserCount ?? 0) : 0
  const groups = mine ? (service.shared_groups?.length ?? service.sharedGroupCount ?? 0) : 0
  const shared = [users && users + " 人", groups && groups + " 个分组"].filter(Boolean).join("、")
  let label = service.authorization_mode === "centralized" ? "统一授权" : "无需授权"
  if (personal) label = authorized ? "已授权" : "未连接"
  if (failed) label = "检查失败"
  if (needsAuth) label = "需重新授权"
  if (personal && accounts.length > 1 && (needsAuth || failedChecks)) {
    label = [needsAuth && needsAuth + " 个需授权", failedChecks && failedChecks + " 个检查失败"]
      .filter(Boolean)
      .join(" · ")
  }
  if (teamAuth) label = "需管理员处理"
  if (pending) label = "授权结果待确认"
  if (draft) label = review || "暂未生效"
  return {
    title,
    description,
    source,
    sharingSummary: shared ? "已共享给 " + shared : "",
    authorized,
    attention,
    connectionAttention,
    updateLabel,
    authorReview,
    label,
    draft,
    teamAuth,
    personal,
    pending,
    canAddAccount,
    availableCount,
  }
}

const reservedHeaders = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "proxy-authenticate",
  "content-type",
  "accept",
])

export const credentialHeaderLimit = 30

export function credentialFieldIssue(entries: [string, string][]) {
  if (!entries.length) return { index: -1, field: "add", message: "请至少添加一个请求头" }
  if (entries.length > credentialHeaderLimit)
    return {
      index: credentialHeaderLimit,
      field: "key",
      message: "每份凭证最多支持 " + credentialHeaderLimit + " 个请求头",
    }
  const names = new Set<string>()
  const encoder = new TextEncoder()
  for (const [index, [key, value]] of entries.entries()) {
    const name = key.trim().toLowerCase()
    if (!name) return { index, field: "key", message: "填写字段名" }
    if (name.length > 256) return { index, field: "key", message: "请求头名称不能超过 256 个字符" }
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) return { index, field: "key", message: "字段名格式不正确" }
    if (reservedHeaders.has(name) || name.startsWith("mcp-"))
      return { index, field: "key", message: "这是服务保留字段" }
    if (names.has(name)) return { index, field: "key", message: "字段名重复" }
    if (!value.trim()) return { index, field: "value", message: "填写字段值" }
    if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(value))
      return { index, field: "value", message: "请移除凭证值中的换行或控制字符" }
    if (encoder.encode(value).length > 16384) return { index, field: "value", message: "凭证值不能超过 16384 字节" }
    names.add(name)
  }
}

export function filterConnectorTools(tools: ConnectorTool[], query: string) {
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase()
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean)
  if (!terms.length) return tools
  return tools.filter((tool) => {
    const text = normalize(tool.name + " " + (tool.description ?? ""))
    return terms.every((term) => text.includes(term))
  })
}

export const untaggedConnector = "__untagged__"
const connectorNames = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" })
const normalizeSearch = (text: string) => text.normalize("NFKC").trim().toLocaleLowerCase()

export function groupConnectors(
  rows: ConnectorRow[],
  query: string,
  tags: readonly string[],
  filter: "全部" | "已授权" | "需处理",
  onlyDefaults?: ReadonlySet<string>,
  options: { initialDefaults?: ReadonlySet<string>; hideIdentity?: boolean } = {}
) {
  const groups: Record<ConnectorSource, ConnectorRow[]> = { 团队提供: [], 我创建的: [], 分享给我: [] }
  const counts: Record<ConnectorSource, number> = { 团队提供: 0, 我创建的: 0, 分享给我: 0 }
  const tagCounts = new Map<string, number>([[untaggedConnector, 0]])
  const needle = normalizeSearch(query)
  const ranks = new Map<ConnectorRow, number>()
  for (const row of rows) {
    // 与客户端一致：浏览时显示各来源总量，输入关键词后才显示筛选后的命中数。
    if (!needle) counts[row.source]++
    const team = row.source === "团队提供"
    const labels = row.service.tags ?? []
    if (team) for (const { id } of labels) if (!tagCounts.has(id)) tagCounts.set(id, 0)
    if (onlyDefaults && !onlyDefaults.has(row.service.id)) continue
    if (filter === "已授权" && !row.authorized) continue
    if (filter === "需处理" && !row.attention) continue
    if (needle && !matchesConnector(row.service, needle, options.hideIdentity)) continue
    if (team) {
      // 勾选前统计，避免第一个标签把其他可选项过滤掉。
      const ids = labels.length ? labels.map((item) => item.id) : [untaggedConnector]
      for (const id of ids) tagCounts.set(id, (tagCounts.get(id) ?? 0) + 1)
      if (tags.length && !ids.some((id) => tags.includes(id))) continue
    }
    const name = normalizeSearch(row.title)
    const rank = !needle || name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3
    ranks.set(row, rank * 2 + (options.initialDefaults?.has(row.service.id) ? 0 : 1))
    groups[row.source].push(row)
    if (needle) counts[row.source]++
  }
  for (const group of Object.values(groups)) {
    group.sort(
      (a, b) =>
        ranks.get(a)! - ranks.get(b)! ||
        connectorNames.compare(a.title, b.title) ||
        a.service.id.localeCompare(b.service.id)
    )
  }
  return { groups, counts, tagCounts }
}

type PreferenceDevice = Pick<DeviceChannel, "request" | "skillConfig" | "canWrite" | "connectionSignal" | "deferConfigNotifications">
export type ConnectorDefaults = { enabled: Set<string>; bindings: Map<string, string> }

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

// 设备的完整配置还包含其他资源；页面只保留服务编号和默认绑定，不缓存网关地址。
export async function readConnectorDefaults(
  device: PreferenceDevice,
  signal: AbortSignal,
  receipt?: unknown
): Promise<ConnectorDefaults> {
  signal.throwIfAborted()
  device.connectionSignal?.throwIfAborted()
  const ref = record(receipt) && record(receipt._meta) && receipt._meta.configRead
  const config = record(receipt) && record(receipt.resourcePreferences) ? receipt : await device.skillConfig?.(false, signal)
  signal.throwIfAborted()
  device.connectionSignal?.throwIfAborted()
  if (record(ref) && (!Number.isSafeInteger(ref.viewRevision) || !record(config) || !Number.isSafeInteger(config.viewRevision) ||
    Number(config.viewRevision) < Number(ref.viewRevision))) throw new Error("设备尚未返回最新的连接器偏好。")
  return connectorDefaults(config)
}

export function connectorDefaults(config: unknown): ConnectorDefaults {
  const prefs = record(config) && config.resourcePreferences
  if (!record(prefs) || !record(prefs.enabled) || !record(prefs.connector_bindings))
    throw new Error("未能读取设备的连接器偏好。")
  const enabled = new Set<string>()
  const bindings = new Map<string, string>()
  const prefix = "mcp/server/"
  for (const [key, value] of Object.entries(prefs.enabled)) {
    if (!key.startsWith(prefix)) continue
    if (typeof value !== "boolean") throw new Error("设备返回的默认设置无效。")
    if (value) enabled.add(key.slice(prefix.length))
  }
  for (const [id, account] of Object.entries(prefs.connector_bindings)) {
    if (typeof account !== "string" || !account) throw new Error("设备返回的默认账号无效。")
    bindings.set(id, account)
  }
  return { enabled, bindings }
}

export function defaultConnectorAccount(service: Connector, bound?: string) {
  const accounts = service.credentials ?? []
  const chosen = selectedAccount(accounts, bound)
  return chosen && availableCredential(chosen) ? chosen.id : undefined
}

export function connectorTestSummary(service: Connector, toolCount?: number) {
  if (service.authorization_mode === "centralized") {
    // 统一认证测试返回上游工具数量，并非当前成员可见的工具数。
    return toolCount === 0 ? "连接成功，但没有可用工具。请联系管理员检查工具配置。" : "连接成功"
  }
  return toolCount === undefined ? "连接成功" : "连接成功，发现 " + toolCount + " 个工具"
}

export async function changeConnectorDefault(
  device: PreferenceDevice,
  row: ConnectorRow,
  enabled: boolean,
  signal: AbortSignal,
  accountId?: string,
  confirm?: (reply: unknown) => Promise<ConnectorDefaults | undefined>,
  compact?: { write: DefaultWriter; bound: (revision: number) => void }
) {
  const { service, personal, teamAuth, draft } = row
  const id = segment(service.id)
  function checkDevice() {
    signal.throwIfAborted()
    device.connectionSignal?.throwIfAborted()
    if (!device.canWrite || !device.skillConfig) throw new Error("当前设备不允许修改默认设置。")
  }
  checkDevice()
  if (enabled && (draft || teamAuth || row.pending)) throw new Error("连接器暂不可用。")
  // 绑定和开关各自都会通知目录。等两步结束后再通知，目录和面板可共用最终的读取。
  const resume = compact ? undefined : device.deferConfigNotifications?.()
  let receipt: unknown
  try {
    if (enabled && personal) {
      if (!accountId || defaultConnectorAccount(service, accountId) !== accountId)
        throw new Error("请选择已授权的账号。")
      const binding = { connectorId: id, credentialId: segment(accountId) }
      const bound = await device.request("_monkeyai/preferences/connector-credential/set", binding, signal)
      checkDevice()
      if (!record(bound) || bound.connectorId !== id || bound.credentialId !== accountId)
        throw new Error("设备未确认默认账号。")
      if (compact) {
        if (typeof bound.viewRevision !== "number" || !Number.isSafeInteger(bound.viewRevision) || bound.viewRevision <= 0)
          throw new Error("设备未确认默认账号版本。")
        compact.bound(bound.viewRevision)
      }
    }
    const change = { kind: "resource" as const, id: "mcp/server/" + id, enabled }
    receipt = compact ? await compact.write(change, signal)
      : await device.request("_monkeyai/resources/preferences/change", { change }, signal)
  } finally {
    resume?.()
  }
  checkDevice()
  const next = confirm ? await confirm(receipt) : await readConnectorDefaults(device, signal, receipt)
  checkDevice()
  if (!next || next.enabled.has(id) !== enabled || (enabled && personal && next.bindings.get(id) !== accountId))
    throw new Error("设备未确认默认设置。")
  return next
}

export function matchesConnector(service: Connector, query: string, hideIdentity = false) {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const fields = [
    service.name,
    service.description,
    ...Object.values(service.name_i18n ?? {}),
    ...Object.values(service.description_i18n ?? {}),
    ...(service.tags ?? []).map((t) => t.name),
    ...(hideIdentity ? [] : [service.user?.name, ...(service.credentials ?? []).map((a) => a.name)]),
  ]
    .filter((value): value is string => typeof value === "string")
    .map(normalizeSearch)
  return words.every((word) => fields.some((field) => field.includes(word)))
}

function segment(id: string) {
  if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw new Error("连接器标识无效，请刷新目录。")
  return id
}

function secureAuthorizationURL(value: unknown) {
  if (typeof value !== "string") return false
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !url.username && !url.password
  } catch {
    return false
  }
}

function path(service: Connector, account?: ConnectorAccount) {
  return "/connectors/" + segment(service.id) + (account ? "/credentials/" + segment(account.id) : "")
}

function toolList(items: unknown): ConnectorTool[] {
  if (!Array.isArray(items)) throw new Error("无法读取工具列表。")
  return items.map((item) => {
    if (
      !record(item) ||
      typeof item.id !== "string" ||
      !item.id ||
      typeof item.name !== "string" ||
      !item.name ||
      (item.description != null && typeof item.description !== "string") ||
      typeof item.credits_per_call !== "number" ||
      !Number.isFinite(item.credits_per_call) ||
      item.credits_per_call < 0 ||
      item.enabled === false
    )
      throw new Error("工具信息不完整。")
    return {
      id: item.id,
      name: item.name,
      description: item.description ?? undefined,
      credits_per_call: item.credits_per_call,
    }
  })
}

const resolveRoute = "/resources/resolve"
const shareRoute = "/resources/shares"
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
function reviewTicketId(value: unknown) {
  return typeof value === "string" && uuid.test(value) ? value.toLowerCase() : undefined
}

export function mergeShareOutcomes(previous: ConnectorShareOutcome[], batch: ConnectorShareOutcome[]) {
  const submitted = new Set(batch.map(recipientKey))
  return [
    ...batch.filter((item) => item.state !== "effective"),
    ...previous.filter((item) => !submitted.has(recipientKey(item))),
  ]
}

export function unlistedShareOutcomes(outcomes: ConnectorShareOutcome[], snapshot: ConnectorSharing) {
  const listed = new Set(snapshot.shares.map(recipientKey))
  // 名单决定实际权限。只有同一审核单、同一接收方的记录才能替代这次回执。
  const reviewed = new Set(
    snapshot.history.flatMap((review) => review.targets.map((target) => review.id + "/" + recipientKey(target)))
  )
  return outcomes.filter((item) => {
    const key = recipientKey(item)
    return !listed.has(key) && !(item.approvalId && reviewed.has(item.approvalId + "/" + key))
  })
}

function recipient(type: unknown, id: unknown, data: unknown): Recipient {
  if ((type !== "user" && type !== "group") || typeof id !== "string" || !uuid.test(id))
    throw new Error("无法识别共享对象。")
  const info = record(data) ? data : {}
  if (info.id != null && info.id !== id) throw new Error("共享对象与名称不匹配。")
  return {
    type,
    id: id.toLowerCase(),
    name: typeof info.name === "string" && info.name.trim() ? info.name : id,
    email: type === "user" && typeof info.email === "string" ? info.email : undefined,
    parentId:
      type === "group" && typeof info.parent_id === "string" && uuid.test(info.parent_id)
        ? info.parent_id.toLowerCase()
        : undefined,
  }
}

function shareSnapshot(kind: ResourceKind, id: string, owner: string, data: unknown): ConnectorSharing {
  if (!record(data) || !Array.isArray(data.grants) || !Array.isArray(data.pending_shares))
    throw new Error("无法核对共享名单。")
  const shares = new Map<string, ConnectorShare>()
  for (const grant of data.grants) {
    if (!record(grant) || !!grant.user_id === !!grant.group_id) throw new Error("无法识别当前共享对象。")
    const entry = grant.user_id
      ? recipient("user", grant.user_id, grant.user)
      : recipient("group", grant.group_id, grant.group)
    shares.set(recipientKey(entry), { ...entry, state: "effective" })
  }
  for (const item of data.pending_shares) {
    if (!record(item) || (item.status !== "pending" && item.status !== "waiting_for_content"))
      throw new Error("无法核对待生效的共享。")
    const entry = recipient(item.subject_type, item.subject_id, item)
    const key = recipientKey(entry)
    if (!shares.has(key))
      shares.set(key, {
        ...entry,
        state: item.status,
        approvalId: reviewTicketId(item.approval_id),
      })
  }
  const history: ShareReview[] = []
  // 同一审核单可包含多个资源；只显示当前资源的对象，不从历史推断当前授权。
  for (const review of Array.isArray(data.requests) ? data.requests : []) {
    const approvalId = reviewTicketId(review?.id)
    if (review?.action !== "share" || !approvalId || !["pending", "approved", "rejected"].includes(review.status))
      continue
    const targets: ShareReview["targets"] = []
    for (const t of Array.isArray(review.summary?.items) ? review.summary.items : []) {
      if (
        t?.type === kind &&
        t.id === id &&
        typeof t.subject_id === "string" &&
        uuid.test(t.subject_id) &&
        ["user", "group"].includes(t.subject_type)
      )
        targets.push({ type: t.subject_type, id: t.subject_id.toLowerCase(), withdrawn: t.withdrawn === true })
    }
    if (targets.length)
      history.push({
        id: approvalId,
        status: review.status,
        reason: typeof review.reason === "string" ? review.reason : "",
        targets,
      })
  }
  return { kind, id, owner, shares: [...shares.values()], history }
}

// 资源接口用发布版本生成 If-Match。代理压缩可能弱化 ETag，只有正文版本完全一致时才还原。
export function publishedResourceETag(header: string | undefined, revision: unknown) {
  if (!header) return
  if (revision == null) return /^"[1-9][0-9]*"$/.test(header) ? header : undefined
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision <= 0) return
  const published = '"' + revision + '"'
  return header === published || header === "W/" + published ? published : undefined
}

// 仅限现有账号资源 API；Agent 的请求、订阅和续办由 Core 管理。
export function workspaceResourceClient(getToken: () => string | undefined, kind: ResourceKind) {
  async function request(
    route: string,
    signal: AbortSignal,
    method = "GET",
    body?: unknown,
    version?: ConnectorAccount | string,
    imageId?: string
  ) {
    signal.throwIfAborted()
    const token = getToken()
    if (!token) throw new WorkspaceAuthError("工作台尚未授权。")
    const headers = new Headers({ Authorization: "Bearer " + token })
    if (body !== undefined && !(body instanceof FormData)) headers.set("Content-Type", "application/json")
    if (route === shareRoute) headers.set("Prefer", "return=representation")
    if (typeof version === "string") {
      if (!/^"[1-9][0-9]*"$/.test(version)) throw new ConnectorRefreshRequired("资源版本无效。")
      headers.set("If-Match", version)
    } else if (version) {
      if (!Number.isSafeInteger(version.revision)) throw new ConnectorRefreshRequired("账号版本无效。")
      headers.set("If-Match", '"' + version.revision + '"')
    }
    const writing = method !== "GET" && route !== resolveRoute && !route.endsWith("/test")
    const changesCatalog = writing || route.endsWith("/test") || route.endsWith("/tools")
    const invalidate = () => {
      const target = route === "/rules" ? "rule" : kind
      invalidateResourcePages(token, target)
      if (target !== "expert") invalidateResourcePages(token, "expert")
    }
    const uncertain = new ConnectorRefreshRequired("操作结果未确认，请勿重复提交。")
    let response: Response
    try {
      response = await fetch("/api/v1" + route, {
        signal,
        method,
        body: body instanceof FormData ? body : JSON.stringify(body),
        headers,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
      })
    } catch {
      signal.throwIfAborted()
      throw writing ? uncertain : new Error("无法连接服务器，请检查网络后重试。")
    } finally {
      // 写入回执丢失也不能复用操作前的目录；不重试写请求。
      if (changesCatalog) invalidate()
    }
    signal.throwIfAborted()
    if (response.status === 403 && imageId) invalidateResourceImage(token, kind, imageId)
    else if (response.status === 401 || response.status === 403) invalidateResourcePages(token)
    if (response.status === 401 || getToken() !== token) throw new WorkspaceAuthError("工作台授权已变化。")
    if ([404, 409, 412, 428].includes(response.status)) invalidate()
    if (response.ok) return response
    if (response.status === 409) {
      const conflict = (await response.json().catch(() => null))?.error?.code
      if (
        (route === "/connectors" || route === "/experts" || route === "/rules" || method === "PUT") &&
        conflict === "name_conflict"
      )
        throw new ConnectorFieldError("name", "名称已存在，请换一个名称")
      if (kind === "rule" && method === "DELETE" && conflict === "reference_conflict")
        throw new Error("规则仍被专家引用，请先解除引用再删除。")
      if (method === "DELETE" && conflict === "reference_conflict")
        throw new Error(
          kind === "expert" ? "专家仍被引用，请先解除引用再删除。" : "连接器仍被引用，请先解除引用再删除。"
        )
    }
    if ([409, 412, 428].includes(response.status))
      throw new ConnectorRefreshRequired(kind === "rule" ? "规则已更新，请重新打开核对。" : "账号或服务已更新。")
    if (response.status === 404) throw new ConnectorRefreshRequired("此资源已不可用。")
    if (writing && response.status >= 500) throw uncertain
    const code = (await response.json().catch(() => null))?.error?.code
    if (code === "member_resource_denied" && route === shareRoute)
      throw new ConnectorRefreshRequired("团队已限制新增共享。")
    if (kind === "rule" && code === "rule_content_required")
      throw new ConnectorFieldError("content", "请填写规则内容")
    if (kind === "expert" || kind === "rule") {
      if (code === "member_resource_denied") throw new ConnectorRefreshRequired("团队已限制写入，请刷新后核对。")
      if (code === "expert_dependency_unavailable") throw new Error("有资源已不可用，请移除或重新选择。")
      if (code === "expert_avatar_invalid" || code === "expert_avatar_too_large")
        throw new Error("头像不符合要求，请重新选择图片。")
    }
    if (code === "sharing_recipient_invalid") throw new ConnectorRefreshRequired("共享对象已不可用，请重新选择。")
    if (code === "group_list_unsupported") throw new Error("请使用关键词搜索分组。")
    if (code === "mcp_url_invalid") throw new ConnectorFieldError("url", "连接地址无效")
    if (code === "mcp_auth_config_invalid") throw new Error("认证配置无效，请核对认证方式和应用信息。")
    if (code === "authorization_required" || code === "oauth_credentials_expired")
      throw new ConnectorRefreshRequired("服务授权已失效。")
    if (response.status === 403) throw new Error("当前账号无权执行此操作。")
    if (code === "mcp_upstream_unauthorized")
      throw new Error("服务未接受授权。个人账号请重新授权，统一授权请联系管理员。")
    if (code === "mcp_upstream_forbidden") throw new Error("当前账号没有访问该服务的权限。")
    if (code === "credential_headers_invalid") throw new Error("认证字段无效，请核对名称和值。")
    if (response.status === 429 || code === "mcp_upstream_rate_limited")
      throw new Error("请求过于频繁，请稍后重试。")
    throw new Error(response.status >= 500 ? "服务暂不可用，请稍后再试。" : "请求未完成，请检查输入或账号权限。")
  }

  const sharing = {
    async policies(signal: AbortSignal): Promise<ConnectorPolicies> {
      const response = await request("/settings/member_resource_policy", signal)
      const rule = (await response.json())?.value?.[kind]
      const mode = (v: unknown): Policy => (v === "allow" || v === "approval" || v === "deny" ? v : "unknown")
      return { write: mode(rule?.write), share: mode(rule?.share) }
    },
    async shares(service: Pick<Connector, "id" | "ownership_type" | "user">, owner: string, signal: AbortSignal) {
      if (!owner || service.ownership_type !== "user" || service.user?.id !== owner || !uuid.test(service.id))
        throw new ConnectorRefreshRequired("请核对资源归属。")
      const id = service.id.toLowerCase()
      const response = await request(
        shareRoute + "?" + new URLSearchParams({ resource_type: kind, resource_id: id }),
        signal
      )
      return shareSnapshot(kind, id, owner, await response.json().catch(() => null))
    },
    async recipients(type: Recipient["type"], query: string, owner: string, signal: AbortSignal) {
      const q = query.trim()
      if (!q && type === "user") return []
      if (new TextEncoder().encode(q).length > 200) throw new Error("请缩短搜索关键词。")
      const key = type === "user" ? "users" : "groups"
      const response = await request("/" + key + (q ? "?" + new URLSearchParams({ q, limit: "20" }) : ""), signal)
      const items: unknown = (await response.json().catch(() => null))?.[key]
      if (!Array.isArray(items)) throw new Error("无法读取共享对象。")
      const rows = new Map<string, Recipient>()
      for (const item of items) {
        const entry = recipient(type, item?.id, item)
        if (type !== "user" || entry.id !== owner.toLowerCase()) rows.set(entry.id, entry)
      }
      const list = [...rows.values()]
      if (!q)
        list.sort(
          (a, b) =>
            Number(b.id === rootGroupId) - Number(a.id === rootGroupId) || connectorNames.compare(a.name, b.name)
        )
      return list
    },
    async changeShares(
      snapshot: ConnectorSharing,
      owner: string,
      targets: Recipient[],
      revoke: boolean,
      policy: Policy | undefined,
      signal: AbortSignal
    ) {
      const existing = new Set(snapshot.shares.map(recipientKey))
      if (
        !owner ||
        snapshot.owner !== owner ||
        (snapshot.kind ?? "connector") !== kind ||
        !uuid.test(snapshot.id) ||
        (!revoke && policy !== "allow" && policy !== "approval")
      )
        throw new ConnectorRefreshRequired("请重新核对共享权限。")
      if (
        !targets.length ||
        targets.length > shareLimit ||
        (revoke && targets.length !== 1) ||
        targets.some(
          (t) =>
            (t.type !== "user" && t.type !== "group") ||
            !uuid.test(t.id) ||
            t.id !== t.id.toLowerCase() ||
            (t.type === "user" && t.id === owner.toLowerCase()) ||
            existing.has(recipientKey(t)) !== revoke
        ) ||
        new Set(targets.map(recipientKey)).size !== targets.length
      )
        throw new Error("请核对共享对象。")
      const users = targets.filter((t) => t.type === "user").map((t) => t.id)
      const groups = targets.filter((t) => t.type === "group").map((t) => t.id)
      const response = await request(shareRoute, signal, revoke ? "DELETE" : "POST", {
        resources: [{ type: kind, id: snapshot.id }],
        ...(users.length && { user_ids: users }),
        ...(groups.length && { group_ids: groups }),
      })
      if (revoke && response.status === 204) return []
      if (revoke || ![200, 202].includes(response.status))
        throw new ConnectorRefreshRequired("共享结果未确认，请刷新名单核对。")
      const data = await response.json().catch(() => null)
      signal.throwIfAborted()
      const results: unknown[] = Array.isArray(data?.results) ? data.results : []
      return targets.map((target) => {
        const rows = results.filter(
          (row) =>
            record(row) &&
            row.resource_type === kind &&
            row.resource_id === snapshot.id &&
            row.subject_type === target.type &&
            row.subject_id === target.id
        )
        const row = rows.length === 1 && record(rows[0]) ? rows[0] : undefined
        const outcome = row?.status
        const state: ConnectorShareOutcome["state"] =
          outcome === "effective" ||
          outcome === "pending" ||
          outcome === "waiting_for_content" ||
          outcome === "denied"
            ? outcome
            : "unconfirmed"
        // 批次顶层单号只属于主回执，不能套用到其他用户或分组。
        const approvalId =
          state === "pending" || state === "waiting_for_content" ? reviewTicketId(row?.approval_id) : undefined
        return { ...target, state, approvalId }
      })
    },
  }
  function image(id: string, route: string, version: string | undefined, caller: AbortSignal) {
    return resourceImage(getToken, kind, id, version, caller, async signal => {
      const blob = await (await request(route, signal, "GET", undefined, undefined, id)).blob()
      const supported = kind === "expert"
        ? ["image/png", "image/jpeg", "image/webp"].includes(blob.type)
        : blob.type.startsWith("image/")
      if (!blob.size || !supported) throw new Error("资源图片不可用。")
      return blob
    })
  }
  return { request, sharing, image }
}

export function connectorClient(getToken: () => string | undefined) {
  const { request, sharing, image } = workspaceResourceClient(getToken, "connector")
  async function readForEdit(id: string, owner: string, signal: AbortSignal): Promise<ConnectorEdit> {
    const response = await request("/connectors/" + segment(id), signal)
    const data = await response.json().catch(() => null)
    signal.throwIfAborted()
    const invalid = new ConnectorRefreshRequired("无法确认连接器归属或版本，请刷新目录。")
    if (!owner || !record(data) || data.id !== id || data.ownership_type !== "user") throw invalid
    const draft = record(data.draft) ? data.draft : undefined
    const review =
      data.review_status === "pending" || data.review_status === "rejected" ? data.review_status : undefined
    const approvalId = typeof data.approval_id === "string" && data.approval_id ? data.approval_id : undefined
    const unpublished = data.has_effective_content === false
    const header = response.headers.get("ETag") ?? undefined
    const etag = publishedResourceETag(header, data.revision)
    // 首版审核稿没有已发布版本和创建者对象；该路由只返回当前账号本人的稿件。
    if (unpublished) {
      if (!draft || !review || !approvalId || header || data.revision != null) throw invalid
    } else if (!etag) throw invalid
    if ((!unpublished || data.user != null) && (!record(data.user) || data.user.id !== owner)) throw invalid
    if ((review || draft || approvalId) && !(draft && review && approvalId)) throw invalid
    // 以草稿为准，显式空值和脱敏标志都不能回退到已发布配置。
    const item = { ...data, ...draft }
    if (item.skip_tls_verify !== undefined && typeof item.skip_tls_verify !== "boolean") throw invalid
    const auth =
      item.authorization_mode === "none"
        ? "none"
        : item.authorization_mode === "independent"
          ? item.authorization_method
          : undefined
    if ((auth !== "none" && auth !== "oauth" && auth !== "http_header") || typeof item.name !== "string")
      throw invalid
    const urlRedacted = item.url_redacted === true
    const oauthRedacted = item.oauth_config_redacted === true
    const url = urlRedacted ? "" : item.url
    if (typeof url !== "string" || (!url && !urlRedacted)) throw invalid
    const config = !oauthRedacted && auth === "oauth" && record(item.oauth_config) ? item.oauth_config : {}
    const option = (key: string) => (typeof config[key] === "string" ? config[key] : undefined)
    return {
      id,
      owner,
      etag,
      // 删除针对已发布的服务，审核稿中的新名称不能代替用户确认的目标。
      publishedName: !unpublished && typeof data.name === "string" ? data.name : undefined,
      approvalId,
      review,
      reason: typeof data.reason === "string" ? data.reason : undefined,
      name: item.name,
      description: typeof item.description === "string" ? item.description : "",
      auth,
      url,
      skipTlsVerify: item.skip_tls_verify === true,
      urlRedacted,
      oauthRedacted,
      secretConfigured: item.oauth_client_secret_configured === true,
      oauth: {
        authorization_url: option("authorization_url") ?? "",
        token_url: option("token_url") ?? "",
        client_id: option("client_id") ?? "",
        scopes: option("scopes") ?? "",
        mode: option("mode"),
        registration_url: option("registration_url"),
        token_endpoint_auth_method: option("token_endpoint_auth_method"),
      },
    }
  }

  async function save(
    service: Connector,
    signal: AbortSignal,
    name: string,
    account?: ConnectorAccount,
    headers?: Record<string, string>
  ) {
    const response = await request(
      path(service, account) + (account ? "" : "/credentials"),
      signal,
      account ? "PATCH" : "POST",
      { name, http_headers: headers },
      account
    )
    if (account) return account.id
    // 保存已成功，空回执只影响定位，不应导致再次提交。
    const saved = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (saved?.connector_id != null && saved.connector_id !== service.id)
      throw new ConnectorRefreshRequired("凭证回执与连接器不符，请刷新后核对。")
    return typeof saved?.id === "string" && /^[\w-]+$/.test(saved.id) ? saved.id : undefined
  }

  return {
    save,
    readForEdit,
    async remove(before: ConnectorEdit, owner: string, signal: AbortSignal) {
      if (!owner || before.owner !== owner || !before.etag || !before.publishedName?.trim())
        throw new ConnectorRefreshRequired("请重新核对要删除的连接器。")
      const response = await request("/connectors/" + segment(before.id), signal, "DELETE", undefined, before.etag)
      if (response.status !== 204) throw new ConnectorRefreshRequired("删除结果未确认，请刷新目录核对。")
    },
    async update(before: ConnectorEdit, data: FormData, auth: ConnectorAuth, signal: AbortSignal) {
      const body = connectorDefinition(data, auth, before)
      if (!before.etag && !before.approvalId) throw new ConnectorRefreshRequired("请重新读取连接器版本。")
      if (before.approvalId) {
        // 审核稿可能在已发布版本不变的情况下被改动，提交前再次核对本人稿件。
        const latest = await readForEdit(before.id, before.owner, signal)
        if (JSON.stringify(latest) !== JSON.stringify(before))
          throw new ConnectorRefreshRequired("审核稿已更新，请重新打开编辑。")
      }
      const response = await request("/connectors/" + segment(before.id), signal, "PUT", body, before.etag)
      const receipt = await response.json().catch(() => null)
      signal.throwIfAborted()
      if (receipt?.id !== before.id) throw new ConnectorRefreshRequired("保存结果未确认，请刷新后核对。")
      const pending = !!receipt.approval_id || receipt.review_status === "pending"
      if (!pending) checkConnectorTls(receipt.skip_tls_verify, body.skip_tls_verify, before.skipTlsVerify)
      return { pending }
    },
    ...sharing,
    async create(
      data: FormData,
      auth: ConnectorAuth,
      signal: AbortSignal,
      context?: { user: string; headers?: Record<string, string> }
    ): Promise<CreationReceipt> {
      const definition = connectorDefinition(data, auth)
      const token = getToken()
      const response = await request("/connectors", signal, "POST", definition)
      const receipt = await response.json().catch(() => null)
      signal.throwIfAborted()
      if (!receipt?.id || typeof receipt.id !== "string" || !/^[\w-]+$/.test(receipt.id))
        throw new ConnectorRefreshRequired("未能确认创建结果，请先检查「我创建的」。")
      const created = {
        id: receipt.id as string,
        pending: !!receipt.approval_id || receipt.review_status === "pending",
      }
      if (created.pending) return created
      checkConnectorTls(receipt.skip_tls_verify, definition.skip_tls_verify)
      if (!context) return created
      // 交付首份凭证或从聊天继续接入前，先核对服务归属、原地址与认证方式。
      if (
        !context.user ||
        receipt.ownership_type !== "user" ||
        receipt.user?.id !== context.user ||
        receipt.url !== definition.url ||
        receipt.authorization_mode !== definition.authorization_mode ||
        (auth !== "none" && receipt.authorization_method !== auth) ||
        receipt.has_effective_content === false ||
        (receipt.review_status && receipt.review_status !== "approved") ||
        getToken() !== token
      )
        return context.headers ? { ...created, credential: "skipped" } : { ...created, unverified: true }
      if (!context.headers || auth !== "http_header") return created
      try {
        const credentialId = await save(receipt, signal, "默认凭证", undefined, context.headers)
        return { ...created, credential: "saved", ...(credentialId && { credentialId }) }
      } catch (reason) {
        // 定义已落库，不能把第二次写入失败当成创建失败交给用户重试。
        if (reason instanceof WorkspaceAuthError)
          throw new WorkspaceAuthError("连接器已创建，请重新授权后核对凭证。")
        return { ...created, credential: "unconfirmed" }
      }
    },
    async tags(signal: AbortSignal): Promise<{ id: string; name: string }[]> {
      const response = await request("/connectors/tags", signal)
      const data = await response.json()
      if (
        !Array.isArray(data?.tags) ||
        data.tags.some(
          (tag: unknown) => !record(tag) || typeof tag.id !== "string" || !tag.id || typeof tag.name !== "string"
        )
      )
        throw new Error("标签目录格式无效。")
      return data.tags
    },
    async catalog(signal: AbortSignal, options?: FirstPage<Connector>) {
      // 账号状态没有服务端筛选参数，收齐分页后再统计，排除由知识库面板管理的内置项。
      const rows = new Map<string, Connector>(options?.seed?.map((item) => [item.id, item]))
      for (let page = options?.seed ? 2 : 1; ; page++) {
        const response = await request("/connectors?page_size=100&page=" + page, signal)
        const data = await response.json()
        if (!Array.isArray(data?.connectors) || !Number.isSafeInteger(data.total_count) || data.total_count < 0)
          throw new Error("无法读取连接器目录。")
        if (!data.connectors.length && page * 100 < data.total_count)
          throw new Error("目录已变化，未能加载全部连接器。")
        for (const item of data.connectors) {
          if (
            !item?.id ||
            typeof item.name !== "string" ||
            (item.credentials != null && !Array.isArray(item.credentials))
          )
            throw new Error("连接器信息不完整。")
          segment(item.id)
          if (
            item.tags != null &&
            (!Array.isArray(item.tags) || item.tags.some((tag: { name: string }) => typeof tag?.name !== "string"))
          )
            throw new Error("连接器标签无效。")
          for (const account of item.credentials ?? []) {
            if (!account?.id || typeof account.name !== "string") throw new Error("账号信息不完整。")
            segment(account.id)
          }
          if (item.id !== "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73") rows.set(item.id, item)
        }
        if (options) {
          if (options.total !== undefined && data.total_count !== options.total)
            throw new ConnectorRefreshRequired("目录已变化，请刷新。")
          options.total = data.total_count
        }
        if (options?.firstOnly || page * 100 >= data.total_count) return [...rows.values()]
      }
    },
    async icon(service: Connector, signal: AbortSignal) {
      const route = path(service) + "/icon"
      const version = service.icon_path?.split("?")[1]
      return image(service.id, route + (version ? "?" + new URLSearchParams(version) : ""), service.icon_path, signal)
    },
    // resolve 只读已同步的工具。GET /tools 会访问上游、刷新凭证和快照，留给用户主动刷新。
    async toolSnapshot(service: Connector, signal: AbortSignal, account?: ConnectorAccount) {
      const id = segment(service.id)
      const personal = service.authorization_mode === "independent"
      const changed = new ConnectorRefreshRequired("连接器或凭证已变化，请刷新目录。")
      if (personal) {
        const selected = account && service.credentials?.find((item) => item.id === account.id)
        if (!selected || selected.authorization_status !== "authorized" || selected.revision !== account?.revision)
          throw changed
      } else if (account) throw changed
      const response = await request(resolveRoute, signal, "POST", {
        connector_ids: [id],
        connector_bindings: account ? { [id]: segment(account.id) } : undefined,
      })
      const data = await response.json()
      signal.throwIfAborted()
      const resolved =
        Array.isArray(data?.connectors) && data.connectors.length === 1 ? data.connectors[0] : undefined
      if (
        data?.available !== true ||
        resolved?.id !== id ||
        resolved.authorization_mode !== service.authorization_mode ||
        (account && (resolved.credential_id !== account.id || resolved.authorization_status !== "authorized")) ||
        (!account && !["authorized", "not_required"].includes(resolved.authorization_status))
      )
        throw changed
      return toolList(resolved.tools)
    },
    async inspect(service: Connector, signal: AbortSignal, account?: ConnectorAccount): Promise<ConnectorTool[]> {
      const response = await request(path(service, account) + "/tools", signal)
      return toolList((await response.json())?.items)
    },
    async check(service: Connector, signal: AbortSignal, account?: ConnectorAccount) {
      const response = await request(path(service, account) + "/test", signal, "POST")
      const data = await response.json()
      if (
        data?.connection_status !== "connected" ||
        (account && data.credential_id != null && data.credential_id !== account.id)
      )
        throw new Error("未能确认连接状态。")
      const count: unknown = data.tool_count
      return {
        toolCount: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : undefined,
      }
    },
    async authorize(
      service: Connector,
      signal: AbortSignal,
      name: string,
      account?: ConnectorAccount
    ): Promise<Authorization> {
      const response = await request(
        path(service, account) + "/oauth/authorizations",
        signal,
        "POST",
        account ? undefined : { name },
        account
      )
      const data = await response.json().catch(() => null)
      if (
        !data?.id ||
        !Number.isFinite(Date.parse(data.expires_at)) ||
        !secureAuthorizationURL(data.authorization_url)
      ) {
        throw new Error("未获得安全的授权地址，请联系管理员。")
      }
      segment(data.id)
      return data
    },
    async status(id: string, signal: AbortSignal): Promise<{ status: string; accountId?: string }> {
      signal.throwIfAborted()
      const check = new AbortController()
      const stop = () => check.abort()
      signal.addEventListener("abort", stop, { once: true })
      const timeout = setTimeout(stop, 15000)
      try {
        const response = await request("/connector-authorizations/" + segment(id), check.signal)
        const data = await response.json()
        check.signal.throwIfAborted()
        if (data?.id !== id || !["pending", "processing", "failed", "expired", "succeeded"].includes(data.status))
          throw new Error("无法确认授权进度。")
        if (data.status === "succeeded") {
          const active = getToken()
          if (active) {
            invalidateResourcePages(active, "connector")
            invalidateResourcePages(active, "expert")
          }
        }
        if (data.status === "succeeded" && typeof data.credential_id === "string" && data.credential_id)
          return { status: data.status, accountId: data.credential_id }
        return { status: data.status }
      } finally {
        clearTimeout(timeout)
        signal.removeEventListener("abort", stop)
      }
    },
    async disconnect(service: Connector, signal: AbortSignal, account: ConnectorAccount) {
      await request(path(service, account), signal, "DELETE", undefined, account)
    },
  }
}
export type ConnectorClient = ReturnType<typeof connectorClient>

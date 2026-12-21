import { rememberBalance } from "./workspace-balance.ts"
import { rememberDeviceDirectory } from "./workspace-devices.ts"
import { clearSkillFirstPages } from "./skill-first-pages.ts"
import { clearResourceFirstPages } from "./resource-first-pages.ts"
import { clearKnowledgePreviews } from "./knowledge-previews.ts"
import { clearDeviceConfigCache } from "./device-config-cache.ts"

export const WEB_CLIENT_ID = "monkeyai-web"
export const CALLBACK_PATH = "/client/oauth/callback"
const PENDING_KEY = "monkeyai.web.device-authorization"
const GRANT_KEY = "monkeyai.web.device-grant"
export const CREDIT_HISTORY_CACHE_KEY = "monkeyai.web.credit-history.v1"
const MAX_AGE = 10 * 60 * 1000

export type DeviceGrant = {
  token: string
  expiresAt: number
  canManageEnvironments?: boolean
  canReadSessions?: true
  canControlSessions?: true
  canManageResources?: true
  canReadFiles?: true
  canUploadFiles?: true
}
export type DeviceTarget = {
  machineId: string
  name: string
  sessionId?: string
  projectId?: string
  scheduleSearch?: string
  scheduleFrom?: string
  scheduleReceipt?: string
}
export function validMachineId(id: string) {
  return typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
}
type AuthorizationIntent = {
  user: string
  workspaceLogin?: true
  target?: DeviceTarget
  cloud?: boolean
}
type Pending = AuthorizationIntent & {
  state: string
  verifier: string
  created: number
}

// 只接受兑换接口签发的刷新凭据，不通过公开的 DeviceGrant 传递。
const issued = new WeakMap<DeviceGrant, string>()
type Renewal = { user: string; access: string; refresh?: string; memoryOnly?: boolean; pending?: Promise<DeviceGrant | null> }
let renewal: Renewal | undefined

export function clearDeviceGrant() {
  renewal = undefined
  clearDeviceConfigCache()
  clearSkillFirstPages()
  clearResourceFirstPages()
  clearKnowledgePreviews()
  rememberBalance(null)
  rememberDeviceDirectory(null)
  try {
    sessionStorage.removeItem(GRANT_KEY)
    sessionStorage.removeItem(CREDIT_HISTORY_CACHE_KEY)
    sessionStorage.removeItem("monkeyai.web.sidebar-index.v1")
  } catch {
    // 禁用浏览器存储时，授权只保留在页面内存中。
  }
}

export function saveDeviceGrant(user: string, grant: DeviceGrant) {
  const {
    token,
    expiresAt,
    canManageEnvironments,
    canReadSessions,
    canControlSessions,
    canManageResources,
    canReadFiles,
    canUploadFiles,
  } = grant
  const refresh = issued.get(grant)
  issued.delete(grant)
  renewal = undefined
  if (!canReadSessions || !canControlSessions || !canManageResources) clearDeviceConfigCache()
  clearSkillFirstPages()
  clearResourceFirstPages()
  clearKnowledgePreviews()
  try {
    sessionStorage.removeItem(CREDIT_HISTORY_CACHE_KEY)
    // 复制标签页会克隆 sessionStorage。跨页只共享随机占位符，不共享凭据。
    let claim: string | undefined
    if (refresh && !navigator.locks) {
      // 缺少跨标签互斥时，复制标签会重复轮换并导致整个授权被撤销。
      renewal = { user, access: token, refresh, memoryOnly: true }
    } else if (refresh) {
      try {
        claim = crypto.randomUUID()
        localStorage.setItem(GRANT_KEY + ".claim." + claim, "1")
      } catch {
        // 跨页协调不可用时仍允许当前页面轮换，但不把一次性凭据复制给其他标签。
        claim = undefined
        renewal = { user, access: token, refresh, memoryOnly: true }
      }
    }
    sessionStorage.setItem(
      GRANT_KEY,
      JSON.stringify({
        user,
        token,
        refresh: renewal?.memoryOnly ? undefined : refresh,
        claim,
        expiresAt,
        canManageEnvironments,
        canReadSessions,
        canControlSessions,
        canManageResources,
        canReadFiles,
        canUploadFiles,
      })
    )
  } catch {
    clearDeviceGrant()
  }
}

export function restoreDeviceGrant(user: string | null): DeviceGrant | null {
  try {
    const raw = sessionStorage.getItem(GRANT_KEY)
    if (raw === null) { renewal = undefined; return null }
    const saved = JSON.parse(raw)
    if (user && saved?.user === user && typeof saved.token === "string" && saved.token && Number.isFinite(saved.expiresAt)) {
      if (renewal?.user !== user || renewal.access !== saved.token) {
        renewal = typeof saved.refresh === "string" && saved.refresh && navigator.locks
          ? { user, access: saved.token, refresh: saved.refresh } : undefined
      }
      if (saved.expiresAt <= Date.now() && (renewal?.refresh || renewal?.pending)) return null
    }
    if (
      user &&
      saved?.user === user &&
      typeof saved.token === "string" &&
      saved.token &&
      Number.isFinite(saved.expiresAt) &&
      saved.expiresAt > Date.now()
    )
      return {
        token: saved.token,
        expiresAt: saved.expiresAt,
        ...(typeof saved.canManageEnvironments === "boolean" ? { canManageEnvironments: saved.canManageEnvironments } : {}),
        ...(saved.canReadSessions === true
          ? { canReadSessions: true as const }
          : {}),
        ...(saved.canReadSessions === true && saved.canControlSessions === true
          ? { canControlSessions: true as const }
          : {}),
        ...(saved.canReadSessions === true && saved.canControlSessions === true && saved.canManageResources === true
          ? { canManageResources: true as const } : {}),
        ...(saved.canReadFiles === true ? { canReadFiles: true as const } : {}),
        ...(saved.canReadSessions === true &&
        saved.canControlSessions === true &&
        saved.canUploadFiles === true
          ? { canUploadFiles: true as const }
          : {}),
      }
  } catch {
    // 缓存无效时走正常的授权流程。
  }
  clearDeviceGrant()
  return null
}

// 只换同一账号的授权，不重放任何设备操作。一次性 refresh token 不能在响应丢失时重发。
export async function usableDeviceGrant(user: string): Promise<DeviceGrant | null> {
  const current = restoreDeviceGrant(user)
  const state = renewal
  if (!state || state.user !== user || (current && current.token !== state.access)) return current
  if (state.pending) return state.pending
  if (!state.refresh || (current && current.expiresAt > Date.now() + 60_000)) return current
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  const stillCurrent = () => {
    if (renewal !== state) return false
    const saved = JSON.parse(sessionStorage.getItem(GRANT_KEY) || "null")
    return saved?.user === user && saved.token === state.access
  }
  state.pending = (async () => {
    if (!stillCurrent()) return null
    // 长时间休眠期间，管理台可能已经退出或换号。先核对当前网页登录会话。
    const session = await fetch("/api/auth/v1/session", { credentials: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal })
    if (!stillCurrent()) return null
    if (!session.ok && session.status !== 401) throw new Error("暂时无法确认登录状态，请重新连接。")
    const account = session.ok ? await session.json() : null
    if (!stillCurrent()) return null
    if (!account?.authenticated || account.user?.id !== user) { clearDeviceGrant(); return null }
    const refresh = state.refresh!
    const consume = () => {
      if (!stillCurrent()) return false
      controller.signal.throwIfAborted()
      const saved = JSON.parse(sessionStorage.getItem(GRANT_KEY)!)
      if (!state.memoryOnly && saved.refresh !== refresh) return false
      if (saved.claim) {
        const key = GRANT_KEY + ".claim." + saved.claim
        if (!localStorage.getItem(key)) { clearDeviceGrant(); return false }
        localStorage.removeItem(key)
      }
      delete saved.refresh
      delete saved.claim
      sessionStorage.setItem(GRANT_KEY, JSON.stringify(saved))
      state.refresh = undefined
      return true
    }
    const claimed = navigator.locks
      ? await navigator.locks.request(GRANT_KEY, { signal: controller.signal }, consume)
      : consume()
    if (!claimed || !stillCurrent()) return null
    const response = await fetch("/oauth/token", {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal,
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: WEB_CLIENT_ID, refresh_token: refresh }),
    })
    if (!stillCurrent()) return null
    if (!response.ok) {
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new Error("暂时无法刷新授权，请稍后重试。")
      }
      clearDeviceGrant(); return null
    }
    const token = await response.json()
    if (!stillCurrent()) return null
    const next = grantFromToken(token)
    if (!next || typeof token.refresh_token !== "string" || !token.refresh_token) { clearDeviceGrant(); return null }
    issued.set(next, token.refresh_token)
    saveDeviceGrant(user, next)
    return restoreDeviceGrant(user)
  })().finally(() => { clearTimeout(timeout); state.pending = undefined })
  return state.pending
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
}

export function beginWorkspaceLogin(user: string) {
  return beginAuthorization({ user, workspaceLogin: true })
}

export function beginDeviceAuthorization(
  user: string,
  target?: DeviceTarget,
  cloud = false,
  signal?: AbortSignal
) {
  return beginAuthorization({ user, target, cloud }, signal)
}

async function beginAuthorization(intent: AuthorizationIntent, signal?: AbortSignal) {
  if (intent.target && !validMachineId(intent.target.machineId))
    throw new Error("设备地址无效。")
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const data = new TextEncoder().encode(verifier)
  const digest = crypto.subtle
    ? new Uint8Array(await crypto.subtle.digest("SHA-256", data))
    : (await import("@noble/hashes/sha2.js")).sha256(data)
  const pending: Pending = {
    ...intent,
    state,
    verifier,
    created: Date.now(),
  }
  signal?.throwIfAborted()
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending))
  const query = new URLSearchParams({
    client_id: WEB_CLIENT_ID,
    response_type: "code",
    redirect_uri: location.origin + CALLBACK_PATH,
    scope:
      "device:connect session:read session:control environment:read environment:manage files:read files:write resources:manage",
    state,
    code_challenge: base64url(digest),
    code_challenge_method: "S256",
  })
  // 整页跳转，让浏览器打开授权服务器的页面，不在本地读取跨域响应。
  return "/oauth/authorize?" + query
}

const exchangeHint = "授权码未能兑换，请重新授权。"
const MAX_EXCHANGE_ERROR_BYTES = 16 * 1024
const EXCHANGE_ERROR_TIMEOUT_MS = 3_000

export class CodeExchangeError extends Error {
  readonly details: string

  constructor(message: string, details: string) {
    super(message)
    this.details = details
  }
}

// 仅对失败响应限时限量。网关可能不发送 Content-Length，或一直不结束响应。
async function readExchangeErrorBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null

  let cancelled = false
  const cancel = () => {
    cancelled = true
    void reader.cancel().catch(() => undefined)
    return null
  }
  const timeout = setTimeout(cancel, EXCHANGE_ERROR_TIMEOUT_MS)
  try {
    if (Number(response.headers.get("Content-Length")) > MAX_EXCHANGE_ERROR_BYTES) return cancel()
    const bytes = new Uint8Array(MAX_EXCHANGE_ERROR_BYTES)
    let used = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (cancelled) return null
      if (done) break
      if (used + value.byteLength > bytes.length) return cancel()
      bytes.set(value, used)
      used += value.byteLength
    }
    if (!used) return null
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used)))
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
    reader.releaseLock()
  }
}

function errorFields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function codeExchangeError(response: Response, body: unknown, secrets: string[]) {
  const fields = errorFields(body)
  // OAuth 错误是扁平结构，服务端公共异常处理中间件则返回 error.code 和 error.message。
  const nested = errorFields(fields.error)
  const message = response.ok ? "授权响应无效，请重新授权。" : exchangeHint
  const lines = ["HTTP " + response.status]
  const credentials = [
    ...secrets,
    fields.access_token, fields.refresh_token, fields.client_secret,
    nested.access_token, nested.refresh_token, nested.client_secret,
  ]

  // 网关也可能返回 JSON。只接受短文本字段，拒绝回显的凭据、链接和结构化内容。
  function safeField(value: unknown, format: RegExp) {
    if (typeof value !== "string") return ""
    const text = value.trim()
    if (!format.test(text) || credentials.some(secret => typeof secret === "string" && secret && text.includes(secret))) return ""
    return text
  }

  const error = safeField(typeof fields.error === "string" ? fields.error : nested.code, /^[a-z][a-z0-9_-]{0,39}$/i)
  if (error) lines.push("error: " + error)

  // web.Message 将跟踪编号附在本地化描述末尾。
  const detail = fields.error_description ?? nested.message
  const raw = typeof detail === "string" ? detail.trim() : ""
  const suffix = /\[trace_id:\s*([\w-]{1,64})\]$/i.exec(raw)
  const description = safeField(raw.slice(0, suffix?.index), /^[\p{L}\p{N} _.,'’!?()，。！？、（）-]{1,240}$/u)
  if (description && !/\b(?:bearer|basic|authorization_token|access_token|refresh_token|client_secret|password|cookie)\b|[\w-]{32,}/i.test(description)) {
    lines.push("error_description: " + description)
  }
  const trace = [suffix?.[1], fields.trace_id, nested.trace_id, response.headers.get("X-Trace-ID")]
    .map(value => safeField(value, /^[\w-]{1,64}$/))
    .find(Boolean)
  if (trace) lines.push("[trace_id: " + trace + "]")
  return new CodeExchangeError(message, lines.join("\n"))
}

export async function completeDeviceAuthorization(
  user: string,
  query: URLSearchParams
): Promise<DeviceGrant & { target?: DeviceTarget; cloud?: boolean }> {
  const raw = sessionStorage.getItem(PENDING_KEY)
  const pending: Pending | null = raw ? JSON.parse(raw) : null
  // 后退后可能已从另一台设备重新发起授权。旧回调不能消费新请求的单次状态。
  if (!pending || !pending.state || query.getAll("state").length !== 1 || query.get("state") !== pending.state)
    throw new Error("授权请求已失效或账号已切换，请重新授权。")
  sessionStorage.removeItem(PENDING_KEY)
  // 仅工作台登录允许在确认页换号，设备、会话和云电脑操作仍绑定发起账号。
  const canSwitchAccount = pending.workspaceLogin === true && !pending.target && !pending.cloud
  if (
    (pending.user !== user && !canSwitchAccount) ||
    !Number.isFinite(pending.created) ||
    Date.now() - pending.created > MAX_AGE
  ) {
    throw new Error("授权请求已失效或账号已切换，请重新授权。")
  }
  if (
    query.has("error") ||
    query.getAll("code").length !== 1 ||
    !query.get("code")
  )
    throw new Error("未完成设备授权，可重新授权。")
  const code = query.get("code")!
  const response = await fetch("/oauth/token", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: WEB_CLIENT_ID,
      redirect_uri: location.origin + CALLBACK_PATH,
      code,
      code_verifier: pending.verifier,
    }),
  }).catch(() => {
    throw new CodeExchangeError(exchangeHint, "网络请求失败，未收到 HTTP 响应。")
  })
  const secrets = [code, pending.verifier, pending.state]
  if (!response.ok) throw codeExchangeError(response, await readExchangeErrorBody(response), secrets)
  const token = await response.json().catch(() => null)
  const grant = grantFromToken(token)
  if (!grant) throw codeExchangeError(response, token, secrets)
  // 即使确认页切换了账号，令牌也必须属于回调时的浏览器登录账号。
  const me = await fetch("/api/v1/me", {
    headers: { Authorization: "Bearer " + token.access_token },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  })
  if (!me.ok) throw new Error("未能验证设备授权，请重新授权。")
  if ((await me.json()).id !== user)
    throw new Error("授权账号与工作台账号不同。请点「重新授权」使用下方的工作台账号。不使用下方账号，则请到「设置」中退出登录。")
  if (pending.target && (!grant.canReadSessions || !validMachineId(pending.target.machineId)))
    throw new Error("未获得连接设备和读取会话的权限。")
  const result = { ...grant, ...(pending.target ? { target: pending.target } : {}), ...(pending.cloud ? { cloud: true } : {}) }
  if (typeof token.refresh_token === "string" && token.refresh_token) issued.set(result, token.refresh_token)
  return result
}

function grantFromToken(token: { access_token?: string; token_type?: string; expires_in?: number; scope?: string } | null): DeviceGrant | null {
  if (!token || typeof token.access_token !== "string" || !token.access_token || typeof token.token_type !== "string" || token.token_type.toLowerCase() !== "bearer" ||
    typeof token.expires_in !== "number" || !Number.isFinite(token.expires_in) || token.expires_in <= 0) return null
  const scopes = typeof token.scope === "string" ? token.scope.split(" ") : []
  const canRead =
    scopes.includes("session:read") && scopes.includes("device:connect")
  return {
    token: token.access_token,
    expiresAt: Date.now() + token.expires_in * 1000,
    canManageEnvironments: scopes.includes("environment:manage"),
    ...(canRead ? { canReadSessions: true as const } : {}),
    ...(canRead && scopes.includes("session:control")
      ? { canControlSessions: true as const }
      : {}),
    ...(canRead && scopes.includes("session:control") && scopes.includes("resources:manage")
      ? { canManageResources: true as const } : {}),
    ...(scopes.includes("files:read") ? { canReadFiles: true as const } : {}),
    ...(canRead &&
    scopes.includes("session:control") &&
    scopes.includes("files:write")
      ? { canUploadFiles: true as const }
      : {}),
  }
}

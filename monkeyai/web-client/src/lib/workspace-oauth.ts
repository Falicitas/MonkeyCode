import { rememberBalance } from "./workspace-balance.ts"
import { rememberDeviceDirectory } from "./workspace-devices.ts"
import { clearSkillFirstPages } from "./skill-first-pages.ts"
import { clearResourceFirstPages } from "./resource-first-pages.ts"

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
}
export function validMachineId(id: string) {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
}
type Pending = {
  cloud?: boolean
  state: string
  verifier: string
  user: string
  created: number
  target?: DeviceTarget
}

// 轮换凭据只留在当前页面的内存；刷新/复制标签页都不会复制它。
const issued = new WeakMap<DeviceGrant, string>()
type Renewal = { user: string; access: string; refresh?: string; pending?: Promise<DeviceGrant | null> }
let renewal: Renewal | undefined

export function clearDeviceGrant() {
  renewal = undefined
  clearSkillFirstPages()
  clearResourceFirstPages()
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
  renewal = refresh ? { user, access: token, refresh } : undefined
  clearSkillFirstPages()
  clearResourceFirstPages()
  try {
    sessionStorage.removeItem(CREDIT_HISTORY_CACHE_KEY)
    sessionStorage.setItem(
      GRANT_KEY,
      JSON.stringify({
        user,
        token,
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
    if (raw === null) return null
    const saved = JSON.parse(raw)
    if (user && saved?.user === user && renewal?.user === user && renewal.access === saved.token && saved.expiresAt <= Date.now()) return null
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
    state.refresh = undefined
    const response = await fetch("/oauth/token", {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal,
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: WEB_CLIENT_ID, refresh_token: refresh }),
    })
    if (!stillCurrent()) return null
    if (!response.ok) { clearDeviceGrant(); return null }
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

export async function beginDeviceAuthorization(
  user: string,
  target?: DeviceTarget,
  cloud = false
) {
  if (target && !validMachineId(target.machineId))
    throw new Error("设备地址无效。")
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const data = new TextEncoder().encode(verifier)
  const digest = crypto.subtle
    ? new Uint8Array(await crypto.subtle.digest("SHA-256", data))
    : (await import("@noble/hashes/sha2.js")).sha256(data)
  const pending: Pending = {
    state,
    verifier,
    user,
    created: Date.now(),
    target,
    cloud,
  }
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

export async function completeDeviceAuthorization(
  user: string,
  query: URLSearchParams
): Promise<DeviceGrant & { target?: DeviceTarget; cloud?: boolean }> {
  const raw = sessionStorage.getItem(PENDING_KEY)
  sessionStorage.removeItem(PENDING_KEY)
  const pending: Pending | null = raw ? JSON.parse(raw) : null
  if (
    !pending ||
    pending.user !== user ||
    query.getAll("state").length !== 1 ||
    query.get("state") !== pending.state ||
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
      code: query.get("code")!,
      code_verifier: pending.verifier,
    }),
  })
  if (!response.ok) throw new Error("授权码未能兑换，请重新授权。")
  const token = await response.json()
  const grant = grantFromToken(token)
  if (!grant) throw new Error("授权响应无效，请重新授权。")
  // The approval screen allows switching accounts. Never show that account's devices inside the original user's workspace.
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

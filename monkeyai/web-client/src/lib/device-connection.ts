import { usableDeviceGrant, validMachineId, type DeviceGrant } from "./workspace-oauth.ts"
import { deviceQuoteLimit } from "./device-message-quotes.ts"
import { supportsGoals } from "./device-goal.ts"
import { deviceDesign } from "./device-design.ts"
import { designReader } from "./device-design-read.ts"
import { designStyleWriter } from "./device-design-style.ts"
import { compactModelDirectory, readModelDirectory, scheduleModelSettings, type ModelEntry } from "./schedule-model-settings.ts"
import { accountModelDirectory } from "./device-config-store.ts"
import { scheduleNoticeFeed } from "./schedule-notices.ts"
import { followUpInputs } from "./schedule-chat.ts"
import { queueOperationSupported, quickCreationSupported } from "./schedule-reply-destination.ts"
import { readScheduleOrigin } from "./schedule-origin-resources.ts"
import { scheduleConnectorReader, type ReadScheduleConnector } from "./schedule-connector.ts"
import {
  checkCalendarWindow, checkScheduleSave, localScheduleZone, readAttachmentPreviews, readScheduleCalendar, readSchedulePlans, readSchedulePreview,
  readScheduleRuns, readSessionReminders, scheduleOptions, scheduleSession, sessionReadLimit, supportsSchedules,
  supportsSessionReminders, type DeviceSchedules, type ReadReminders, type ScheduleSession,
} from "./device-schedules.ts"
import { deviceSkillLibrary, receiveDeviceSkills } from "./device-skill-library.ts"
import { deviceConfigCache, type DeviceConfigCache } from "./device-config-cache.ts"
import { defaultWriter, resourceStream, type DefaultViews } from "./device-defaults.ts"
import { knowledgeIds } from "./device-knowledge.ts"
import { createDeviceInteractions } from "./device-interactions.ts"
import {
  uploadFile,
  uploadLimits,
  type UploadLimits,
  type UploadedFile,
} from "./device-uploads.ts"
import { catalogModel, isRecord, type ChatModel } from "./device-models.ts"

export class DeviceConnectionError extends Error {
  readonly needsAuthorization: boolean
  constructor(message: string, needsAuthorization = false) {
    super(message)
    this.needsAuthorization = needsAuthorization
  }
}

class ProtocolUpgradeRequired extends DeviceConnectionError {}

export type ConnectionPhase = "connecting" | "connected" | "failed"

class BusyRead extends Error {
  readonly retryable = false // 已在会话请求层处理退避。
  readonly retryAfter: number
  constructor(message: string, delay: number) { super(message); this.retryAfter = delay }
}

function retryAfter(signal: AbortSignal, delay: number) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel)
      resolve()
    }, delay)
    function cancel() { clearTimeout(timer); reject(signal.reason) }
    signal.addEventListener("abort", cancel, { once: true })
  })
}
export type ConnectionStatus = {
  phase: ConnectionPhase
  detail: string
  needsAuthorization?: boolean
  retryable?: boolean
}

// 只缓存不具备鉴权能力的连接 ID；刷新时轮换票据，避免反复占用设备连接名额。
async function connectionTicket(
  user: string,
  machine: string,
  grant: DeviceGrant,
  signal: AbortSignal,
  renewing = false
) {
  if (!validMachineId(machine)) throw new Error("设备地址无效。")
  if (!grant.canReadSessions || grant.expiresAt <= Date.now())
    throw new DeviceConnectionError("需要重新授权才能连接。", true)
  const path = "/api/v1/endpoints/" + machine
  const readFolders = grant.canControlSessions && grant.canReadFiles
  const resources = grant.canControlSessions && grant.canManageResources
  const key =
    "monkeyai.web.connection-id:" +
    user +
    ":" +
    machine +
    (grant.canControlSessions ? ":control" : "") +
    (readFolders ? ":files" : "") +
    (grant.canControlSessions && grant.canUploadFiles ? ":upload" : "") +
    (resources ? ":resources" : "")
  const scopes = grant.canControlSessions
    ? [
        "session:read",
        "session:control",
        ...(grant.canUploadFiles ? ["files:write"] : []),
      ]
    : ["session:read"]
  if (readFolders) scopes.push("files:read")
  if (resources) scopes.push("resources:manage")
  const prior = sessionStorage.getItem(key)
  // 续期只轮换已有连接，不在失败重试中反复创建新连接。
  if (renewing && (!prior || !validMachineId(prior)))
    throw new DeviceConnectionError("设备连接已过期，请重新连接。")
  const request = (id?: string) =>
    fetch(path + "/connections", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + grant.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        connection_id: id,
        scopes,
        supported_protocols: { acp: [1], runtime_api: [1] },
      }),
    })
  let response = await request(
    prior && validMachineId(prior) ? prior : undefined
  )
  let body = await response.json().catch(() => null)
  if (prior && response.status === 401 && body?.error?.code === "connection_expired") {
    console.info("[ACP] 原连接票据过期", { renewing })
    sessionStorage.removeItem(key)
    if (renewing) throw new DeviceConnectionError("设备连接已过期，请重新连接。")
    response = await request()
    body = await response.json().catch(() => null)
  }
  signal.throwIfAborted()
  if (!response.ok) {
    const code = body?.error?.code
    console.warn("[ACP] 连接票据请求失败", { renewing, status: response.status,
      code: typeof code === "string" && /^[a-z_]{1,64}$/.test(code) ? code : undefined })
  }
  if (response.status === 408 || response.status === 429 || response.status >= 500)
    throw new Error("暂时无法获取设备连接票据。")
  if (response.status === 409 && body?.error?.code === "upgrade_required")
    throw new ProtocolUpgradeRequired(body.error.message || "设备协议版本不兼容。")
  if (!response.ok)
    throw new DeviceConnectionError(
      body?.error?.message || "无法获取设备连接票据。",
      response.status === 401 || response.status === 403 || body?.error?.code === "permission_denied"
    )
  if (
    !body ||
    body.machine_id !== machine ||
    typeof body.connection_id !== "string" ||
    !validMachineId(body.connection_id) ||
    typeof body.ticket !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(body.ticket) ||
    typeof body.http_base !== "string" ||
    !Array.isArray(body.scopes) ||
    !scopes.every((s) => body.scopes.includes(s)) ||
    !Number.isFinite(body.expires_in) ||
    body.expires_in <= 0 ||
    body.protocol?.acp !== 1 ||
    body.protocol?.runtime_api !== 1
  )
    throw new DeviceConnectionError("设备连接票据与请求不匹配。")
  const base = new URL(body.http_base)
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.pathname !== path + "/proxy/" ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  )
    throw new DeviceConnectionError("设备代理地址无效。")
  sessionStorage.setItem(key, body.connection_id)
  // 始终经过工作台自己的受信代理，不向响应中提供的其他主机发送票据。
  const endpoint = new URL(base.pathname + "acp", location.origin)
  endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:"
  return {
    endpoint,
    ticket: body.ticket as string,
    expiresIn: body.expires_in as number,
  }
}

type SessionListener = (
  method: string,
  sessionId: string,
  params: Record<string, unknown>
) => void
export interface DeviceChannel {
  readonly followUpInputs?: ReturnType<typeof followUpInputs>
  quickChatCreation?: boolean
  chatFork?: {
    user: string; machine: string; server?: string
    canReadFiles: boolean
    tail(sessionId: string, signal: AbortSignal): Promise<unknown>
  }
  quickChatAdd?: boolean
  scheduleSendNow?: boolean
  interactions: Pick<ReturnType<typeof createDeviceInteractions>,
    "current" | "subscribe" | "reported" | "pendingKind" | "alert" | "change" | "revision" | "applyList" | "watchSession" |
    "deleted" | "forgetSessions">
  models(caller?: AbortSignal, directory?: (rows: ModelEntry[]) => void): Promise<ChatModel[]>
  readonly connectionSignal?: AbortSignal
  readonly configCache?: DeviceConfigCache
  configWarmupAt?: number
  resourceViews?: boolean
  defaultViews?: DefaultViews
  skillConfig?(sync?: boolean, readSignal?: AbortSignal, kind?: "skill" | "expert" | "rule" | "connector" | "model"): Promise<unknown>
  deferConfigNotifications?(): () => void
  skillContent?(id: string, readSignal: AbortSignal): Promise<string>
  canWrite: boolean
  goalMode?: boolean
  design?: ReturnType<typeof deviceDesign>
  readDesign?: ReturnType<typeof designReader>
  styleWriter?: ReturnType<typeof designStyleWriter>
  schedules?: DeviceSchedules
  scheduleGrantMissing?: boolean
  scheduleConnector?: ReadScheduleConnector
  reminders?: ReadReminders
  quoteLimit?: number
  fileGrant?: boolean
  uploads?: UploadLimits
  historyFiles?: {
    userId: string; machineId: string; serverId?: string
    references: boolean; selections: boolean; annotations: boolean; quoteAttachments: boolean
  }
  upload?(
    sessionId: string,
    file: File,
    progress: (offset: number) => void
  ): Promise<UploadedFile>
  queue(sessionId: string, signal?: AbortSignal, scheduled?: boolean): Promise<unknown>
  stateDetails(sessionId: string, signal: AbortSignal): Promise<{ eventSeq: number; state: Record<string, unknown> }>
  canBrowseFolders: boolean
  folderPageLimit?: number
  sessionPageLimit?: number
  download?(sessionId: string, path: string, maxBytes?: number, caller?: AbortSignal): Promise<Blob>
  canCreateFolders: boolean
  request(method: string, params?: Record<string, unknown>, readSignal?: AbortSignal): Promise<unknown>
  history(sessionId: string, cursor?: string, options?: {
    reading?: "open" | "tail" | "page" | "jump" | "result"
    smallPage?: boolean
    direction?: "older" | "newer"
    messageId?: string
    signal?: AbortSignal
  }): Promise<unknown>
  toolDetail(sessionId: string, toolCallId: string, signal: AbortSignal): Promise<{ input?: unknown; output?: string }>
  toolOutput(sessionId: string, toolCallId: string, signal: AbortSignal): Promise<string>
  listen(listener: SessionListener): () => void
}

function folderSupport(result: Record<string, unknown>) {
  const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object"
  const caps = result.agentCapabilities
  return (
    record(caps) &&
    record(caps._meta) &&
    record(caps._meta.directories) &&
    caps._meta.directories.version === 1 &&
    typeof caps._meta.directories.maxPageEntries === "number" &&
    Number.isSafeInteger(caps._meta.directories.maxPageEntries) &&
    caps._meta.directories.maxPageEntries > 0 && caps._meta.directories.maxPageEntries <= 100
  ) ? caps._meta.directories : undefined
}

function scheduleRead(method: string) {
  return method === "_monkeyai/session/reminders" || method === "_monkeyai/session/resources" || method.startsWith("_monkeyai/schedules/")
}

class InterruptedScheduleRead extends Error {}

// 会话读取预算按实际解码前的字节数执行，不能只依赖网关的 Content-Length。
async function scheduleEnvelope(response: Response, limit: number, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const chunks: string[] = []
  let bytes = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) throw new Error("设备返回的任务数据超过读取上限。")
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return JSON.parse(chunks.join(""))
  } catch (error) {
    signal.throwIfAborted()
    if (response.ok && !bytes && error instanceof TypeError) throw new InterruptedScheduleRead("设备读取中断。")
    throw error
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
    reader.releaseLock()
  }
}

// 定时任务 v1 的保存、删除和人工核查成功时只返回空对象。其他形状只能按未确认处理。
function checkScheduleAck(reply: unknown) {
  if (!isRecord(reply) || Object.keys(reply).length) throw new Error("schedule_unconfirmed")
}

const stableConnectionMs = 30_000
const heartbeatIdleMs = 60_000
const heartbeatTimeoutMs = 15_000
const largeFrameBytes = 64 * 1024

// 不记录原方法、参数、会话编号、工具内容或对端文本。
function frameCategory(method: unknown, params?: Record<string, unknown>) {
  switch (method) {
    case "initialize": return "handshake"
    case "session/list": return "sessions"
    case "_monkeyai/projects/list": return "projects"
    case "_monkeyai/session/subscribe": return params?.mode === "resourceView" ? "summary" : "subscribe"
    case "_monkeyai/session/resources": return "resources"
    case "_monkeyai/session/resources/changed": return "resourceNotice"
    case "_monkeyai/session/resources/set": return "resourceChange"
    case "_monkeyai/session/state": return "state"
    case "_monkeyai/config/get": return "config"
    case "session/update": return "update"
    default: return "other"
  }
}

// 一个页面只持有一个连接和一个重试计时器。恢复时仅重新握手，不重放旧通道请求。
export function maintainDeviceConnection(
  user: string, machine: string, update: (status: ConnectionStatus, channel?: DeviceChannel) => void
) {
  if (!validMachineId(machine)) {
    update({ phase: "failed", detail: "设备地址无效，请返回设备列表。" })
    return () => {}
  }
  let stop: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0, attempts = 0
  let connectedAt: number | undefined
  let waiting = false, frozen = false, blocked = false
  const available = () => !frozen && !document.hidden && navigator.onLine
  function cancelTimer() {
    clearTimeout(timer)
    timer = undefined
  }
  function receive(status: ConnectionStatus, channel?: DeviceChannel) {
    if (channel && attempts) channel.configWarmupAt = Date.now() + stableConnectionMs
    update(status, channel)
    if (status.phase === "connected") {
      if (attempts) console.info("[ACP] 已恢复连接", { attempts })
      connectedAt = Date.now()
      return
    }
    // 握手成功不等于通道稳定；几秒内又断开时继续退避，避免反复初始化。
    const connectedMs = connectedAt === undefined ? null : Date.now() - connectedAt
    connectedAt = undefined
    if (connectedMs !== null && connectedMs >= stableConnectionMs) attempts = 0
    if (status.needsAuthorization || status.retryable === false) {
      blocked = true
      console.warn("[ACP] 停止自动重连", { attempts, needsAuthorization: !!status.needsAuthorization })
      return
    }
    waiting = true
    if (!available()) return pause()
    const delayMs = Math.min(30_000, 1000 * 2 ** attempts)
    console.info("[ACP] 等待重连", { attempt: attempts + 1, delayMs, connectedMs })
    timer = setTimeout(() => resume("退避结束"), delayMs)
  }
  async function open() {
    const id = ++generation
    try {
      const grant = await usableDeviceGrant(user)
      if (generation !== id) return
      if (!grant?.canReadSessions) {
        receive({ phase: "failed", detail: "请授权工作台连接设备并访问会话。", needsAuthorization: true })
        return
      }
      stop = connectWorkspaceDevice(user, machine, grant, (s, ch) => {
        if (generation === id) receive(s, ch)
      })
    } catch {
      if (generation === id) receive({ phase: "failed", detail: "暂时无法恢复设备连接，请重试。" })
    }
  }
  function pause() {
    if (!waiting) return
    cancelTimer()
    console.info("[ACP] 暂停重连", { hidden: document.hidden, online: navigator.onLine, frozen })
  }
  function resume(trigger: string) {
    if (!waiting || !available()) return
    waiting = false
    cancelTimer()
    stop?.()
    stop = undefined
    console.info("[ACP] 开始重连", { attempt: ++attempts, trigger })
    update({ phase: "connecting", detail: "正在重新连接…" })
    void open()
  }
  function wake(event: Event) { resume(event.type) }
  function visibility(event: Event) { if (document.hidden) pause(); else wake(event) }
  function hide(event: PageTransitionEvent) {
    if (!event.persisted || blocked) return
    frozen = waiting = true
    connectedAt = undefined
    attempts = 0
    generation++
    pause()
    stop?.()
    stop = undefined
    update({ phase: "connecting", detail: "等待页面恢复…" })
  }
  function show(event: PageTransitionEvent) {
    if (!event.persisted) return
    frozen = false
    resume("BFCache")
  }
  const events = new AbortController()
  const options = { signal: events.signal }
  window.addEventListener("focus", wake, options)
  window.addEventListener("online", wake, options)
  window.addEventListener("offline", pause, options)
  window.addEventListener("pagehide", hide, options)
  window.addEventListener("pageshow", show, options)
  document.addEventListener("visibilitychange", visibility, options)
  void open()
  return () => {
    generation++
    events.abort()
    cancelTimer()
    stop?.()
  }
}

export function connectWorkspaceDevice(
  user: string,
  machine: string,
  grant: DeviceGrant,
  update: (status: ConnectionStatus, channel?: DeviceChannel) => void
) {
  const controller = new AbortController()
  const { signal } = controller
  let socket: WebSocket | undefined
  let configHTTP = false
  let details: ReturnType<typeof resourceStream> | undefined
  let lastSentAt: number | undefined, lastReceivedAt: number | undefined
  let connected = false,
    seq = 0,
    ticket = ""
  let renewal: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<
    number,
    { peer: WebSocket; category: ReturnType<typeof frameCategory>; started: number; resolve(value: unknown): void; reject(error: Error): void }
  >()
  const listeners = new Set<SessionListener>()
  const scheduleListeners = new Set<(sessionListChanged: boolean, fromWriter: boolean) => void>()
  const sessionReadyListeners = new Set<(run: ScheduleSession) => void>()
  let scheduleNotices: ReturnType<typeof scheduleNoticeFeed> | undefined
  let scheduleServer: string | undefined
  let configServer: string | undefined
  let scheduleLimit: number | undefined
  const stop = () => {
    controller.abort()
    clearTimeout(timer)
    clearTimeout(renewal)
    listeners.clear()
    scheduleListeners.clear()
    sessionReadyListeners.clear()
    interactions.clear()
    for (const p of pending.values())
      p.reject(new Error("设备连接已中断，请先核对会话记录。"))
    pending.clear()
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
  }
  const fail = (detail: string, needsAuthorization = false, retryable = true) => {
    if (signal.aborted) return
    if (needsAuthorization) channel.configCache?.remove()
    stop()
    update({ phase: "failed", detail, needsAuthorization, ...(!retryable && { retryable }) })
  }
  const onError = (error: unknown) =>
    fail(
      error instanceof Error ? error.message : "设备连接失败。",
      error instanceof DeviceConnectionError && error.needsAuthorization,
      !(error instanceof ProtocolUpgradeRequired)
    )
  const timer = setTimeout(
    () => fail("设备未在规定时间内完成握手，请重试。"),
    20000
  )
  const request: DeviceChannel["request"] = (method, params = {}, readSignal) => {
    const response = rpc(socket, method, params, readSignal)
    if (!details || !(method === "_monkeyai/config/sync" || method === "_monkeyai/config/goals/set" ||
      method === "_monkeyai/preferences/connector-credential/set" || method === "_monkeyai/resources/preferences/change")) return response
    // 轻量配置回执是版本下限，不是可用于覆盖现有偏好的完整配置。
    return response.then(result => {
      if (!isRecord(result) || result.resourceViews !== 1) return result
      const { viewRevision } = result
      if (typeof viewRevision !== "number" || !Number.isSafeInteger(viewRevision) || viewRevision <= 0)
        throw new Error("设备未确认配置版本。")
      return { ...result, _meta: { configRead: { version: 1, viewRevision } } }
    })
  }

  // 浏览器不能发送 WebSocket Ping。只在主通道空闲时读设备的能力摘要，不更新业务视图。
  function startHeartbeat(ws: WebSocket) {
    if (typeof document === "undefined") return
    let timer: ReturnType<typeof setTimeout> | undefined
    let probe: AbortController | undefined
    let lastAttempt = 0
    let missedSince: number | undefined
    let disabled = false
    const available = () => !disabled && !signal.aborted && !document.hidden && navigator.onLine && ws.readyState === WebSocket.OPEN
    const busy = () => ws.bufferedAmount > 0 || Array.from(pending.values()).some(p => p.peer === ws)
    function check() {
      clearTimeout(timer)
      if (!available()) {
        missedSince = undefined
        probe?.abort()
        return
      }
      if (probe) return
      // send 同步失败时不会更新 lastSentAt，也必须等到下一轮再试。
      const idleMs = Math.max(0, Date.now() - Math.max(lastSentAt ?? 0, lastReceivedAt ?? 0, lastAttempt))
      const waiting = busy()
      if (waiting) missedSince = undefined
      if (idleMs < heartbeatIdleMs || waiting) {
        timer = setTimeout(check, idleMs < heartbeatIdleMs ? heartbeatIdleMs - idleMs : heartbeatIdleMs)
        return
      }
      void ping()
    }
    async function ping() {
      const started = Date.now(), received = lastReceivedAt
      const caller = new AbortController()
      lastAttempt = started
      probe = caller
      let timedOut = false
      const timeout = setTimeout(() => { timedOut = true; caller.abort() }, heartbeatTimeoutMs)
      console.info("[ACP] 发送心跳")
      try {
        await request("_monkeyai/capabilities/list", {}, caller.signal)
        if (available()) console.info("[ACP] 心跳响应", { rttMs: Date.now() - started })
        missedSince = undefined
      } catch (error) {
        if (!available()) return
        if (isRecord(error) && error.rejected === true &&
          (error.configAccessDenied || error.code === -32600 || error.code === -32601 || error.code === -32602)) {
          // 方法、参数或权限不兼容才停用；临时内部错误仍说明通道可达。
          disabled = true
          console.warn("[ACP] 设备拒绝心跳，已停止探测")
          return
        }
        if (!timedOut || lastReceivedAt !== received || busy()) {
          missedSince = undefined
          return
        }
        // 两轮都没有任何回包才判定失联，不能因为单次弱网延迟打断正常聊天。
        const reconnect = missedSince !== undefined && missedSince === received
        console.warn("[ACP] 心跳超时", { timeoutMs: heartbeatTimeoutMs, reconnect })
        missedSince = received
        if (reconnect) fail("与设备的连接已断开。")
      } finally {
        clearTimeout(timeout)
        probe = undefined
        check()
      }
    }
    signal.addEventListener("abort", check, { once: true })
    document.addEventListener("visibilitychange", check, { signal })
    window.addEventListener("offline", check, { signal })
    window.addEventListener("online", check, { signal })
    check()
  }

  function rpc(peer: WebSocket | undefined, method: string, params: Record<string, unknown>, readSignal?: AbortSignal) {
    return new Promise<unknown>((resolve, reject) => {
      if (readSignal?.aborted) return reject(new DOMException("已取消读取。", "AbortError"))
      if (signal.aborted || peer?.readyState !== WebSocket.OPEN)
        return reject(new Error("未连接设备。"))
      const id = ++seq
      const cancelRead = () => {
        pending.get(id)?.reject(new DOMException("已取消读取。", "AbortError"))
        pending.delete(id)
      }
      const timeout = setTimeout(() => {
        pending.get(id)?.reject(new Error("设备响应超时，请核对会话记录。"))
        pending.delete(id)
      }, 120000)
      const cleanup = () => {
        clearTimeout(timeout)
        readSignal?.removeEventListener("abort", cancelRead)
      }
      pending.set(id, {
        peer,
        category: frameCategory(method, params), started: Date.now(),
        resolve: (value) => {
          cleanup()
          resolve(value)
        },
        reject: (e) => {
          cleanup()
          reject(e)
        },
      })
      readSignal?.addEventListener("abort", cancelRead, { once: true })
      try {
        peer.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }))
        if (peer === socket) lastSentAt = Date.now()
      } catch {
        pending.get(id)?.reject(new Error("请求未能送达设备。"))
        pending.delete(id)
      }
    })
  }
  function decodeFrame(peer: WebSocket, data: string, lane: "chat" | "detail" | "defaults") {
    // UTF-8 每个 UTF-16 码元至多 3 字节，普通流式小片段不额外编码或计时。
    if (data.length * 3 < largeFrameBytes) return JSON.parse(data)
    const started = performance.now()
    const msg = JSON.parse(data)
    const parseMs = Math.round(performance.now() - started)
    const bytes = new TextEncoder().encode(data).byteLength
    if (bytes >= largeFrameBytes) {
      const call = typeof msg?.method !== "string" && typeof msg?.id === "number" ? pending.get(msg.id) : undefined
      const matched = call?.peer === peer ? call : undefined
      console.info("[ACP] 大回包", { lane, category: matched?.category ?? frameCategory(msg?.method), bytes, parseMs,
        ...(matched && { elapsedMs: Math.max(0, Date.now() - matched.started) }) })
    }
    return msg
  }
  function reply(peer: WebSocket, msg: Record<string, unknown>) {
    if (typeof msg.id !== "number") return
    const p = pending.get(msg.id)
    if (!p || p.peer !== peer) return
    pending.delete(msg.id)
    if (!msg.error) return p.resolve(msg.result)
    const error = isRecord(msg.error) ? msg.error : {}
    const reason = isRecord(error.data) && error.data.reason
    p.reject(Object.assign(new Error(String(reason || error.message || "设备请求失败。")), {
      code: error.code, rejected: true, configAccessDenied: reason === "permission_denied",
    }))
  }
  function disconnectPeer(ws: WebSocket) {
    for (const [id, p] of pending) if (p.peer === ws) {
      pending.delete(id)
      p.reject(new Error("设备资源通道已断开。"))
    }
  }
  async function readDevice(route: "session" | "interaction" | "config", method: string, params: Record<string, unknown>, readSignal = signal,
    scheduled = route === "session" && scheduleRead(method)) {
    const response = await fetch(
      "/api/v1/endpoints/" + machine + "/proxy/read/" + route,
      {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: readSignal,
        headers: {
          Authorization: "Bearer " + ticket,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ method, params }),
      }
    ).catch(error => {
      if (scheduled && error instanceof TypeError && !readSignal.aborted) throw new InterruptedScheduleRead("设备读取中断。")
      throw error
    })
    const limit = scheduled && scheduleLimit && (method === "_monkeyai/session/resources" ? Math.min(scheduleLimit, 96 * 1024) : scheduleLimit)
    const body = limit
      ? await scheduleEnvelope(response, limit, readSignal).catch(error => {
        if (response.ok) throw error
        return null
      })
      : await response.json().catch(() => null)
    readSignal.throwIfAborted()
    if (scheduled && response.status === 503 && body?.error?.code === "device_offline")
      throw new InterruptedScheduleRead("设备离线。")
    if (route === "session") {
      const subject = method === "_monkeyai/session/queue" ? "待发送队列" : "会话内容"
      if (response.status === 429 || body?.error?.data?.reason === "session_read_busy") {
        const seconds = Number(response.headers.get("Retry-After"))
        throw new BusyRead("设备繁忙，暂时无法同步" + subject + "，请稍后重试。", Number.isFinite(seconds) ? seconds * 1000 : 0)
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        const message = response.status === 403 ? "会话读取未获许可。请检查设备授权，以及服务端是否允许当前工作台来源。"
          : response.status === 413 ? subject + "过大，设备无法一次返回。"
          : "设备无法读取" + subject + "，请刷新后重试。"
        throw Object.assign(new Error(message), { retryable: false })
      }
    }
    if (route === "config" && (response.status === 401 || response.status === 403))
      throw Object.assign(new Error("未获准读取设备技能，请检查设备资源管理授权。"), { configAccessDenied: true })
    if (response.status === 403)
      throw new Error("会话读取未获许可。请检查设备授权，以及服务端是否允许当前工作台来源。")
    if (route === "interaction" && ["interaction_not_found", "already_resolved"].includes(body?.error?.code))
      throw new Error(body.error.code)
    if (!response.ok || body?.error)
      throw new Error(body?.error?.message || (route === "config" ? "无法读取设备技能目录，请刷新后重试。" : route === "interaction" ? "未能读取交互请求。" : "无法读取会话消息。"))
    if (body?.target?.machineId !== machine || body.target.userId !== user)
      throw Object.assign(new Error("设备返回的会话与当前目标不符。"), { retryable: false, configAccessDenied: route === "config" })
    if (route === "config" && method === "_monkeyai/config/get" && channel.schedules) {
      const server = body.target.serverId ?? ""
      if (typeof server !== "string" || (configServer !== undefined && configServer !== server) ||
          (scheduleServer && server && scheduleServer !== server))
        throw Object.assign(new Error("设备返回的配置与当前目标不符。"), { retryable: false, configAccessDenied: true })
      configServer = server
    }
    if (scheduled) {
      // 旧设备不返回 serverId；同一连接内不允许计划列表和运行回执切换执行目标。
      const server = body.target.serverId ?? ""
      if (typeof server !== "string" || (scheduleServer !== undefined && server !== scheduleServer) ||
          (configServer && server && configServer !== server))
        throw Object.assign(new Error("设备返回的会话与当前目标不符。"), { retryable: false })
      scheduleServer = server
    }
    if (route === "session" && channel.historyFiles && typeof body.target.serverId === "string")
      channel.historyFiles.serverId = body.target.serverId
    if (route === "session" && channel.chatFork && typeof body.target.serverId === "string")
      channel.chatFork.server = body.target.serverId
    return body.result
  }
  // 同一连接只合并进行中的配置读取。通知到达后，后续读取不能接到变更前的请求上。
  let configRead: { promise: Promise<unknown>; controller: AbortController; readers: number } | undefined
  let fullConfigReads = 0
  async function readFullConfig(caller: AbortSignal) {
    fullConfigReads++
    try { return await readDevice("config", "_monkeyai/config/get", {}, caller) }
    finally { fullConfigReads-- }
  }
  let deferred = 0, changed = false
  function configChanged(params?: unknown) {
    configRead = undefined
    if (channel.defaultViews && isRecord(params) && params.defaults === true) {
      receiveDeviceSkills(channel, "_monkeyai/config/changed", params)
      return
    }
    if (deferred) { changed = true; return }
    changed = false
    receiveDeviceSkills(channel, "_monkeyai/config/changed", {})
  }
  async function currentConfig(caller: AbortSignal) {
    signal.throwIfAborted()
    caller.throwIfAborted()
    if (!configRead) {
      const controller = new AbortController()
      const disconnect = () => controller.abort()
      signal.addEventListener("abort", disconnect, { once: true })
      const promise = readFullConfig(controller.signal).finally(() => {
        signal.removeEventListener("abort", disconnect)
        if (configRead?.controller === controller) configRead = undefined
      })
      configRead = { controller, promise, readers: 0 }
    }
    const read = configRead
    read.readers++
    let cancel: () => void
    const canceled = new Promise<never>((_, reject) => {
      cancel = () => reject(caller.reason)
      caller.addEventListener("abort", cancel, { once: true })
    })
    try {
      return await Promise.race([read.promise, canceled])
    } finally {
      caller.removeEventListener("abort", cancel!)
      read.readers--
      if (!read.readers && caller.aborted) {
        if (configRead === read) configRead = undefined
        read.controller.abort()
      }
    }
  }
  // 读取只属于当前视图：切换会话和底层通道关闭都应终止传输。
  async function readSession(method: string, params: Record<string, unknown>, caller?: AbortSignal, scheduled = scheduleRead(method)) {
    signal.throwIfAborted()
    caller?.throwIfAborted()
    const controller = new AbortController()
    const abort = () => controller.abort()
    let input = scheduled ? structuredClone(params) : params
    if (channel.resourceViews && (method === "_monkeyai/session/messages" || method === "_monkeyai/session/state/get")) {
      input = { ...input, _meta: { ...(isRecord(input._meta) && input._meta), resourceViews: 1 } }
    }
    const timeout = scheduled ? setTimeout(abort, 120000) : undefined
    signal.addEventListener("abort", abort, { once: true })
    caller?.addEventListener("abort", abort, { once: true })
    try {
      // 仅限只读请求。发送、编辑等操作不能因回执丢失而重放。
      for (let attempt = 0; ; attempt++) {
        try {
          controller.signal.throwIfAborted()
          return await readDevice("session", method, input, controller.signal, scheduled)
        } catch (err) {
          // 只恢复未收到正文或明确报告设备离线的只读请求，沿用同一目标、参数和总期限。
          if (attempt === 0 && err instanceof InterruptedScheduleRead) {
            await retryAfter(controller.signal, 500)
            continue
          }
          if (!(err instanceof BusyRead) || attempt >= 3 || err.retryAfter > 30_000) throw err
          await retryAfter(controller.signal, Math.max(err.retryAfter, 1000 * 2 ** attempt))
        }
      }
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener("abort", abort)
      caller?.removeEventListener("abort", abort)
    }
  }
  // 只合并当前连接内同一会话、同一投影的在途详情。完成即丢弃，断线不带到下一条连接。
  type DetailRead = { controller: AbortController; readers: number; promise: ReturnType<typeof readSession> }
  const detailReads = new Map<string, DetailRead>()
  async function readDetail(method: string, params: Record<string, unknown>, caller: AbortSignal) {
    caller.throwIfAborted()
    signal.throwIfAborted()
    const key = JSON.stringify([method, params])
    let read = detailReads.get(key)
    if (!read) {
      const controller = new AbortController()
      const promise = readSession(method, params, controller.signal).finally(() => {
        if (detailReads.get(key)?.controller === controller) detailReads.delete(key)
      })
      read = { controller, readers: 0, promise }
      detailReads.set(key, read)
    }
    read.readers++
    let cancel: () => void
    const canceled = new Promise<never>((_, reject) => {
      cancel = () => reject(caller.reason)
      caller.addEventListener("abort", cancel, { once: true })
    })
    try { return await Promise.race([read.promise, canceled]) }
    finally {
      caller.removeEventListener("abort", cancel!)
      if (!--read.readers && caller.aborted) {
        if (detailReads.get(key) === read) detailReads.delete(key)
        read.controller.abort()
      }
    }
  }
  const interactions = createDeviceInteractions({
    read: (reference, readSignal) => readDevice("interaction", "_monkeyai/session/interaction/get", reference, readSignal),
    request,
    reply(id, result) {
      if (signal.aborted || socket?.readyState !== WebSocket.OPEN) throw new Error("设备连接已中断。")
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }))
      lastSentAt = Date.now()
    },
  })
  const channel: DeviceChannel = {
    interactions,
    followUpInputs: followUpInputs(signal),
    connectionSignal: signal,
    ...(grant.canManageResources && grant.canControlSessions ? {
      configCache: deviceConfigCache(user, machine),
      deferConfigNotifications() {
        deferred++
        return () => {
          configRead = undefined
          deferred--
          if (!deferred && changed && !signal.aborted) configChanged()
        }
      },
      async skillContent(id: string, readSignal: AbortSignal) {
        const method = "_monkeyai/resources/skills/content"
        const result = configHTTP ? await readDevice("config", method, { id }, readSignal) : await request(method, { id }, readSignal)
        if (!isRecord(result) || typeof result.content !== "string") throw new Error("未能读取技能正文。")
        return result.content
      },
      async skillConfig(sync = false, readSignal = signal, kind: "skill" | "expert" | "rule" | "connector" | "model" = "skill") {
        const readView = async (minimum: number) => {
          const view = minimum || sync
            ? await readFullConfig(readSignal)
            : await currentConfig(readSignal)
          if (!isRecord(view) || typeof view.viewRevision !== "number" || !Number.isSafeInteger(view.viewRevision) || view.viewRevision < minimum)
            throw new Error("设备技能目录仍在更新，请刷新后重试。")
          return view
        }
        // 已协商的数据通道可直接读当前配置；普通浏览不必先在控制通道排队取回执。
        if (!sync && configHTTP) return readView(0)
        const result = sync ? await request("_monkeyai/config/sync", { kind }, readSignal) : await request("_monkeyai/config/get", {}, readSignal)
        if (isRecord(result) && isRecord(result._meta) && isRecord(result._meta.configRead)) {
          const revision = result._meta.configRead.viewRevision
          if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new Error("设备未确认配置版本。")
          return readView(revision)
        }
        return result
      },
    } : {}),
    async models(caller, directory) {
      const models: ChatModel[] = []
      const entries: unknown[] = []
      const readSignal = caller && AbortSignal.any ? AbortSignal.any([signal, caller]) : signal
      for (let page = 1, seen = 0; ; page++) {
        caller?.throwIfAborted()
        const res = await fetch(
          "/api/v1/models?page=" + page + "&page_size=100",
          {
            headers: { Authorization: "Bearer " + grant.token },
            signal: readSignal,
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
          }
        )
        if (!res.ok)
          throw Object.assign(new Error("无法读取账号模型目录（" + res.status + "）。"), {
            modelsAccessDenied: res.status === 401 || res.status === 403,
          })
        const data: unknown = await res.json()
        if (
          !isRecord(data) ||
          !Array.isArray(data.models) ||
          typeof data.total_count !== "number"
        )
          throw new Error("模型目录响应无效。")
        // 和客户端一致：上游型号没有匹配项时，按网关主机查找思考档位。
        let gatewayHost: string | undefined
        if (
          isRecord(data.model_gateway) &&
          typeof data.model_gateway.base_url === "string"
        ) {
          try {
            gatewayHost = new URL(
              data.model_gateway.base_url
            ).hostname.toLowerCase()
          } catch {
            /* 缺少有效地址时只按型号匹配。 */
          }
        }
        models.push(
          ...data.models.flatMap((m) => catalogModel(m, user, gatewayHost))
        )
        if (directory && channel.defaultViews && channel.schedules?.modelSettings) {
          for (const item of data.models) entries.push(item)
        }
        seen += data.models.length
        if (seen >= data.total_count) {
          if (directory && channel.defaultViews && channel.schedules?.modelSettings) {
            // 只缓存设置页展示字段，完整账号响应不进入 Redux 或磁盘。
            try { directory(readModelDirectory({ models: { all: entries } }, user).rows) }
            catch { /* 目录不完整时不影响聊天已有的可用模型。 */ }
          }
          return models
        }
        if (!data.models.length) throw new Error("模型目录分页不完整。")
      }
    },
    canWrite: grant.canControlSessions === true,
    canBrowseFolders: false,
    canCreateFolders: false,
    fileGrant: grant.canUploadFiles === true,
    async upload(sessionId, file, progress) {
      if (
        !channel.canWrite ||
        !channel.fileGrant ||
        !channel.uploads ||
        signal.aborted
      )
        throw new Error("设备未授权或不支持上传附件。")
      return uploadFile(
        {
          user,
          machine,
          limits: channel.uploads,
          rpc: request,
          chunk: async (id, s, offset, body) => {
            const controller = new AbortController()
            const abort = () => controller.abort()
            if (signal.aborted) abort()
            else signal.addEventListener("abort", abort)
            const timer = setTimeout(abort, 35000)
            try {
              return await fetch(
                "/api/v1/endpoints/" + machine + "/proxy/uploads/" + id,
                {
                  method: "PUT",
                  body,
                  redirect: "error",
                  credentials: "omit",
                  cache: "no-store",
                  signal: controller.signal,
                  headers: {
                    Authorization: "Bearer " + ticket,
                    "Content-Type": "application/octet-stream",
                    "Upload-Session-ID": s,
                    "Upload-Offset": String(offset),
                  },
                }
              )
            } finally {
              clearTimeout(timer)
              signal.removeEventListener("abort", abort)
            }
          },
        },
        sessionId,
        file,
        progress
      )
    },
    request(method, params, readSignal) {
      // 编辑控件需要完整的偏好、必选库归属和工具快照；摘要不可冒充这些数据。
      // 只在主动核对/修改时开短流。操作结果未知时不在主通道重放。
      if (details && (method === "_monkeyai/session/resources" || method === "_monkeyai/session/resources/set")) {
        if (readSignal?.aborted) return Promise.reject(readSignal.reason)
        return details().then(call => {
          signal.throwIfAborted()
          readSignal?.throwIfAborted()
          if (!call) throw new Error("无法连接设备资源通道，请刷新后重试。")
          return call(method, params ?? {}, readSignal ?? signal)
        })
      }
      if (channel.resourceViews && method === "session/new" && isRecord(params?._meta) && Array.isArray(params._meta.resourceChanges)) {
        // 新会话先清设备默认选择，再添加已核验的个人选择。省略仍是继承，必选项由设备合并。
        const changes: unknown[] = []
        for (const change of params._meta.resourceChanges) {
          if (!isRecord(change) || change.kind !== "knowledge_selection") { changes.push(change); continue }
          const ids = knowledgeIds(change.ids)
          if (!ids) return Promise.reject(new Error("知识库选择无效，请重新核对。"))
          changes.push({ kind: "knowledge_patch", clear: true })
          if (ids.length) changes.push({ kind: "knowledge_patch", add: ids })
        }
        params = { ...params, _meta: { ...params._meta, resourceChanges: changes } }
      }
      // 排队消息按输入时的时区创建计划，不沿用长连接握手时的旧值。重用操作必须保留原摘要。
      if (method === "_monkeyai/session/queue" && channel.schedules?.options.fixedTimeZone &&
          (params?.action === "add" || params?.action === "update")) {
        const meta = params._meta ?? {}
        if (isRecord(meta) && (params.action === "update" || !Object.hasOwn(meta, "creatorTimeZone"))) {
          params = { ...params, _meta: { ...meta, creatorTimeZone: localScheduleZone() ?? "" } }
        }
      }
      return request(method, params, readSignal)
    },
    listen(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    async stateDetails(sessionId, readSignal) {
      const result = await readSession("_monkeyai/session/state/get", { sessionId }, readSignal)
      if (result?.sessionId !== sessionId || !Number.isSafeInteger(result.eventSeq) || !isRecord(result.state))
        throw new Error("设备返回的会话状态无效。")
      return { eventSeq: result.eventSeq as number, state: result.state }
    },
    queue(sessionId, readSignal, scheduled) {
      return readSession("_monkeyai/session/queue", {
        sessionId,
        action: "get",
      }, readSignal, scheduled)
    },
    async toolDetail(sessionId, toolCallId, readSignal) {
      const detail = await readDetail("_monkeyai/session/tool_output", {
        sessionId, toolCallId, _meta: { reading: "detail" },
      }, readSignal)
      if (typeof detail?.output !== "string") throw new Error("工具详情无效。")
      return { input: detail.input, output: detail.hasOutput === false ? undefined : detail.output }
    },
    async toolOutput(sessionId, toolCallId, readSignal) {
      // 聊天回执只需要完整输出，不读取工具输入或展开执行步骤。
      const result = await readDetail("_monkeyai/session/tool_output", { sessionId, toolCallId }, readSignal)
      readSignal.throwIfAborted()
      if (typeof result?.output !== "string" || result.hasOutput === false || result.outputTruncated === true)
        throw new Error("工具输出无效。")
      if (result.length !== undefined) {
        // 运行时按 Unicode 码点计数，不为长输出分配字符数组。
        let length = 0
        for (let i = 0; i < result.output.length; length++) i += result.output.codePointAt(i)! > 0xffff ? 2 : 1
        if (result.length !== length) throw new Error("工具输出不完整。")
      }
      return result.output
    },
    async history(sessionId, cursor, options = {}) {
      const { messageId, reading = cursor ? "page" : "tail" } = options
      // steps 只投影一条助手消息；按编号定位需要包含原始消息和上下文的完整历史页。
      const jump = reading === "jump" || reading === "result"
      const params = {
        sessionId,
        limit: reading === "result" || options.smallPage ? 4 : messageId && !jump ? 2 : 20,
        ...(!jump && { _meta: { reading: messageId ? "steps" : reading } }),
        ...(messageId ? { messageId } : cursor ? { cursor, direction: options.direction ?? "older" } : {}),
      }
      const page = messageId && !jump
        ? await readDetail("_monkeyai/session/messages", params, options.signal ?? signal)
        : await readSession("_monkeyai/session/messages", params, options.signal, jump)
      if (page?.session?.id !== sessionId)
        throw Object.assign(new Error("设备返回的会话与当前目标不符。"), { retryable: false })
      return page
    },
  }
  let ticketDeadline = 0
  let retryDelay = 1000
  function renew() {
    if (signal.aborted) return
    void issue(true).catch(error => {
      if (signal.aborted) return
      const remaining = ticketDeadline - Date.now()
      if (error instanceof DeviceConnectionError || remaining <= 0) return onError(error)
      renewal = setTimeout(renew, Math.min(remaining, retryDelay))
      retryDelay = Math.min(30_000, retryDelay * 2)
    })
  }
  async function issue(renewing = false) {
    if (renewing && Date.now() >= ticketDeadline) throw new DeviceConnectionError("设备连接已过期，请重新连接。")
    const next = await usableDeviceGrant(user)
    signal.throwIfAborted()
    if (!next?.canReadSessions) throw new DeviceConnectionError("需要重新授权才能连接。", true)
    if (grant.canControlSessions !== next.canControlSessions || grant.canManageResources !== next.canManageResources ||
      grant.canReadFiles !== next.canReadFiles || grant.canUploadFiles !== next.canUploadFiles) {
      if (!next.canControlSessions || !next.canManageResources) channel.configCache?.remove()
      throw new DeviceConnectionError("设备权限已变化，请重新连接。")
    }
    grant = next
    const remaining = ticketDeadline - Date.now()
    if (renewing && remaining <= 0) throw new DeviceConnectionError("设备连接已过期，请重新连接。")
    const request = new AbortController()
    const abort = () => request.abort()
    signal.addEventListener("abort", abort, { once: true })
    const timeout = renewing ? setTimeout(abort, Math.min(15_000, remaining)) : undefined
    const result = await connectionTicket(user, machine, grant, request.signal, renewing).finally(() => {
      clearTimeout(timeout)
      signal.removeEventListener("abort", abort)
    })
    if (!signal.aborted) {
      ticket = result.ticket
      ticketDeadline = Date.now() + result.expiresIn * 1000
      retryDelay = 1000
      const accessLeft = grant.expiresAt - Date.now()
      renewal = setTimeout(
        renew,
        Math.max(
          1000,
          Math.min(result.expiresIn * 800, accessLeft > 60_000 ? accessLeft - 60_000 : accessLeft)
        )
      )
    }
    return result.endpoint
  }
  void Promise.resolve()
    .then(async () => {
      if (signal.aborted) return
      const endpoint = await issue()
      if (signal.aborted) return
      const open = () => new WebSocket(endpoint.href, [
        "monkeyai.v1",
        "monkeyai.token." + ticket,
      ])
      const ws = open()
      socket = ws
      ws.onmessage = ({ data }) => {
        if (signal.aborted) return
        lastReceivedAt = Date.now()
        let msg
        try {
          msg = decodeFrame(ws, data, "chat")
        } catch {
          return fail("设备返回了无效的数据。", false, false)
        }
        if (msg?.jsonrpc !== "2.0") return
        if (typeof msg.method === "string") {
          if (msg.id != null) {
            if (channel.canWrite && interactions.receive(msg.id, msg.method, msg.params)) return
            // 只读连接、未识别或格式无效的请求一律不放行。
            ws.send(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32601, message: "Method not supported" },
              })
            )
            lastSentAt = Date.now()
          } else {
            if (msg.method === "_monkeyai/capabilities/changed") channel.design?.update(msg.params)
            if (channel.skillConfig) {
              if (msg.method === "_monkeyai/config/changed") configChanged(msg.params)
              else receiveDeviceSkills(channel, msg.method, msg.params)
            }
            // 计划变更属于设备而非单个会话，通知没有 sessionId。
            if (channel.schedules && msg.method === "_monkeyai/schedules/changed") {
              void scheduleNotices?.check()
              for (const fn of scheduleListeners) fn(msg.params?.sessionListChanged === true, msg.params?.fromWriter === true)
              return
            }
            if (channel.schedules && msg.method === "_monkeyai/schedules/finished") {
              scheduleNotices?.receive(msg.params)
              return
            }
            if (channel.schedules && msg.method === "_monkeyai/schedules/sessionReady") {
              const ready = scheduleSession(msg.params)
              if (ready && channel.schedules.canOpenSession(ready.session)) for (const fn of sessionReadyListeners) fn(ready)
              return
            }
            if (typeof msg.params?.sessionId !== "string") return
            if (msg.method === "_monkeyai/session/deleted") {
              scheduleNotices?.results.forgetSessions([msg.params.sessionId])
              channel.followUpInputs?.forgetSessions([msg.params.sessionId])
              interactions.forgetSessions([msg.params.sessionId])
            }
            if (msg.method === "_monkeyai/session/state") interactions.observeState(msg.params)
            if (msg.method === "_monkeyai/session/request_cancelled") interactions.cancel(msg.params)
            for (const fn of listeners)
              fn(msg.method, msg.params.sessionId, msg.params)
          }
          return
        }
        reply(ws, msg)
      }
      ws.onopen = () => {
        if (ws.protocol !== "monkeyai.v1")
          return fail("设备未协商受支持的连接协议。", false, false)
        void request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            _meta: {
              historyHTTP: true,
              creatorTimeZone: localScheduleZone(),
              queueHTTP: true,
              stateHTTP: true,
              ...(channel.skillConfig && { configHTTP: true, resourceViews: 1 }),
              messageSnapshots: true,
              historyRefresh: true,
              ...(channel.canWrite && { interactionReplies: true, interactionHTTP: true }),
            },
          },
          clientInfo: { name: "monkeyai-web", version: "0.0.1" },
        })
          .then((result) => {
            if (signal.aborted) return
            if (
              !result ||
              typeof result !== "object" ||
              !("protocolVersion" in result) ||
              result.protocolVersion !== 1
            )
              return fail("设备协议版本不兼容。", false, false)
            const folders = folderSupport(result)
            channel.canBrowseFolders =
              channel.canWrite &&
              grant.canReadFiles === true &&
              !!folders
            channel.canCreateFolders = channel.canBrowseFolders && grant.canUploadFiles === true && folders?.canCreate === true
            if (channel.canBrowseFolders && folders) channel.folderPageLimit = Number(folders.maxPageEntries)
            channel.quoteLimit = deviceQuoteLimit(result)
            channel.goalMode = supportsGoals(result)
            const caps = "agentCapabilities" in result && result.agentCapabilities
            const reads = isRecord(caps) && isRecord(caps._meta) && caps._meta.configReads
            configHTTP = !!channel.skillConfig && isRecord(reads) && reads.version === 1
            const links = isRecord(caps) && isRecord(caps._meta) && caps._meta.fileLinks
            if (channel.canWrite && grant.canReadFiles && isRecord(links) && links.version === 1 && Array.isArray(links.purposes) && links.purposes.includes("download")) {
              const download = async (sessionId: string, path: string, maxBytes: number | undefined, signal: AbortSignal) => {
                const parts = path.split("/")
                if (parts.some(p => !p || p === "." || p === "..") || /[\\\p{Cc}]/u.test(path) || /^[a-z]:/i.test(path)) throw new Error("请输入工作区内的相对文件路径。")
                const link = await request("_monkeyai/workspace/link", { sessionId, path, purpose: "download" }, signal)
                signal.throwIfAborted()
                if (!isRecord(link) || !isRecord(link.fileRef) || link.fileRef.userId !== user || link.fileRef.machineId !== machine || link.fileRef.sessionId !== sessionId || link.fileRef.path !== path || typeof link.url !== "string") throw new Error("文件下载凭据与当前会话不匹配。")
                const segments = new URL(link.url).pathname.split("/")
                const token = segments[segments.length - parts.length - 1]
                if (!/^fg1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(token)) throw new Error("设备返回了无效的文件凭据。")
                // 只提取签名凭据，绝不向设备回传的 URL 发送连接票据。
                const response = await fetch("/api/v1/endpoints/" + machine + "/proxy/files/" + token + "/" + parts.map(encodeURIComponent).join("/"), { signal, credentials: "omit", redirect: "error", cache: "no-store", headers: { Authorization: "Bearer " + ticket } })
                if (!response.ok) throw new Error(response.status === 404 ? "文件不存在或已移动。" : "下载失败（HTTP " + response.status + "）。")
                if (maxBytes === undefined) return response.blob()
                const reader = response.body?.getReader()
                if (!reader) throw new Error("文件内容不可用。")
                const chunks: ArrayBuffer[] = []
                let size = 0
                try {
                  if (Number(response.headers.get("Content-Length")) > maxBytes) throw new Error("文件过大，无法预览。")
                  for (;;) {
                    const { done, value } = await reader.read()
                    if (done) break
                    size += value.byteLength
                    if (size > maxBytes) throw new Error("文件过大，无法预览。")
                    chunks.push(value.slice().buffer)
                  }
                } catch (error) {
                  await reader.cancel().catch(() => {})
                  throw error
                } finally {
                  reader.releaseLock()
                }
                return new Blob(chunks)
              }
              channel.download = async (sessionId, path, maxBytes, caller) => {
                if (!caller) return download(sessionId, path, maxBytes, signal)
                signal.throwIfAborted()
                caller.throwIfAborted()
                const controller = new AbortController()
                const abort = () => controller.abort()
                signal.addEventListener("abort", abort)
                caller.addEventListener("abort", abort)
                try {
                  return await download(sessionId, path, maxBytes, controller.signal)
                } finally {
                  signal.removeEventListener("abort", abort)
                  caller.removeEventListener("abort", abort)
                }
              }
            }
            channel.uploads = uploadLimits(result)
            const meta = isRecord(caps) && caps._meta
            if (isRecord(meta) && meta.resourceViews !== undefined) {
              if (!configHTTP || meta.resourceViews !== 1 || !isRecord(meta.sessionReads) ||
                meta.sessionReads.version !== 1 || meta.sessionReads.state !== 1)
                return fail("设备资源协议版本不兼容。", false, false)
              channel.resourceViews = true
              details = resourceStream(false, signal, open, rpc, reply, disconnectPeer, decodeFrame)
            }
            const queries = isRecord(meta) && meta.sessionQueries
            if (isRecord(queries) && queries.version === 1 && typeof queries.maxPageSize === "number" &&
              Number.isSafeInteger(queries.maxPageSize) && queries.maxPageSize > 0)
              channel.sessionPageLimit = Math.min(30, queries.maxPageSize)
            if (channel.canWrite && isRecord(meta) && isRecord(meta.operations) && meta.operations.version === 1 &&
                Array.isArray(meta.operations.methods) && meta.operations.methods.includes("session/new")) {
              channel.chatFork = {
                user, machine, canReadFiles: grant.canReadFiles === true,
                tail: (sessionId, caller) => readSession("_monkeyai/session/messages", {
                  sessionId, limit: 1, _meta: { reading: "page" },
                }, caller),
              }
            }
            if (configHTTP && isRecord(meta) && isRecord(meta.sessionReads) && meta.sessionReads.version === 1 && meta.sessionReads.state === 1) {
              channel.defaultViews = {
                connect: defaultWriter(resourceStream(true, signal, open, rpc, reply, disconnectPeer, decodeFrame)),
                async read(check, caller) {
                  caller.throwIfAborted()
                  const controller = new AbortController()
                  const cancel = () => controller.abort()
                  const timer = setTimeout(cancel, 15_000)
                  caller.addEventListener("abort", cancel, { once: true })
                  try {
                    return await readDevice("config", "_monkeyai/config/get", {
                      section: "defaults", _meta: { resourceViews: 1 }, ...(check && { check }),
                    }, controller.signal)
                  } finally {
                    clearTimeout(timer)
                    caller.removeEventListener("abort", cancel)
                  }
                },
              }
            }
            channel.design = deviceDesign(channel, meta, grant.canReadFiles === true)
            if (channel.design) {
              const read = designReader(machine, () => ticket, signal)
              channel.styleWriter = designStyleWriter(channel, user, machine, () => ticket, signal)
              channel.readDesign = async (name, args, readSignal) => {
                if (!channel.design?.supports(name)) throw new Error("设计资源不可用")
                const result = await read(name, args, readSignal)
                if (!channel.design?.supports(name)) throw new Error("设计资源不可用")
                return result
              }
            }
            scheduleLimit = sessionReadLimit(meta)
            // 运行端会在授权不足时省略 schedules；读取通道或已声明的版本不兼容则不引导重新授权。
            channel.scheduleGrantMissing = !!scheduleLimit && isRecord(meta) &&
              (meta.schedules === undefined || supportsSchedules(meta)) && (!channel.canWrite || !grant.canReadFiles)
            // 会话工具目录只需要资源管理与会话读写，不以任务库的文件权限代替，也不另申请授权。
            if (grant.canReadSessions && channel.canWrite && channel.skillConfig && configHTTP && scheduleLimit &&
                isRecord(reads) && reads.resources === 1 && isRecord(meta) &&
                isRecord(meta.sessionReads) && meta.sessionReads.state === 1) {
              channel.scheduleConnector = scheduleConnectorReader((params, caller) =>
                readSession("_monkeyai/session/resources", params, caller))
            }
            if (grant.canReadSessions && supportsSessionReminders(meta)) {
              // 设备可能仍在遍历旧提醒文件。删除通知优先于在途列表，不要求来源聊天已在侧栏加载。
              const available = (id: string) => !signal.aborted && !interactions.deleted(id)
              channel.reminders = Object.assign(async (caller: AbortSignal) => {
                const data = readSessionReminders(await readSession("_monkeyai/session/reminders", {}, caller))
                return { ...data, items: data.items.filter(item => available(item.sessionId)) }
              }, { available })
            }
            if (channel.canWrite && grant.canReadFiles && supportsSchedules(meta)) {
              const options = scheduleOptions(meta.schedules)
              const operations = "operations" in meta && meta.operations
              channel.quickChatCreation = quickCreationSupported(operations)
              channel.quickChatAdd = queueOperationSupported(operations, "add")
              channel.scheduleSendNow = options.runFollowUp && queueOperationSupported(operations, "sendNow")
              const readConfig = channel.skillConfig
              const defaults = channel.defaultViews
              const modelSettings = readConfig ? scheduleModelSettings(user, signal, async (sync, caller, fresh) => {
                // 思考偏好写入不广播，写前和写后都不能接入旧的合并读取。
                if (fresh || sync) configRead = undefined
                const result = await readConfig(sync, caller, "model")
                if (sync) configRead = undefined
                return result
              }, request, defaults ? async (sync, caller, fresh) => {
                const library = deviceSkillLibrary(channel)
                const shared = !sync && !fresh && await library.sharedModels()
                if (shared) return shared
                caller.throwIfAborted()
                return library.loadModels(async () => {
                  const [rows, view] = await Promise.all([
                    accountModelDirectory(channel, sync, caller), defaults.read(undefined, caller),
                  ])
                  caller.throwIfAborted()
                  return compactModelDirectory(rows, view)
                }, fresh)
              } : undefined) : undefined
              scheduleNotices = scheduleNoticeFeed(signal, options.recoveredNotices
                ? () => request("_monkeyai/schedules/takeRecoveredNotices", {}) : undefined)
              let scopeRead: Promise<void> | undefined
              channel.schedules = {
                get scope() { return [location.origin, user, scheduleServer ?? "", machine] as const },
                get scopeReady() { return scheduleServer !== undefined },
                // 重连时先用不带旧聊天、运行或操作编号的只读请求确认实例。旧端明确省略 serverId 也算读取完毕。
                async ensureScope() {
                  signal.throwIfAborted()
                  if (scheduleServer !== undefined) return
                  return scopeRead ??= readSession("_monkeyai/schedules/list", {})
                    .then(() => {}).finally(() => { scopeRead = undefined })
                },
                options,
                onFinished: scheduleNotices.subscribe,
                results: scheduleNotices.results,
                // 普通历史分页只读存储中的偏好；打开会话资源则可能触发技能准备。不要保留消息正文。
                originResources: grant.canReadSessions && channel.skillConfig ? async (target, caller) => {
                  const page = await readSession("_monkeyai/session/messages", {
                    sessionId: target.id, limit: 1, _meta: { reading: "page" },
                  }, caller, true)
                  return readScheduleOrigin(page, target)
                } : undefined,
                modelSettings,
                async models(caller) {
                  caller.throwIfAborted()
                  if (modelSettings) return modelSettings.catalog(caller)
                  // 未授予资源管理时只读账号公开目录，不把首个模型当成设备默认值。
                  const models = await channel.models(caller)
                  caller.throwIfAborted()
                  return { models }
                },
                async list(caller) {
                  return readSchedulePlans(await readSession("_monkeyai/schedules/list", {}, caller))
                },
                async calendar({ start, end }, caller) {
                  if (meta.schedules.calendar !== true) throw new Error("schedule_calendar_unsupported")
                  const range = { start, end }
                  checkCalendarWindow(range)
                  return readScheduleCalendar(await readSession("_monkeyai/schedules/calendar", range, caller), range)
                },
                async preview(timing, caller) {
                  const requestedAt = Date.now()
                  return readSchedulePreview(await readSession("_monkeyai/schedules/preview", timing, caller), requestedAt)
                },
                async save(input) {
                  checkScheduleSave(input, meta.schedules)
                  checkScheduleAck(await request("_monkeyai/schedules/save", input))
                },
                async remove({ id, revision }) {
                  checkScheduleAck(await request("_monkeyai/schedules/remove", { id, revision }))
                },
                async run({ id, requestId }) {
                  const reply = await request("_monkeyai/schedules/run", { id, requestId })
                  const [run] = readScheduleRuns([reply], id)
                  if (!run.manual || run.id !== requestId) throw new Error("schedule_unconfirmed")
                  return run
                },
                async review(id) {
                  checkScheduleAck(await request("_monkeyai/schedules/review", { id }))
                },
                async removeRun({ plan, id }) {
                  checkScheduleAck(await request("_monkeyai/schedules/removeRun", { id: plan, run: id }))
                },
                onSessionReady(listener) {
                  sessionReadyListeners.add(listener)
                  return () => sessionReadyListeners.delete(listener)
                },
                // 会话删除不抹掉运行记录。新建聊天可能尚未进入目录，只排除已确认删除的目标。
                canOpenSession: id => !!id && !signal.aborted && !interactions.deleted(id),
                async runs(params, caller) {
                  return readScheduleRuns(await readSession("_monkeyai/schedules/runs", params, caller), params.id)
                },
                async attachmentPreviews(id, caller) {
                  return readAttachmentPreviews(await readSession("_monkeyai/schedules/attachmentPreviews", { id }, caller))
                },
                onChange(listener) {
                  scheduleListeners.add(listener)
                  return () => scheduleListeners.delete(listener)
                },
              }
            }
            if (channel.canWrite && grant.canReadFiles && isRecord(meta)) {
              channel.historyFiles = {
                userId: user, machineId: machine,
                references: !!channel.uploads && isRecord(meta.uploads) && meta.uploads.fileReferences === true,
                selections: meta.fileSelections === 1,
                annotations: isRecord(meta.browserAnnotations) && meta.browserAnnotations.version === 1,
                quoteAttachments: isRecord(meta.messageQuotes) && meta.messageQuotes.attachments === true,
              }
            }
            connected = true
            clearTimeout(timer)
            startHeartbeat(ws)
            update({ phase: "connected", detail: "已连接" }, channel)
          })
          .catch(onError)
      }
      // error 先触发时 fail 会主动清理连接，仍需保留随后 close 的诊断信息。
      const pendingReads = () => {
        const reads = { sessions: false, resources: false, config: fullConfigReads > 0 }
        let slowestRead: { category: string; elapsedMs: number } | undefined
        const now = Date.now()
        for (const { peer, category, started } of pending.values()) {
          if (peer !== ws) continue
          if (category === "sessions" || category === "resources") reads[category] = true
          if (!["sessions", "resources", "summary", "projects", "subscribe", "config"].includes(category)) continue
          const elapsedMs = Math.max(0, now - started)
          if (!slowestRead || elapsedMs > slowestRead.elapsedMs) slowestRead = { category, elapsedMs }
        }
        return { pendingReads: reads, ...(slowestRead && { slowestRead }) }
      }
      let errorReads: ReturnType<typeof pendingReads> | undefined
      ws.onerror = () => {
        if (signal.aborted) return
        errorReads = pendingReads()
        fail("无法打开设备通道，请检查设备状态和访问权限。")
      }
      ws.onclose = ({ code, wasClean }) => {
        if (signal.aborted && !errorReads) return
        const now = Date.now()
        console.warn("[ACP] 设备通道关闭", {
          code, wasClean, socketError: !!errorReads, connected, ...(errorReads ?? pendingReads()),
          closedAt: new Date(now).toISOString(),
          lastSentAgoMs: lastSentAt === undefined ? null : now - lastSentAt,
          lastReceivedAgoMs: lastReceivedAt === undefined ? null : now - lastReceivedAt,
        })
        fail(
          connected ? "与设备的连接已断开。" : "设备在握手完成前关闭了连接。"
        )
      }
    })
    .catch(onError)
  return stop
}

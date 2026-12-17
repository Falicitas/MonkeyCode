import { usableDeviceGrant, validMachineId, type DeviceGrant } from "./workspace-oauth.ts"
import { deviceQuoteLimit } from "./device-message-quotes.ts"
import { supportsGoals } from "./device-goal.ts"
import { receiveDeviceSkills } from "./device-skill-library.ts"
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
  if (
    prior &&
    response.status === 401 &&
    (
      await response
        .clone()
        .json()
        .catch(() => null)
    )?.error?.code === "connection_expired"
  ) {
    sessionStorage.removeItem(key)
    if (renewing) throw new DeviceConnectionError("设备连接已过期，请重新连接。")
    response = await request()
  }
  const body = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (response.status === 408 || response.status === 429 || response.status >= 500)
    throw new Error("暂时无法获取设备连接票据。")
  if (!response.ok)
    throw new DeviceConnectionError(
      body?.error?.message || "无法获取设备连接票据。",
      response.status === 401 || body?.error?.code === "permission_denied"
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
  interactions: Pick<ReturnType<typeof createDeviceInteractions>,
    "current" | "subscribe" | "reported" | "pendingKind" | "change" | "revision" | "applyList" | "watchSession">
  models(): Promise<ChatModel[]>
  readonly connectionSignal?: AbortSignal
  skillConfig?(sync?: boolean, readSignal?: AbortSignal, kind?: "skill" | "expert" | "rule" | "connector"): Promise<unknown>
  watchConfig?(listener: () => void): () => void
  skillContent?(id: string, readSignal: AbortSignal): Promise<string>
  canWrite: boolean
  goalMode?: boolean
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
  queue(sessionId: string, signal?: AbortSignal): Promise<unknown>
  stateDetails(sessionId: string, signal: AbortSignal): Promise<{ eventSeq: number; state: Record<string, unknown> }>
  canBrowseFolders: boolean
  download?(sessionId: string, path: string, maxBytes?: number): Promise<Blob>
  canCreateFolders: boolean
  request(method: string, params?: Record<string, unknown>, readSignal?: AbortSignal): Promise<unknown>
  history(sessionId: string, cursor?: string, options?: {
    reading?: "open" | "tail" | "page"
    messageId?: string
    signal?: AbortSignal
  }): Promise<unknown>
  toolDetail(sessionId: string, toolCallId: string, signal: AbortSignal): Promise<{ input?: unknown; output?: string }>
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
    caps._meta.directories.version === 1
  ) ? caps._meta.directories : undefined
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
  const configListeners = new Set<() => void>()
  let connected = false,
    seq = 0,
    ticket = ""
  let renewal: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >()
  const listeners = new Set<SessionListener>()
  const stop = () => {
    controller.abort()
    clearTimeout(timer)
    clearTimeout(renewal)
    listeners.clear()
    configListeners.clear()
    interactions.clear()
    for (const p of pending.values())
      p.reject(new Error("设备连接已中断，请先核对会话记录。"))
    pending.clear()
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
  }
  const fail = (detail: string, needsAuthorization = false) => {
    if (signal.aborted) return
    stop()
    update({ phase: "failed", detail, needsAuthorization })
  }
  const onError = (error: unknown) =>
    fail(
      error instanceof Error ? error.message : "设备连接失败。",
      error instanceof DeviceConnectionError && error.needsAuthorization
    )
  const timer = setTimeout(
    () => fail("设备未在规定时间内完成握手，请重试。"),
    20000
  )
  const request: DeviceChannel["request"] = (method, params = {}, readSignal) =>
    new Promise((resolve, reject) => {
      if (readSignal?.aborted) return reject(new DOMException("已取消读取。", "AbortError"))
      if (signal.aborted || socket?.readyState !== WebSocket.OPEN)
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
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }))
      } catch {
        pending.get(id)?.reject(new Error("请求未能送达设备。"))
        pending.delete(id)
      }
    })
  async function readDevice(route: "session" | "interaction" | "config", method: string, params: Record<string, unknown>, readSignal = signal) {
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
    )
    const body = await response.json().catch(() => null)
    readSignal.throwIfAborted()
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
    if (response.status === 403)
      throw new Error(route === "config" ? "未获准读取设备技能，请检查设备资源管理授权。" : "会话读取未获许可。请检查设备授权，以及服务端是否允许当前工作台来源。")
    if (route === "interaction" && ["interaction_not_found", "already_resolved"].includes(body?.error?.code))
      throw new Error(body.error.code)
    if (!response.ok || body?.error)
      throw new Error(body?.error?.message || (route === "config" ? "无法读取设备技能目录，请刷新后重试。" : route === "interaction" ? "未能读取交互请求。" : "无法读取会话消息。"))
    if (body?.target?.machineId !== machine || body.target.userId !== user)
      throw Object.assign(new Error("设备返回的会话与当前目标不符。"), { retryable: false })
    if (route === "session" && channel.historyFiles && typeof body.target.serverId === "string")
      channel.historyFiles.serverId = body.target.serverId
    return body.result
  }
  // 读取只属于当前视图：切换会话和底层通道关闭都应终止传输。
  async function readSession(method: string, params: Record<string, unknown>, caller?: AbortSignal) {
    signal.throwIfAborted()
    caller?.throwIfAborted()
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal.addEventListener("abort", abort, { once: true })
    caller?.addEventListener("abort", abort, { once: true })
    try {
      // 仅限只读请求。发送、编辑等操作不能因回执丢失而重放。
      for (let attempt = 0; ; attempt++) {
        try {
          return await readDevice("session", method, params, controller.signal)
        } catch (err) {
          if (!(err instanceof BusyRead) || attempt >= 3 || err.retryAfter > 30_000) throw err
          await retryAfter(controller.signal, Math.max(err.retryAfter, 1000 * 2 ** attempt))
        }
      }
    } finally {
      signal.removeEventListener("abort", abort)
      caller?.removeEventListener("abort", abort)
    }
  }
  const interactions = createDeviceInteractions({
    read: (reference, readSignal) => readDevice("interaction", "_monkeyai/session/interaction/get", reference, readSignal),
    request,
    reply(id, result) {
      if (signal.aborted || socket?.readyState !== WebSocket.OPEN) throw new Error("设备连接已中断。")
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }))
    },
  })
  const channel: DeviceChannel = {
    interactions,
    connectionSignal: signal,
    ...(grant.canManageResources && grant.canControlSessions ? {
      watchConfig(listener: () => void) {
        configListeners.add(listener)
        return () => { configListeners.delete(listener) }
      },
      async skillContent(id: string, readSignal: AbortSignal) {
        const method = "_monkeyai/resources/skills/content"
        const result = configHTTP ? await readDevice("config", method, { id }, readSignal) : await request(method, { id }, readSignal)
        if (!isRecord(result) || typeof result.content !== "string") throw new Error("未能读取技能正文。")
        return result.content
      },
      async skillConfig(sync = false, readSignal = signal, kind: "skill" | "expert" | "rule" | "connector" = "skill") {
        const readView = async (minimum: number) => {
          const view = await readDevice("config", "_monkeyai/config/get", {}, readSignal)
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
    async models() {
      const models: ChatModel[] = []
      for (let page = 1, seen = 0; ; page++) {
        const res = await fetch(
          "/api/v1/models?page=" + page + "&page_size=100",
          {
            headers: { Authorization: "Bearer " + grant.token },
            signal,
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
          }
        )
        if (!res.ok)
          throw new Error("无法读取账号模型目录（" + res.status + "）。")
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
        seen += data.models.length
        if (seen >= data.total_count) return models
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
    request,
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
    queue(sessionId, readSignal) {
      return readSession("_monkeyai/session/queue", {
        sessionId,
        action: "get",
      }, readSignal)
    },
    async toolDetail(sessionId, toolCallId, readSignal) {
      const detail = await readSession("_monkeyai/session/tool_output", {
        sessionId, toolCallId, _meta: { reading: "detail" },
      }, readSignal)
      if (typeof detail?.output !== "string") throw new Error("工具详情无效。")
      return { input: detail.input, output: detail.hasOutput === false ? undefined : detail.output }
    },
    async history(sessionId, cursor, options = {}) {
      const { messageId, reading = cursor ? "page" : "tail" } = options
      const page = await readSession("_monkeyai/session/messages", {
        sessionId,
        limit: messageId ? 2 : 20,
        _meta: { reading: messageId ? "steps" : reading },
        ...(messageId ? { messageId } : cursor ? { cursor, direction: "older" } : {}),
      }, options.signal)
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
      const ws = new WebSocket(endpoint.href, [
        "monkeyai.v1",
        "monkeyai.token." + ticket,
      ])
      socket = ws
      ws.onmessage = ({ data }) => {
        if (signal.aborted) return
        let msg
        try {
          msg = JSON.parse(data)
        } catch {
          return fail("设备返回了无效的数据。")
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
          } else {
            if (channel.skillConfig) receiveDeviceSkills(channel, msg.method, msg.params)
            if (msg.method === "_monkeyai/config/changed") for (const notify of configListeners) notify()
            if (typeof msg.params?.sessionId !== "string") return
            if (msg.method === "_monkeyai/session/state") interactions.observeState(msg.params)
            if (msg.method === "_monkeyai/session/request_cancelled") interactions.cancel(msg.params)
            for (const fn of listeners)
              fn(msg.method, msg.params.sessionId, msg.params)
          }
          return
        }
        const p = pending.get(msg.id)
        if (!p) return
        pending.delete(msg.id)
        if (msg.error)
          p.reject(
            Object.assign(
              new Error(
                msg.error.data?.reason || msg.error.message || "设备请求失败。"
              ),
              { code: msg.error.code }
            )
          )
        else p.resolve(msg.result)
      }
      ws.onopen = () => {
        if (ws.protocol !== "monkeyai.v1")
          return fail("设备未协商受支持的连接协议。")
        void request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            _meta: {
              historyHTTP: true,
              queueHTTP: true,
              stateHTTP: true,
              ...(channel.skillConfig && { configHTTP: true }),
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
              return fail("设备协议版本不兼容。")
            const folders = folderSupport(result)
            channel.canBrowseFolders =
              channel.canWrite &&
              grant.canReadFiles === true &&
              !!folders
            channel.canCreateFolders = channel.canBrowseFolders && grant.canUploadFiles === true && folders?.canCreate === true
            channel.quoteLimit = deviceQuoteLimit(result)
            channel.goalMode = supportsGoals(result)
            const caps = "agentCapabilities" in result && result.agentCapabilities
            const reads = isRecord(caps) && isRecord(caps._meta) && caps._meta.configReads
            configHTTP = !!channel.skillConfig && isRecord(reads) && reads.version === 1
            const links = isRecord(caps) && isRecord(caps._meta) && caps._meta.fileLinks
            if (channel.canWrite && grant.canReadFiles && isRecord(links) && links.version === 1 && Array.isArray(links.purposes) && links.purposes.includes("download")) {
              channel.download = async (sessionId, path, maxBytes) => {
                const parts = path.split("/")
                if (parts.some(p => !p || p === "." || p === "..") || /[\\\p{Cc}]/u.test(path) || /^[a-z]:/i.test(path)) throw new Error("请输入工作区内的相对文件路径。")
                const link = await request("_monkeyai/workspace/link", { sessionId, path, purpose: "download" })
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
            }
            channel.uploads = uploadLimits(result)
            const meta = isRecord(caps) && caps._meta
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
            update({ phase: "connected", detail: "已连接" }, channel)
          })
          .catch(onError)
      }
      ws.onerror = () => fail("无法打开设备通道，请检查设备状态和访问权限。")
      ws.onclose = () =>
        fail(
          connected ? "与设备的连接已断开。" : "设备在握手完成前关闭了连接。"
        )
    })
    .catch(onError)
  return stop
}

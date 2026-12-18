import { designId } from "./device-experts.ts"
import { isRecord } from "./device-models.ts"

// 查询与临时选区共用设备的 UI 会话；持久写入独立走操作回执。
type ReadTool = "design_catalog" | "design_catalog_detail" | "design_resource_media" | "design_state" | "canvas_get" | "canvas_select"
type Session = { id: string; version: string }
const limit = 8 * 1024 * 1024

// 设计 UI 端点用 SSE 传送每次调用的进度和最终回执；只取本次请求的结果。
export async function readDesignReply(response: Response, id: string, maxBytes = limit) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("设计服务无响应")
  const stream = response.headers.get("content-type")?.includes("text/event-stream")
  const decoder = new TextDecoder()
  let bytes = 0, buffer = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      bytes += value?.byteLength ?? 0
      if (bytes > maxBytes) throw new Error("设计资源过大")
      buffer += decoder.decode(value, { stream: !done })
      const messages = stream ? buffer.split(/\r?\n\r?\n/) : [buffer]
      if (!done) buffer = messages.pop() ?? ""
      for (const message of messages) {
        const data = stream ? message.split(/\r?\n/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5)).join("\n").trim() : message
        if (!data) continue
        const reply: unknown = JSON.parse(data)
        if (!isRecord(reply) || reply.jsonrpc !== "2.0" || reply.id !== id) continue
        if (reply.error || !isRecord(reply.result)) throw new Error("设计服务请求失败")
        return reply.result
      }
      if (done) throw new Error("未收到设计服务回执")
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export function designReader(machine: string, ticket: () => string, connection: AbortSignal) {
  const url = "/api/v1/endpoints/" + machine + "/proxy/cap/" + designId + "/mcp"
  let opening: Promise<Session> | undefined
  async function post(method: string, params: Record<string, unknown>, session?: Session, signal?: AbortSignal) {
    connection.throwIfAborted()
    signal?.throwIfAborted()
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = setTimeout(abort, 30000)
    connection.addEventListener("abort", abort)
    signal?.addEventListener("abort", abort)
    try {
      const id = method === "notifications/initialized" ? undefined : crypto.randomUUID()
      const response = await fetch(url, {
        method: "POST", credentials: "omit", redirect: "error", cache: "no-store", signal: controller.signal,
        headers: {
          Authorization: "Bearer " + ticket(), Accept: "application/json, text/event-stream", "Content-Type": "application/json",
          ...(session && { "Mcp-Session-Id": session.id, "MCP-Protocol-Version": session.version }),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      })
      if (!response.ok) {
        if (response.status === 404 && session) opening = undefined
        throw new Error("设计服务不可用")
      }
      const result = id ? await readDesignReply(response, id) : {}
      controller.signal.throwIfAborted()
      return { result, sessionId: response.headers.get("Mcp-Session-Id") }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      connection.removeEventListener("abort", abort)
    }
  }
  async function open() {
    const { result, sessionId } = await post("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "monkeyai-web", version: "1" },
    })
    if (!sessionId || typeof result.protocolVersion !== "string") throw new Error("设计服务连接失败")
    const session = { id: sessionId, version: result.protocolVersion }
    await post("notifications/initialized", {}, session)
    return session
  }
  return async (name: ReadTool, args: Record<string, unknown>, signal: AbortSignal) => {
    signal.throwIfAborted()
    const session = await (opening ??= open().catch(error => { opening = undefined; throw error }))
    const { result } = await post("tools/call", { name, arguments: args }, session, signal)
    if (result.isError || !isRecord(result.structuredContent) || !isRecord(result.structuredContent.result))
      throw new Error("设计资源读取失败")
    return result.structuredContent.result
  }
}

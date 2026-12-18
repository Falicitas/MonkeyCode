import { isRecord } from "./device-models.ts"

export type DefaultChange = { kind: "resource"; id: string; enabled: boolean }
export type DefaultWriter = (change: DefaultChange, signal: AbortSignal) => Promise<unknown>
export type DefaultViews = {
  connect(): Promise<DefaultWriter | undefined>
  read(check: ReturnType<typeof defaultCheck> | undefined, signal: AbortSignal): Promise<unknown>
}

export function defaultCheck(resource: string) {
  const [type, ...path] = resource.split("/")
  const account = path[0] === "server"
  return {
    kind: type === "mcp" ? "connector" : type,
    refs: [{ origin: account ? "account" : "local", id: (account ? path.slice(1) : path).join("/") }],
  }
}

export function checkedDefault(value: unknown, check: ReturnType<typeof defaultCheck>) {
  const result = isRecord(value) && value.status === "ready" && !value.sessionId && value.checked
  if (!isRecord(result) || result.kind !== check.kind || !Array.isArray(result.items) || result.items.length !== 1) return
  const item = result.items[0], ref = check.refs[0]
  // 目录不可见时返回 null，绝不能当成已关闭。
  if (isRecord(item) && item.origin === ref.origin && item.id === ref.id && item.locked === false &&
    typeof item.selected === "boolean") return item.selected
}

export function defaultReceipt(value: unknown, expected: DefaultChange) {
  if (!isRecord(value) || value.resourceViews !== 1 || typeof value.viewRevision !== "number" ||
    !Number.isSafeInteger(value.viewRevision) || value.viewRevision <= 0) return
  const { change } = value
  if (isRecord(change) && change.kind === expected.kind && change.id === expected.id && change.enabled === expected.enabled)
    return value.viewRevision
}

// 摘要超限时 items 是空数组，但 complete 为 false，不能据此把整个分区关掉。
export function selectedDefaults(value: unknown, kind: "skill" | "connector" | "rule" | "kb") {
  if (!isRecord(value) || value.status !== "ready" || value.sessionId || !isRecord(value.selection)) return
  const section = value.selection[kind]
  if (!isRecord(section) || section.complete !== true || !Array.isArray(section.items) || section.count !== section.items.length) return
  const ids = new Set<string>()
  for (const item of section.items) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id || item.id.length > 256 ||
      !["local", "account", "builtin"].includes(String(item.origin))) return
    const id = item.origin === "account" ? "server/" + item.id : item.id
    ids.add((kind === "connector" ? "mcp" : kind) + "/" + id)
  }
  if (ids.size === section.count) return ids
}

// 资源格式在 ACP 握手时固定。偏好写入只使用独立的短时流，不改变聊天连接上的
// 会话选择、知识库、观察者和交互请求格式，也不额外申请或保存连接票据。
export function defaultWriter(
  signal: AbortSignal,
  open: () => WebSocket,
  rpc: (ws: WebSocket, method: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  reply: (ws: WebSocket, message: Record<string, unknown>) => void,
  reject: (ws: WebSocket) => void,
) {
  let connection: Promise<DefaultWriter | undefined> | undefined
  let unsupported = false
  function start(ws: WebSocket) {
    let timer: ReturnType<typeof setTimeout>, busy = 0
    const closed = new AbortController()
    const ready = new Promise<DefaultWriter | undefined>((resolve) => {
      function close() {
        if (closed.signal.aborted) return
        clearTimeout(timer)
        signal.removeEventListener("abort", close)
        connection = undefined
        closed.abort()
        reject(ws)
        if (ws.readyState < WebSocket.CLOSING) ws.close()
        // 仅握手未完成可以走兼容路径。已经发出的修改由原请求独立结算，绝不重放。
        resolve(undefined)
      }
      const idle = () => { if (!busy && !closed.signal.aborted) timer = setTimeout(close, 45_000) }
      signal.addEventListener("abort", close, { once: true })
      timer = setTimeout(close, 5_000)
      ws.onerror = ws.onclose = close
      ws.onmessage = ({ data }) => {
        if (closed.signal.aborted) return
        try {
          const message = JSON.parse(data)
          if (message?.jsonrpc !== "2.0") return
          if (typeof message.method !== "string") reply(ws, message)
          else if (message.id != null) ws.send(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not supported" } }))
        } catch { close() }
      }
      ws.onopen = async () => {
        if (closed.signal.aborted || ws.protocol !== "monkeyai.v1") return close()
        try {
          const init = await rpc(ws, "initialize", {
            protocolVersion: 1,
            clientCapabilities: { _meta: { historyHTTP: true, stateHTTP: true, configHTTP: true, resourceViews: 1 } },
            clientInfo: { name: "monkeyai-web", version: "0.0.1" },
          }, closed.signal)
          if (closed.signal.aborted) return
          const meta = isRecord(init) && init.protocolVersion === 1 && isRecord(init.agentCapabilities) && init.agentCapabilities._meta
          if (!isRecord(meta) || meta.resourceViews !== 1 || !isRecord(meta.configReads) || meta.configReads.version !== 1 ||
            !isRecord(meta.sessionReads) || meta.sessionReads.version !== 1 || meta.sessionReads.state !== 1) {
            unsupported = true
            return close()
          }
          clearTimeout(timer)
          idle()
          resolve(async (change, caller) => {
            clearTimeout(timer)
            busy++
            try {
              return await rpc(ws, "_monkeyai/resources/preferences/change", { change }, caller)
            } finally { busy--; idle() }
          })
        } catch { close() }
      }
    })
    return ready
  }
  return async () => {
    if (signal.aborted || unsupported) return
    try { return connection ??= start(open()) } catch { return undefined }
  }
}

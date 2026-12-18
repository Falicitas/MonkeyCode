import type { Message } from "./device-workspace"
import { isRecord } from "./device-models.ts"

const writes = new Set([
  "canvas_create_html", "canvas_create_text", "canvas_create_image", "canvas_create_video",
  "canvas_add_artifact_asset", "canvas_commit_html", "canvas_compose_media_project",
  "canvas_create_layer_group", "canvas_group_story_assets", "canvas_update_node", "canvas_delete_node",
])
const media = new Set(["media_generate_image", "media_edit_image", "media_generate_video"])
export type CanvasCall = { id: string; name: string; status: string; input?: unknown }
export type CanvasActivity = {
  turn: string
  direct: boolean
  targets: string[]
  html: string[]
  editing: string[]
  signature: string
}

// 只用于识别当前画布目录，不读取文件，也不把工具路径用作下载地址。
function artworkId(input: string, cwd: string, canvas: string) {
  let path = input.replaceAll("\\", "/")
  if (path.startsWith("file:")) {
    try {
      const uri = new URL(path)
      if (uri.host) return
      path = decodeURIComponent(uri.pathname).replace(/^\/([a-z]:\/)/i, "$1")
    } catch { return }
  }
  const root = cwd.replaceAll("\\", "/").replace(/\/+$/, "")
  if (/^(\/|[a-z]:\/)/i.test(path)) {
    const windows = /^[a-z]:/i.test(root)
    if ((!root && cwd !== "/") || !(windows ? path.toLowerCase().startsWith(root.toLowerCase() + "/") : path.startsWith(root + "/"))) return
    path = path.slice(root.length + 1)
  }
  const parts = path.split("/").filter(segment => segment && segment !== ".")
  if (parts.includes("..") || parts.length < 6 || parts.slice(0, 4).join("/") !== ".monkeyai/design/" + canvas + "/artifacts") return
  return parts[4]
}

export function canvasActivity(messages: Message[], execution: string | undefined, cwd: string, canvas: string): CanvasActivity | undefined {
  const last = messages.findLastIndex(m => m.role === "user")
  const turn = messages[last]?.id ?? execution
  if (!turn || !canvas) return
  const calls = new Map<string, CanvasCall>()
  for (let i = last + 1; i < messages.length; i++) {
    for (const part of messages[i].parts) {
      if (part.type !== "tool_call") continue
      calls.set(part.id, part)
      for (const child of part.childCalls ?? []) if (!calls.has(child.id)) calls.set(child.id, child)
    }
  }
  const targets = new Set<string>(), html = new Set<string>(), editing = new Set<string>()
  const signals: string[][] = []
  let direct = false
  for (const call of calls.values()) {
    if (call.status !== "in_progress" && call.status !== "completed") continue
    const name = call.name.split("__").at(-1)!
    const args = isRecord(call.input) ? call.input : {}
    if (writes.has(name) || (name === "canvas_production" && typeof args.action === "string" && args.action && args.action !== "read") ||
      (name === "canvas_capture_preview" && Array.isArray(args.include_node_ids) && args.include_node_ids.length)) {
      direct = true
    } else if (media.has(name) && typeof args.anchor_node_id === "string" && args.anchor_node_id) {
      targets.add(args.anchor_node_id)
    } else {
      const paths: string[] = []
      if ((name === "Write" || name === "Edit") && typeof args.file_path === "string") paths.push(args.file_path)
      if (name === "apply_patch") {
        const patch = typeof call.input === "string" ? call.input : typeof args.patch === "string" ? args.patch : ""
        for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.push(match[1])
      }
      const ids = paths.map(path => artworkId(path, cwd, canvas)).filter((id): id is string => !!id)
      if (!ids.length) continue
      for (const id of ids) {
        html.add(id)
        if (call.status === "in_progress") editing.add(id)
      }
    }
    signals.push([call.id, call.status])
  }
  return { turn, direct, targets: [...targets], html: [...html], editing: [...editing],
    signature: JSON.stringify([turn, signals, [...targets], [...html], [...editing]]) }
}

export function matchesCanvas(activity: CanvasActivity, nodes: { id: string; type: string }[]) {
  return activity.direct || nodes.some(node => activity.targets.includes(node.id) || (node.type === "html" && activity.html.includes(node.id)))
}

export function canvasRevealTarget(open: boolean, filesOpen: boolean, narrow: boolean) {
  if (open) return "keep"
  return filesOpen || narrow ? "notice" : "panel"
}

// 只对实际观察到运行中的轮次自动展开一次。迟到的完成事件仍能命中，但旧会话回放不会展开。
export function canvasRevealTracker() {
  const turns = new Map<string, { turn: string; handled: boolean }>()
  return {
    observe(key: string, turn: string, running: boolean) {
      if (running && turns.get(key)?.turn !== turn) turns.set(key, { turn, handled: false })
      const tracked = turns.get(key)
      return tracked?.turn === turn && !tracked.handled
    },
    consume(key: string, turn?: string) {
      const tracked = turns.get(key)
      if (!tracked || tracked.handled || (turn && turn !== tracked.turn)) return false
      tracked.handled = true
      return true
    },
  }
}

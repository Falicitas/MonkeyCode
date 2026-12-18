import type { DeviceChannel } from "./device-connection.ts"
import { isRecord } from "./device-models.ts"
import type { DeviceSchedules } from "./device-schedules.ts"
import type { Project } from "./device-workspace.ts"

type Mention = { start: number; end: number; query: string }
type Entry = { path: string; kind: "file" | "directory" }
export type MentionResult = { entries: Entry[]; partialCount?: number }

// 任务还没有执行会话，只能在本次连接列出的项目内搜索，不能借用当前聊天的目录。
export function scheduleMentionSource(device?: DeviceChannel, source?: DeviceSchedules, project?: Project) {
  if (!source || device?.schedules !== source || device.connectionSignal?.aborted || !project?.cwd.trim() || project.missing) return
  return { device, cwd: project.cwd }
}

export function scheduleMentionQuery(text: string, caret: number, end = caret): Mention | null {
  if (caret !== end || caret < 0 || caret > text.length) return null
  const head = text.slice(0, caret)
  const plain = /(^|\s)@([^\s"@]*)$/u.exec(head)
  const token = plain ?? /(^|\s)@"([^"\n]*)$/u.exec(head)
  if (!token) return null
  const closingQuote = !plain && text[caret] === '"'
  if (caret < text.length && !closingQuote && !/\s/u.test(text[caret])) return null
  return { start: token.index + token[1].length, end: closingQuote ? caret + 1 : caret, query: token[2] }
}

export function beginScheduleMention(text: string, caret: number) {
  const at = Math.max(0, Math.min(caret, text.length))
  if (scheduleMentionQuery(text, at)) return { text, caret: at }
  const before = text.slice(0, at), rest = text.slice(at)
  const head = before + (before && !/\s$/u.test(before) ? " @" : "@")
  return { text: head + (rest && !/^\s/u.test(rest) ? " " : "") + rest, caret: head.length }
}

export function completeScheduleMention(text: string, token: Mention, entry: Entry) {
  const rest = text.slice(token.end)
  const directory = entry.kind === "directory"
  const quoted = /[\s@]/u.test(entry.path)
  const head = text.slice(0, token.start) + (quoted ? '@"' : "@") + entry.path + (directory ? "/" : "")
  const value = head + (quoted ? '"' : "")
  // 目录的光标留在闭引号内，下一次查询继续深入这个目录。
  if (directory) return { text: value + rest, caret: head.length }
  return { text: value + (/^\s/u.test(rest) ? rest : " " + rest), caret: value.length + 1 }
}

function readMentions(data: unknown): MentionResult {
  if (!isRecord(data) || !Array.isArray(data.entries)) throw new Error("invalid_search_result")
  const entries: Entry[] = []
  for (const item of data.entries) {
    if (!isRecord(item) || (item.kind !== "file" && item.kind !== "directory")) continue
    const { path, kind } = item
    if (typeof path !== "string" || /^[a-z]:/i.test(path) || /["\\\p{Cc}]/u.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) continue
    entries.push({ path, kind })
  }
  const partialCount = data.truncated === true && typeof data.indexed === "number" && Number.isSafeInteger(data.indexed) && data.indexed >= 0
    ? data.indexed : undefined
  return { entries, partialCount }
}

// 缓存只属于一次浮层。每次换词先取消上一次的定时器和请求，包括设备不响应取消的情况。
export function scheduleMentionSearch(device: DeviceChannel, cwd: string) {
  const cache = new Map<string, MentionResult>()
  return (query: string, update: (result: MentionResult | null) => void) => {
    const cached = cache.get(query)
    if (device.connectionSignal?.aborted) return
    if (cached) return update(cached)
    if (query.includes("\0") || Array.from(query.trim()).length > 256) return update({ entries: [] })
    const controller = new AbortController()
    const live = () => !controller.signal.aborted && !device.connectionSignal?.aborted
    const timer = setTimeout(async () => {
      if (!live()) return
      try {
        const data = await device.request("_monkeyai/workspace/search", { cwd, query }, controller.signal)
        if (!live()) return
        const result = readMentions(data)
        cache.set(query, result)
        update(result)
      } catch {
        if (live()) update(null)
      }
    }, 100)
    return () => { clearTimeout(timer); controller.abort() }
  }
}

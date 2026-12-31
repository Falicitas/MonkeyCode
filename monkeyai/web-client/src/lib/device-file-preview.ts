import type { DeviceChannel } from "./device-connection"

const MiB = 1024 * 1024
const media = new Map(Object.entries({
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml", ico: "image/x-icon",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", aac: "audio/aac",
  pdf: "application/pdf",
}))

export type FilePreview =
  | { kind: "text" | "markdown" | "html"; content: string }
  | { kind: "image" | "pdf" | "video" | "audio"; blob: Blob }
  | { kind: "unavailable" }

const mediaType = (path: string) => media.get(/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "")

export async function previewUrl(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted()
  // SVG 不发放同源 blob 文档地址；只允许在图片上下文中显示。
  if (blob.type === "image/svg+xml") {
    const svg = await blob.text()
    signal.throwIfAborted()
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)
  }
  const url = URL.createObjectURL(blob)
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true })
  return url
}

// 每次打开 Markdown 独享一个队列。相同路径共享请求和 URL，不跨文档或会话缓存。
export function markdownImages(download: NonNullable<DeviceChannel["download"]>, session: string, signal: AbortSignal) {
  const requests = new Map<string, Promise<string | undefined>>()
  const queue: { path: string; type: string; resolve: (url: string | undefined) => void }[] = []
  const maxAsset = 8 * MiB
  let remaining = 24 * MiB
  let active = 0

  async function load(path: string, type: string, limit: number) {
    const file = await download(session, path, limit, signal)
    if (file.size > limit) return
    remaining += limit - file.size
    if (file.size) return previewUrl(file.slice(0, file.size, type), signal)
  }

  function pump() {
    // 为在途请求预留额度，最后不足一张时等所有在途读取结算。失败时无法确认已读字节，不退额度。
    while (queue.length && active < 3 && (!active || remaining >= maxAsset)) {
      const { path, type, resolve } = queue.shift()!
      if (!remaining) { resolve(undefined); continue }
      const limit = Math.min(maxAsset, remaining)
      remaining -= limit
      active++
      void load(path, type, limit).then(resolve, () => resolve(undefined)).finally(() => {
        active--
        pump()
      })
    }
  }
  signal.addEventListener("abort", () => {
    for (const entry of queue.splice(0)) entry.resolve(undefined)
    requests.clear()
  }, { once: true })

  return (path: string) => {
    const type = mediaType(path)
    if (signal.aborted || !type?.startsWith("image/")) return Promise.resolve(undefined)
    const existing = requests.get(path)
    if (existing) return existing
    const result = new Promise<string | undefined>(resolve => queue.push({ path, type, resolve }))
    requests.set(path, result)
    pump()
    return result
  }
}

// 文件选择器和消息引用都只接受设备给出的工作区路径。字节由限流的 HTTP 下载器读取，
// 不使用 workspace/read，避免将大文件或 base64 引入会话通道。
export async function readFilePreview(download: NonNullable<DeviceChannel["download"]>, session: string, path: string, signal: AbortSignal): Promise<FilePreview> {
  signal.throwIfAborted()
  if (/\.(?:bin|zip|gz|tar|rar|7z|bz2|xz|tgz|zst|exe|dmg|docx?|xlsx?|pptx?|od[stp]|ofd)$/i.test(path)) return { kind: "unavailable" }
  const type = mediaType(path)
  const limit = !type ? 2 * MiB : type.startsWith("image/") ? 12 * MiB : 64 * MiB
  const file = await download(session, path, limit, signal)
  signal.throwIfAborted()
  if (file.size > limit) return { kind: "unavailable" }
  if (type) {
    if (!file.size) return { kind: "unavailable" }
    if (type === "application/pdf" && await file.slice(0, 5).text() !== "%PDF-") return { kind: "unavailable" }
    signal.throwIfAborted()
    const kind = type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "pdf"
    return { kind, blob: file.slice(0, file.size, type) }
  }
  const bytes = await file.arrayBuffer()
  signal.throwIfAborted()
  let content: string
  try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes) }
  catch { return { kind: "unavailable" } }
  if (content.includes("\0")) return { kind: "unavailable" }
  // Markdown 还要在主线程解析、净化和渲染代码块。大文档保留完整源码，不进入富文本渲染。
  const markdown = /\.(?:md|markdown)$/i.test(path) && file.size <= 256 * 1024
  const kind = /\.html?$/i.test(path) ? "html" : markdown ? "markdown" : "text"
  return { kind, content }
}

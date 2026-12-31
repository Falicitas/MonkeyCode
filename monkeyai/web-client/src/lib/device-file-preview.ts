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

// 文件选择器和消息引用都只接受设备给出的工作区路径。字节由限流的 HTTP 下载器读取，
// 不使用 workspace/read，避免将大文件或 base64 引入会话通道。
export async function readFilePreview(download: NonNullable<DeviceChannel["download"]>, session: string, path: string, signal: AbortSignal): Promise<FilePreview> {
  signal.throwIfAborted()
  if (/\.(?:bin|zip|gz|tar|rar|7z|bz2|xz|tgz|zst|exe|dmg|docx?|xlsx?|pptx?|od[stp]|ofd)$/i.test(path)) return { kind: "unavailable" }
  const type = media.get(/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "")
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
  const kind = /\.html?$/i.test(path) ? "html" : /\.(?:md|markdown)$/i.test(path) ? "markdown" : "text"
  return { kind, content }
}

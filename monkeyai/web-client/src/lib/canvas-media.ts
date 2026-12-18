import type { CanvasItem } from "./device-canvas"
import type { DeviceChannel } from "./device-connection"

const formats = {
  image: { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp", gif: "gif", avif: "avif", bmp: "bmp", svg: "svg+xml" },
  video: { mp4: "mp4", m4v: "mp4", webm: "webm", mov: "quicktime", ogv: "ogg" },
  audio: { mp3: "mpeg", wav: "wav", ogg: "ogg", m4a: "mp4", flac: "flac", aac: "aac", opus: "ogg", webm: "webm" },
} as const

export function canvasMedia(item: CanvasItem) {
  if (item.empty || item.busy || item.draft) return
  const kind = item.type === "html" ? "image" : item.type
  if (kind !== "audio" && kind !== "video" && kind !== "image") return
  // 只使用设备生成的页面快照。图片原件和缩略图可能是不同的文件。
  const previewOnly = item.type === "html" || (item.type === "image" && !item.source)
  const path = previewOnly ? item.preview : item.source
  if (!path || !/^\.monkeyai\/design\/[a-z0-9_-]+\//i.test(path) || /[\\:\p{Cc}]/u.test(path) ||
    path.split("/").some(part => !part || part === "." || part === "..")) return
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase()
  const allowed: Record<string, string> = formats[kind]
  if (!ext || !Object.hasOwn(allowed, ext)) return
  const title = [...item.title.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "_").trim()].slice(0, 60).join("")
  const filename = (title.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[. ]+$/g, "") || "作品") + "." + ext
  return { kind, path, mime: kind + "/" + allowed[ext], filename, previewOnly } as const
}

export type CanvasMedia = NonNullable<ReturnType<typeof canvasMedia>>

export async function loadCanvasMedia(channel: DeviceChannel, session: string, media: CanvasMedia, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!channel.download || !session || !channel.design?.supports("canvas_get")) throw new Error("画布媒体不可用")
  const limit = (media.kind === "image" ? 32 : 128) * 1024 * 1024
  const blob = await channel.download(session, media.path, limit, signal)
  signal.throwIfAborted()
  channel.connectionSignal?.throwIfAborted()
  if (!blob.size || blob.size > limit) throw new Error("媒体无法预览")
  return blob.slice(0, blob.size, media.mime)
}

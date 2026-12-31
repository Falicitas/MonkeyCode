import type { CanvasItem } from "./device-canvas"
import type { DeviceChannel } from "./device-connection"

export type CanvasPage = CanvasItem & { type: "html"; source: string }
export type PageMarker = { page: number; total?: number }
const entry = /^\.monkeyai\/design\/[a-z0-9_-]+\/artifacts\/([a-z0-9_-]+)\/index\.html$/i

export function isCanvasPage(item: CanvasItem): item is CanvasPage {
  return item.type === "html" && !item.busy && !item.draft && !item.empty && !!item.source && entry.exec(item.source)?.[1] === item.id
}

export function pageMarker(html: string): PageMarker | undefined {
  const label = Number(/\bdata-label=["']0*(\d{1,3})\b/i.exec(html)?.[1])
  const tail = html.replace(/<[^<>]*>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ").slice(-240)
  const footer = [...tail.matchAll(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/g)].at(-1)
  const page = Number(footer?.[1]), total = Number(footer?.[2])
  const valid = page > 0 && total >= page
  if (label > 0) return { page: label, ...(valid && { total }) }
  if (valid) return { page, total }
}

const numbered = (item: CanvasPage) => Number.isSafeInteger(item.slideIndex) && item.slideIndex! > 0
export function orderedPages(items: CanvasItem[], deck: boolean, markers = new Map<string, PageMarker>()) {
  const pages = items.filter(isCanvasPage)
  if (!deck) return pages
  // 显式页序优先；旧模板的页脚按出现最多的总页数分组，给无页脚封面补缺号。
  const index = new Map<string, number>(), totals = new Map<number, number>()
  for (const page of pages) {
    if (numbered(page)) index.set(page.id, page.slideIndex!)
    const total = markers.get(page.id)?.total
    if (total) totals.set(total, (totals.get(total) ?? 0) + 1)
  }
  const total = [...totals].sort(([a, n], [b, m]) => m - n || b - a)[0]?.[0]
  const used = new Set(index.values())
  for (const page of pages) {
    const marker = markers.get(page.id)
    if (!marker || index.has(page.id) || used.has(marker.page) || (marker.total && marker.total !== total)) continue
    index.set(page.id, marker.page)
    used.add(marker.page)
  }
  const row = (p: CanvasPage) => Math.round(p.y / Math.max(1, p.height))
  const geometry = (a: CanvasPage, b: CanvasPage) => row(a) - row(b) || a.x - b.x || a.zIndex - b.zIndex
  if (markers.size) {
    let missing = 1
    for (const page of pages.filter(p => !index.has(p.id)).sort(geometry)) {
      while (used.has(missing)) missing++
      if (total && missing > total) break
      index.set(page.id, missing++)
    }
  }
  return pages.sort((a, b) => (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity) || geometry(a, b))
}

export function pageTarget(pages: CanvasPage[], chosen?: string, focused?: string) {
  return pages.find(p => p.id === chosen) ?? pages.find(p => p.id === focused) ?? (pages.length === 1 ? pages[0] : undefined)
}

export function reopenPage(pages: CanvasPage[], chosen?: string, previousFocus?: string, focused?: string) {
  const preferred = focused && focused !== previousFocus ? focused : chosen
  return pageTarget(pages, preferred, focused)?.id
}

export function pageTurn(key: string, deck: boolean) {
  if (key === "ArrowLeft" || key === "PageUp" || (deck && key === "ArrowUp")) return -1
  if (key === "ArrowRight" || key === "PageDown" || (deck && (key === "ArrowDown" || key === " "))) return 1
  return 0
}

export function pageFrame(page: CanvasPage, width: number, height: number, deck: boolean, mobile: boolean) {
  const w = deck ? page.contentWidth ?? page.width : mobile ? Math.min(width, 390) : width
  const h = deck ? page.contentHeight ?? page.height : height
  const scale = deck ? Math.min(width / w, height / h) : 1
  return { width: w, height: h, scale, left: (width - w * scale) / 2, top: (height - h * scale) / 2 }
}

const images: Record<string, string> = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg+xml", avif: "avif", bmp: "bmp", ico: "x-icon" }
// 文件授权仅供当前节点的作品目录，不能由页面指定工作区任意文件或其他页面。
export function pageImage(page: CanvasPage, reference: string) {
  if (!isCanvasPage(page)) return
  return documentImage(page.source, reference)
}

export function documentImage(source: string, reference: string) {
  if (!reference || reference.length > 2048) return
  let path: string
  try { path = decodeURIComponent(reference.split(/[?#]/, 1)[0]) } catch { return }
  if (/[\\:%?#\p{Cc}]/u.test(path) || path.split("/").some(part => !part || part === "..")) return
  const ext = /\.([a-z]+)$/i.exec(path)?.[1].toLowerCase()
  if (!ext || !Object.hasOwn(images, ext)) return
  const folder = source.slice(0, source.lastIndexOf("/") + 1)
  return { path: folder + path.split("/").filter(p => p !== ".").join("/"), mime: "image/" + images[ext] }
}

const maxPage = 2 * 1024 * 1024
export async function pageSource(channel: DeviceChannel, session: string, page: CanvasPage, signal: AbortSignal) {
  signal.throwIfAborted()
  channel.connectionSignal?.throwIfAborted()
  if (!session || !channel.download || !channel.design?.supports("canvas_get") || !isCanvasPage(page)) throw new Error("页面不可用")
  const file = await channel.download(session, page.source, maxPage, signal)
  if (!file.size || file.size > maxPage) throw new Error("页面内容不可用")
  const html = await file.text()
  signal.throwIfAborted()
  channel.connectionSignal?.throwIfAborted()
  return html
}

// 仅未编页的旧模板需要补读标记；限制并行读取，任何单页不可用都不阻塞其它页面。
export async function readPageMarkers(channel: DeviceChannel, session: string, pages: CanvasPage[], signal: AbortSignal) {
  const results = new Map<string, PageMarker>()
  const pending = pages.filter(page => !numbered(page))
  let cursor = 0
  async function worker() {
    while (cursor < pending.length) {
      signal.throwIfAborted()
      const page = pending[cursor++]
      try {
        const marker = pageMarker(await pageSource(channel, session, page, signal))
        if (marker) results.set(page.id, marker)
      } catch { signal.throwIfAborted(); channel.connectionSignal?.throwIfAborted() }
    }
  }
  await Promise.all([worker(), worker()])
  return results
}

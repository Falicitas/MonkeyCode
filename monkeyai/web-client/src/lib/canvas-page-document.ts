import DOMPurify from "dompurify"
import type { DeviceChannel } from "./device-connection"
import { documentImage, pageImage, pageSource, type CanvasPage } from "./canvas-pages.ts"

// iframe 不授予脚本、同源、表单或弹窗权限；文件通道的地址与授权不进入作品文档。
const policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; connect-src 'none'"
const maxAsset = 8 * 1024 * 1024
const maxTotal = 24 * 1024 * 1024
const cssToken = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\burl\(\s*(?:(["'])(.*?)\1|([^)'"\s][^)]*?))\s*\)/gi

export function mapPageCss(css: string, resolve: (ref: string) => string) {
  return css.replace(cssToken, (token, _quote, quoted, bare) => {
    const ref = quoted ?? bare
    if (ref === undefined || /^#[-\w]+$/.test(ref)) return token
    return 'url("' + resolve(ref.trim()) + '")'
  })
}

function dataUrl(file: Blob, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    const abort = () => reader.abort()
    signal.addEventListener("abort", abort, { once: true })
    reader.onloadend = () => {
      signal.removeEventListener("abort", abort)
      if (typeof reader.result === "string" && !signal.aborted) resolve(reader.result)
      else reject(new Error("图片读取失败"))
    }
    reader.readAsDataURL(file)
  })
}

export function pageDocument(body: string, deck: boolean) {
  const guard = deck ? "html,body{margin:0;overflow:hidden!important}" : "html,body{min-height:100%;height:auto!important;overflow:auto!important}"
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
    '"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{margin:0}' + guard + '</style></head><body>' + body + '</body></html>'
}

export async function loadPageDocument(channel: DeviceChannel, session: string, page: CanvasPage, deck: boolean, signal: AbortSignal) {
  const html = await pageSource(channel, session, page, signal)
  return safeDocument(channel, session, html, deck, signal, ref => pageImage(page, ref))
}

export function fileDocument(channel: DeviceChannel, session: string, path: string, html: string, signal: AbortSignal) {
  return safeDocument(channel, session, html, false, signal, ref => documentImage(path, ref))
}

async function safeDocument(channel: DeviceChannel, session: string, html: string, deck: boolean, signal: AbortSignal,
  image: (ref: string) => ReturnType<typeof documentImage>) {
  // 先在无浏览上下文的 template 文档内解析，避免清理前触发图片、框架或预加载请求。
  const inert = document.createElement("template").content.ownerDocument.createElement("div")
  inert.innerHTML = html
  if (!DOMPurify.isSupported) throw new Error("浏览器不支持安全预览")
  const cleaned = DOMPurify.sanitize(inert, {
    IN_PLACE: true, USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: ["base", "script", "noscript", "meta", "link", "iframe", "frame", "object", "embed", "portal", "template", "form", "foreignObject", "animate", "set"],
    FORBID_ATTR: ["href", "xlink:href", "srcset", "action", "formaction", "target", "ping", "autofocus", "srcdoc", "background", "autoplay", "contenteditable"],
  })
  if (cleaned !== inert) throw new Error("页面内容无法安全显示")
  const images = new Map<string, string>()
  const assets = new Map<string, { path: string; mime: string }>()
  const collect = (ref: string) => {
    const asset = image(ref)
    if (asset) assets.set(asset.path, asset)
    return ""
  }
  const hydrate = (resolve: (ref: string) => string, update: boolean) => {
    for (const el of inert.querySelectorAll("[src],[poster],style,[style]")) {
      for (const attr of ["src", "poster"]) {
        if (!el.hasAttribute(attr)) continue
        const value = (el.localName === "img" || attr === "poster") ? resolve(el.getAttribute(attr)!) : ""
        if (update) {
          if (value) el.setAttribute(attr, value)
          else el.removeAttribute(attr)
        }
      }
      if (el.localName === "style") {
        const css = mapPageCss(el.textContent ?? "", resolve)
        if (update) el.textContent = css
      }
      if (el.hasAttribute("style")) {
        const css = mapPageCss(el.getAttribute("style")!, resolve)
        if (update) el.setAttribute("style", css)
      }
    }
  }
  hydrate(collect, false)
  if (assets.size > 64) throw new Error("页面图片过多")
  const queue = [...assets.values()]
  let remaining = maxTotal
  async function readImages() {
    while (queue.length) {
      signal.throwIfAborted()
      const asset = queue.shift()!
      if (remaining <= 0 || !channel.download) throw new Error("页面图片超出预览限制")
      const limit = Math.min(maxAsset, remaining)
      const blob = await channel.download(session, asset.path, limit, signal)
      signal.throwIfAborted()
      channel.connectionSignal?.throwIfAborted()
      remaining -= blob.size
      if (!blob.size || blob.size > limit || remaining < 0) throw new Error("页面图片不可用")
      images.set(asset.path, await dataUrl(blob.slice(0, blob.size, asset.mime), signal))
    }
  }
  await Promise.all([readImages(), readImages(), readImages()])
  signal.throwIfAborted()
  channel.connectionSignal?.throwIfAborted()
  // 同一张图可能被重复引用，按展开后的体积再次限制。
  let budget = maxTotal * 2
  hydrate(ref => {
    if (/^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[a-z0-9+/=]+$/i.test(ref)) return ref
    const asset = image(ref)
    const value = asset && images.get(asset.path)
    if (!value) return ""
    budget -= value.length
    if (budget < 0) throw new Error("页面内容超出预览限制")
    return value
  }, true)
  return pageDocument(inert.innerHTML, deck)
}

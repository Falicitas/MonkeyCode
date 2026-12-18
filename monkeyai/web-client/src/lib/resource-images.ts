type ImageEntry = {
  resource: string
  controller: AbortController
  request: Promise<Blob>
  size?: number
  src?: string
  users: number
  expires: number
}

async function inlineWebp(path: string) {
  const prefix = "data:image/webp;base64,"
  if (!path.startsWith(prefix) || path.length > prefix.length + 4 * Math.ceil(2 * 1024 * 1024 / 3))
    throw new Error("图标不可用。")
  const bytes = Uint8Array.from(atob(path.slice(prefix.length)), char => char.charCodeAt(0))
  return new Blob([bytes], { type: "image/webp" })
}

// 图片只留在当前授权的内存中。菜单关闭不取消下载，重新悬停仍能等同一次请求。
export function resourceImages() {
  const entries = new Map<string, ImageEntry>()
  let bytes = 0

  function remove(key: string) {
    const entry = entries.get(key)
    if (!entry) return
    entries.delete(key)
    bytes -= entry.size ?? 0
    entry.controller.abort()
    if (entry.src && !entry.users) URL.revokeObjectURL(entry.src)
  }

  function has(resource: string, path: string) {
    const entry = entries.get(JSON.stringify([resource, path]))
    return !!entry?.src && entry.expires > Date.now()
  }

  function invalidate(resource: string) {
    for (const [key, entry] of entries) if (entry.resource === resource) remove(key)
  }

  async function read(resource: string, path: string, load: (signal: AbortSignal) => Promise<Blob>, caller?: AbortSignal) {
    caller?.throwIfAborted()
    // 设备目录与设置目录可能持有不同版本，不能按请求到达顺序判断新旧。
    const key = JSON.stringify([resource, path])
    let entry = entries.get(key)
    if (!entry || entry.expires <= Date.now()) {
      remove(key)
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
      const request = (path.startsWith("data:") ? inlineWebp(path) : load(signal)).then(blob => {
        signal.throwIfAborted()
        if (!blob.size || blob.size > 2 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(blob.type))
          throw new Error("图标不可用。")
        return blob
      })
      const expires = path.startsWith("data:") || /[?&]v=[^&]+/.test(path) ? Infinity : Date.now() + 300000
      entry = { resource, controller, request, expires, users: 0 }
    }
    entries.delete(key)
    entries.set(key, entry)
    const discard = () => { if (entries.get(key) === entry) remove(key) }
    try {
      const blob = await entry.request
      entry.controller.signal.throwIfAborted()
      if (!entry.src) {
        entry.src = URL.createObjectURL(blob)
        entry.size = blob.size
        bytes += blob.size
        // 以完成时为准放到队尾，避免迟到的下载在交给视图前就被回收。
        entries.delete(key)
        entries.set(key, entry)
        for (const [id, image] of entries) {
          if ((entries.size <= 128 && bytes <= 16 * 1024 * 1024) || id === key) break
          if (image.size !== undefined) remove(id)
        }
      }
      const src = entry.src
      if (caller && !caller.aborted) {
        entry.users++
        caller.addEventListener("abort", () => {
          if (--entry.users === 0 && entries.get(key) !== entry) URL.revokeObjectURL(src)
        }, { once: true })
      }
      return { src, blob, discard }
    } catch (error) {
      discard()
      throw error
    }
  }

  return { read, has, invalidate, clear() { for (const key of entries.keys()) remove(key) } }
}

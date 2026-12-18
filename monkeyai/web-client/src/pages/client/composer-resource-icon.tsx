import { useEffect, useRef, useState, type ReactNode } from "react"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import { resourceFirstPages } from "@/lib/resource-first-pages"
import type { ExpertClient } from "@/lib/workspace-experts"
import type { ConnectorClient } from "@/lib/workspace-connectors"

type Client = ExpertClient | ConnectorClient

export function ComposerResourceIcon({ client, id, path, className, children }: {
  client: Client
  id: string
  path: string
  className: string
  children: ReactNode
}) {
  const user = useAuth().user?.id
  const target = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<{
    user: string; client: Client; id: string; path: string; src: string; discard: () => void
  }>()
  useEffect(() => {
    let active = true
    const view = new AbortController()
    function load() {
      if (!active || !user) return
      const grant = restoreDeviceGrant(user)
      if (!grant) return
      resourceFirstPages(user, grant)
      const read = "avatar" in client
        ? client.avatar(id, view.signal, path)
        : client.icon({ id, icon_path: path, name: "", ownership_type: "" }, view.signal)
      read.then(result => {
        if (active) setImage({ user, client, id, path, src: result.url, discard: result.discard })
      }, () => { if (active) setImage(undefined) })
    }
    // 长目录只取滚动到的图标，避免不可见项在重开时挤掉首屏缓存。
    let observer: IntersectionObserver | undefined
    if (target.current && typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer?.disconnect()
        load()
      })
      observer.observe(target.current)
    } else load()
    return () => { active = false; view.abort(); observer?.disconnect() }
  }, [user, client, id, path])
  if (!image || image.user !== user || image.client !== client || image.id !== id || image.path !== path)
    return <span ref={target} className="grid size-full place-items-center">{children}</span>
  return <img key={image.src} src={image.src} alt="" draggable={false} className={className}
    onError={() => { image.discard(); setImage(undefined) }} />
}

import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react"

export function useComposerSkillPlacement(form: RefObject<HTMLFormElement | null>, open: boolean, expanded: boolean, mobile: boolean): CSSProperties {
  const [position, setPosition] = useState({ above: true, top: 0, height: 280 })
  useLayoutEffect(() => {
    const root = form.current, frame = root?.querySelector<HTMLElement>(".dw-frame")
    if (!open || !root || !frame) return
    const region = root.closest(".dw-home, .dw-main")
    const measure = () => {
      const base = root.getBoundingClientRect(), box = frame.getBoundingClientRect(), bounds = region?.getBoundingClientRect()
      const scale = root.offsetWidth ? base.width / root.offsetWidth || 1 : 1
      const viewport = window.visualViewport
      const header = mobile ? region?.querySelector(".dw-chat-header") : null
      const ceiling = Math.max(viewport?.offsetTop ?? 0, bounds?.top ?? 0, header?.getBoundingClientRect().bottom ?? 0)
      const floor = Math.min(viewport ? viewport.offsetTop + viewport.height : window.innerHeight, bounds?.bottom ?? window.innerHeight)
      const before = (box.top - ceiling) / scale - 12, after = (floor - box.bottom) / scale - 12
      const above = mobile || expanded || before >= 180 || before >= after
      const toolbar = expanded ? frame.querySelector(".dw-tools")?.getBoundingClientRect().top : undefined
      const edge = toolbar ?? (above ? box.top : box.bottom)
      const height = Math.round(Math.max(40, Math.min(280, toolbar === undefined ? (above ? before : after) : (toolbar - Math.max(box.top, ceiling)) / scale - 12)))
      const top = Math.round((edge - base.top) / scale + root.scrollTop + (above ? -8 : 8))
      setPosition(p => p.above === above && p.top === top && p.height === height ? p : { above, top, height })
    }
    measure()
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure)
    observer?.observe(frame); if (region) observer?.observe(region)
    window.addEventListener("resize", measure); window.addEventListener("scroll", measure, true)
    window.visualViewport?.addEventListener("resize", measure)
    window.visualViewport?.addEventListener("scroll", measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", measure)
      window.removeEventListener("scroll", measure, true)
      window.visualViewport?.removeEventListener("resize", measure)
      window.visualViewport?.removeEventListener("scroll", measure)
    }
  }, [form, open, expanded, mobile])
  return { top: position.top, maxHeight: position.height, transform: position.above ? "translateY(-100%)" : undefined }
}

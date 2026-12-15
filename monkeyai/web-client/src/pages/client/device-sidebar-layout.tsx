import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react"
import { Separator } from "@/components/ui/separator"

const storageKey = "monkeyai.client.sidebar-width"
const defaultWidth = 256
const minWidth = 200
const maxWidth = 480

// 最大宽度下仍给会话留出一半空间；再窄就改用抽屉，不改写用户偏好。
const sidebarBreakpoint = maxWidth * 2

export function useSidebarLayout() {
  const body = useRef<HTMLDivElement>(null)
  const [drawer, setDrawer] = useState(() => window.innerWidth < sidebarBreakpoint)
  const [menu, setMenu] = useState(false)
  useLayoutEffect(() => {
    // 只量导航和会话共享的区域，排除文件面板，并跟随界面缩放。
    const node = body.current!
    function measure() {
      const width = node.clientWidth
      if (width) setDrawer(width < sidebarBreakpoint)
      if (!width || width >= sidebarBreakpoint) setMenu(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { body, drawer, menu, setMenu }
}

function readWidth() {
  try {
    const width = Number(localStorage.getItem(storageKey))
    if (Number.isInteger(width) && width >= minWidth && width <= maxWidth) return width
  } catch { /* 存储不可用时使用默认宽度。 */ }
  return defaultWidth
}

function inlineDirection(element: Element) {
  return getComputedStyle(element).direction === "rtl" ? -1 : 1
}

function bounded(width: number) {
  return Math.round(Math.min(maxWidth, Math.max(minWidth, width)))
}

export function DeviceSidebarRail({ compact, children }: { compact: boolean; children: ReactNode }) {
  const rail = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(readWidth)
  const [drag, setDrag] = useState<{ id: number; x: number; scale: number; preview: number } | null>(null)
  const visible = drag?.preview ?? width

  function save(next: number) {
    setDrag(null)
    if (next === width) return
    setWidth(next)
    try {
      localStorage.setItem(storageKey, String(next))
    } catch { /* 本次调整仍生效。 */ }
  }

  function resize(event: PointerEvent<HTMLDivElement>) {
    if (!drag || drag.id !== event.pointerId) return
    const delta = (event.clientX - drag.x) * inlineDirection(event.currentTarget)
    const next = visible === width && Math.abs(delta) < 3 ? width : bounded(width + delta / drag.scale)
    if (event.type === "pointerup") save(next)
    else if (next !== visible) setDrag({ ...drag, preview: next })
  }

  return (
    <>
      <aside
        ref={rail}
        id="device-sidebar"
        className="dw-rail"
        data-compact={compact || undefined}
        data-resizing={drag ? true : undefined}
        style={{ "--dw-expanded-width": visible + "px" } as CSSProperties}
      >
        {children}
      </aside>
      {!compact && (
        <Separator
          orientation="vertical"
          className="dw-rail-resize"
          tabIndex={0}
          aria-label="调整侧栏宽度"
          aria-controls="device-sidebar"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={visible}
          aria-valuetext={visible + " 像素"}
          title="拖动调整侧栏宽度，双击恢复默认宽度"
          onPointerDown={(event) => {
            if (drag || !event.isPrimary || event.button !== 0 || !rail.current) return
            event.currentTarget.setPointerCapture(event.pointerId)
            // 指针走的是视口像素，侧栏宽度走的是工作台缩放前的布局像素。
            const scale = rail.current.getBoundingClientRect().width / rail.current.offsetWidth
            setDrag({ id: event.pointerId, x: event.clientX, scale, preview: width })
          }}
          onPointerMove={resize}
          onPointerUp={resize}
          onLostPointerCapture={(event) => {
            if (drag?.id === event.pointerId) setDrag(null)
          }}
          onDoubleClick={() => save(defaultWidth)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setDrag(null)
            if (drag || event.altKey || event.ctrlKey || event.metaKey) return
            const step = (event.shiftKey ? 1 : 8) * inlineDirection(event.currentTarget)
            switch (event.key) {
              case "ArrowLeft": save(bounded(width - step)); break
              case "ArrowRight": save(bounded(width + step)); break
              case "Home": save(minWidth); break
              case "End": save(maxWidth); break
              case "Enter": save(defaultWidth); break
              default: return
            }
            event.preventDefault()
          }}
        />
      )}
    </>
  )
}

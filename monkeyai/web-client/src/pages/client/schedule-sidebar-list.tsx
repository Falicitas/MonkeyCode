import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { Session } from "@/lib/device-workspace"
import { scheduleRowIndexes, scheduleRowStep, sidebarWindowThreshold, watchSidebarViewport } from "./device-sidebar-groups"

export function ScheduleSidebarList({ sessions, current, menu, row }: {
  sessions: Session[]
  current: string
  menu?: string
  row: (session: Session) => ReactNode
}) {
  const list = useRef<HTMLUListElement>(null)
  const [focused, setFocused] = useState("")
  const [view, setView] = useState({ offset: 0, height: 0 })
  const windowed = sessions.length > sidebarWindowThreshold
  const measure = useCallback(() => {
    const node = list.current
    const viewport = node?.closest<HTMLElement>(".dw-nav-scroll")
    if (!node || !viewport?.clientHeight) return
    const bounds = node.getBoundingClientRect()
    const scale = bounds.height / node.offsetHeight || 1
    const offset = Math.floor((viewport.getBoundingClientRect().top - bounds.top) / scale)
    const height = viewport.clientHeight
    setView(old => old.offset === offset && old.height === height ? old : { offset, height })
  }, [])
  useLayoutEffect(() => {
    if (!windowed) return
    const viewport = list.current?.closest<HTMLElement>(".dw-nav-scroll")
    if (viewport) return watchSidebarViewport(viewport, measure)
  }, [windowed, measure])
  // 同样高度的归档文件夹重排不会触发 ResizeObserver。
  useLayoutEffect(() => {
    if (windowed) measure()
  }, [windowed, sessions, measure])

  // 跨过窗口化阈值也保留相同的行节点，键盘焦点与弹出菜单可以各自留在不同的行。
  const positions = windowed ? scheduleRowIndexes(sessions.length, view.offset, view.height,
    sessions.findIndex(item => item.id === current), sessions.findIndex(item => item.id === focused),
    menu ? sessions.findIndex(item => item.id === menu) : -1) : sessions.map((_, index) => index)
  return <ul ref={list} role="list" className="relative m-0 flex list-none flex-col gap-0.5 p-0"
    style={windowed ? { height: sessions.length * scheduleRowStep - 2 } : undefined}>
    {positions.map(index => {
      const item = sessions[index]
      return <li key={item.id} aria-posinset={index + 1} aria-setsize={sessions.length}
        className={windowed ? "absolute inset-x-0" : undefined} style={windowed ? { top: index * scheduleRowStep } : undefined}
        onFocusCapture={() => setFocused(item.id)}>
        {row(item)}
      </li>
    })}
  </ul>
}

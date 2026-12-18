import type { Project, Session } from "@/lib/device-workspace"
import type { SidebarAction, SidebarActionResult } from "@/lib/device-sidebar-actions"

export const timestamp = (s: string) => Date.parse(s) || 0
export function timeGroup(session: Session, now = new Date()) {
  const t = timestamp(session.updatedAt)
  const start = new Date(now).setHours(0, 0, 0, 0)
  if (t >= start) return "today"
  if (t >= start - 86400000) return "yesterday"
  return t >= start - 7 * 86400000 ? "week" : "older"
}

// 旧运行只从普通分组收起，搜索、当前会话和运行历史仍能找到它。
export function sidebarGroups(sessions: Session[], projects: Project[], hasScheduleHistory: boolean) {
  const sorted = [...sessions].sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt))
  const pinned: Session[] = [], scheduled: Session[] = [], archived: Session[] = []
  const folders = new Map(projects.map(p => [p.id, [] as Session[]]))
  const time = new Map<string, Session[]>()
  const now = new Date()
  for (const item of sorted) {
    if (item.archivedAt) archived.push(item)
    else if (item.pinned) pinned.push(item)
    else if (hasScheduleHistory && item.previousScheduleSession) continue
    else if (hasScheduleHistory && item.scheduledSession) scheduled.push(item)
    else {
      const folder = folders.get(item.projectId)
      if (folder) folder.push(item)
      else {
        const group = timeGroup(item, now)
        if (!time.has(group)) time.set(group, [])
        time.get(group)!.push(item)
      }
    }
  }
  archived.sort((a, b) => timestamp(b.archivedAt) - timestamp(a.archivedAt))
  // 按最近归档的会话首次出现的次序建文件夹，而不是沿用普通项目的排列顺序。
  const byProject = new Map(projects.map(p => [p.id, p]))
  const archiveFolders = new Map<string, { project: Project; items: Session[] }>()
  const archiveLoose: Session[] = []
  for (const item of archived) {
    const project = byProject.get(item.projectId)
    if (!project) {
      archiveLoose.push(item)
      continue
    }
    const folder = archiveFolders.get(project.id)
    if (folder) folder.items.push(item)
    else archiveFolders.set(project.id, { project, items: [item] })
  }
  return { sorted, pinned, scheduled, folders, time, archived, archiveFolders, archiveLoose }
}

// 选段按完整可见顺序，不依赖当前挂载的行；归属变化后的旧运行也不能留在批量操作中。
export function sidebarOrder(
  groups: ReturnType<typeof sidebarGroups>,
  expanded: (project: string, archive: boolean) => boolean,
  archiveOpen: boolean,
) {
  const items = [...groups.pinned, ...groups.scheduled]
  for (const [id, rows] of groups.folders) if (expanded(id, false)) items.push(...rows)
  for (const rows of groups.time.values()) items.push(...rows)
  if (archiveOpen) {
    for (const [id, folder] of groups.archiveFolders) if (expanded(id, true)) items.push(...folder.items)
    items.push(...groups.archiveLoose)
  }
  return { visible: items, selectable: items.filter(item => item.status !== "running") }
}

// 起点有可能刚开始运行。它仍是可见行，可用来划定区间，但不再是批量操作的目标。
export function toggleSidebarRange(visible: Session[], picked: Set<string>, id: string, anchor?: string) {
  const to = visible.findIndex(item => item.id === id)
  if (to < 0 || visible[to].status === "running") return picked
  const from = anchor ? visible.findIndex(item => item.id === anchor) : -1
  const start = from < 0 ? to : from
  const next = new Set(picked)
  const remove = picked.has(id)
  for (let i = Math.min(start, to); i <= Math.max(start, to); i++) {
    const item = visible[i]
    if (item.status === "running") continue
    if (remove) next.delete(item.id)
    else next.add(item.id)
  }
  return next
}

// 关闭状态的抽屉仍挂载在 DOM 中；只有可见弹层才应拦住侧栏的快捷键。
export function sidebarShortcutBlocked(event: KeyboardEvent) {
  return event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]'))
      .some(layer => layer.getClientRects().length)
}

// 原聊天不带 scheduledSession，只能由已经核实的本轮记录补足上下文，不能据此改变目录分组。
export function inScheduleChat(source: Session | undefined, runSession?: string) {
  return !!source && !!(source.scheduledSession || source.previousScheduleSession || (runSession && runSession === source.id))
}

// 只有本次从未归档转为已归档的当前定时聊天才离开；空字符串代表通用新建页。
export function archivedScheduleProject(op: SidebarAction, result: SidebarActionResult, source: Session | undefined,
  latest: { projects: Project[]; sessions: Session[] } | undefined, runSession?: string) {
  if (op.kind !== "flag" || op.field !== "archived" || !op.value || !source || source.archivedAt ||
      !inScheduleChat(source, runSession) || !result.succeeded.includes(source.id) || !latest) return
  const project = latest.sessions.find(s => s.id === source.id)?.projectId
  return latest.projects.find(p => p.id === project && !p.missing)?.id ?? ""
}

export function archiveTimeFormatter(locale: string, justNow: string) {
  const relative = new Intl.RelativeTimeFormat(locale, { style: "narrow" })
  const day = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" })
  const year = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" })
  return (iso: string, now = Date.now()) => {
    const date = new Date(iso)
    if (!iso || !Number.isFinite(date.getTime())) return
    const elapsed = now - date.getTime()
    if (elapsed < 60_000) return justNow
    if (elapsed < 3_600_000) return relative.format(-Math.floor(elapsed / 60_000), "minute")
    if (elapsed < 86_400_000) return relative.format(-Math.floor(elapsed / 3_600_000), "hour")
    return (date.getFullYear() === new Date(now).getFullYear() ? day : year).format(date)
  }
}

export const sidebarWindowThreshold = 40

// 定时组和多个归档文件夹可能同时有长列表，每个滚动容器只监听和调度一次。
const viewports = new WeakMap<HTMLElement, { listeners: Set<() => void>; stop: () => void }>()
export function watchSidebarViewport(viewport: HTMLElement, measure: () => void) {
  let shared = viewports.get(viewport)
  if (!shared) {
    const listeners = new Set<() => void>()
    let frame = 0
    const queue = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        for (const listener of listeners) listener()
      })
    }
    // 上方的置顶分组和错误条会改变相对位置，即使滚动容器自身没有变高。
    const resize = new ResizeObserver(queue)
    const observe = () => {
      resize.disconnect()
      resize.observe(viewport)
      for (const section of viewport.children) resize.observe(section)
      queue()
    }
    const changes = new MutationObserver(observe)
    changes.observe(viewport, { childList: true })
    viewport.addEventListener("scroll", queue, { passive: true })
    observe()
    shared = { listeners, stop() {
      changes.disconnect()
      resize.disconnect()
      viewport.removeEventListener("scroll", queue)
      cancelAnimationFrame(frame)
    } }
    viewports.set(viewport, shared)
  }
  shared.listeners.add(measure)
  return () => {
    if (!shared.listeners.delete(measure) || shared.listeners.size) return
    shared.stop()
    viewports.delete(viewport)
  }
}

// 各分组共用一次导航。目录晚到、侧栏未展开时等目标挂载，移组和重新展开不追滚。
export function sidebarReveal() {
  let active = "", handled = false
  return (session: string, viewport: HTMLElement | null, row: HTMLElement | null, shouldScroll: boolean) => {
    if (active !== session) { active = session; handled = false }
    if (!session || handled || !viewport || !row) return
    if (!shouldScroll) { handled = true; return }
    let cancelled = false
    const reveal = () => {
      if (cancelled || handled || active !== session || !viewport.clientHeight || !row.offsetHeight) return
      const bounds = row.getBoundingClientRect()
      const scale = bounds.height / row.offsetHeight
      if (!scale) return
      handled = true
      // 只滚动侧栏，避开顶部 10px 和底部 16px 渐隐区，不能带动聊天或外层抽屉。
      const top = viewport.getBoundingClientRect().top
      const above = (bounds.top - top) / scale - 10
      const below = (bounds.bottom - top) / scale - viewport.clientHeight + 16
      if (above < 0) viewport.scrollTop += above
      else if (below > 0) viewport.scrollTop += below
    }
    reveal()
    if (handled) return
    const resize = new ResizeObserver(() => {
      reveal()
      if (handled) resize.disconnect()
    })
    resize.observe(viewport)
    resize.observe(row)
    return () => { cancelled = true; resize.disconnect() }
  }
}

// 32px 行高加 2px 间距。保留首尾和焦点前后行，Tab 可从任一方向进入长列表。
export const scheduleRowStep = 34
export function scheduleRowIndexes(count: number, offset: number, height: number, current: number, focused: number, menu = -1) {
  const start = Math.max(0, Math.floor(offset / scheduleRowStep) - 6)
  const end = Math.min(count, Math.ceil((offset + height) / scheduleRowStep) + 6)
  const indexes = new Set([0, count - 1, current, menu, focused - 1, focused, focused + 1])
  for (let i = start; i < end; i++) indexes.add(i)
  return [...indexes].filter(i => i >= 0 && i < count).sort((a, b) => a - b)
}

import type { Project, Session } from "@/lib/device-workspace"
import { timeGroup } from "./device-sidebar-groups.ts"

const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined
export const searchText = (value: string) => value.normalize("NFC").toLowerCase()

// 组合字符和大小写转换都会改变长度。仅在比较时规范化，显示与定位仍使用原始字素。
export function searchRange(text: string, query: string): [number, number] | undefined {
  if (!query) return
  const at = searchText(text).indexOf(query)
  if (at < 0) return
  const end = at + query.length
  if (/^[\x00-\x7f]*$/.test(text)) return [at, end]
  // 老浏览器不能确定字素边界时保留原文，不把整段标题标为命中。
  if (!segments) return
  let start = 0, offset = 0
  for (const { index, segment } of segments.segment(text)) {
    if (offset <= at) start = index
    offset += searchText(segment).length
    if (offset >= end) return [start, index + segment.length]
  }
}

export type SearchItem = {
  key: string
  id: string
  kind: "project" | "session"
  title: string
  detail: string
  path: string
  missing?: boolean
  archived?: boolean
  design?: boolean
}

// 使用完整的最近活动目录，不用已折叠旧运行的侧栏分组，也不把默认工作区路径作为搜索内容。
export function sidebarSearch(sorted: Session[], projects: Project[], query: string, now = new Date()) {
  const q = searchText(query.trim())
  const hit = (value: string) => searchText(value).includes(q)
  const sections = new Map<string, SearchItem[]>()
  const names = new Map(projects.map(project => [project.id, project.name]))
  function append(group: string, item: SearchItem) {
    if (!sections.has(group)) sections.set(group, [])
    sections.get(group)!.push(item)
  }
  if (q) for (const project of projects) {
    if (!hit(project.name) && !hit(project.cwd)) continue
    append("projects", {
      key: "p:" + project.id, id: project.id, kind: "project", title: project.name,
      detail: project.cwd, path: project.cwd, missing: project.missing,
    })
  }
  let count = 0
  for (const session of sorted) {
    const path = session.isDefaultWorkspace ? "" : session.cwd
    const byPath = !!q && !hit(session.title)
    if (q ? byPath && !hit(path) : session.archivedAt) continue
    if (++count > 50) continue
    append(timeGroup(session, now), {
      key: "s:" + session.id, id: session.id, kind: "session", title: session.title,
      path, detail: names.get(session.projectId) || (byPath ? path.split(/[\\/]/).filter(Boolean).at(-1) || path : ""),
      archived: !!session.archivedAt, design: session.expertId === "monkeyai-design",
    })
  }
  const selectable = Array.from(sections.values()).flat()
  return { q, sections, selectable, more: Math.max(0, count - 50) }
}

// 设备同步可能在两次按键之间把最新一轮排到首位，不能把同一行号当作同一条聊天。
export function searchCursor(items: SearchItem[], key: string | undefined, step = 0) {
  if (!items.length) return
  const index = key ? Math.max(0, items.findIndex(item => item.key === key)) : 0
  return items[(index + step + items.length) % items.length]
}

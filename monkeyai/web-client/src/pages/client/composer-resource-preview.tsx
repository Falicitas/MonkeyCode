import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import type { ResourceSummary } from "@/lib/device-config-cache"

// 缓存没有工具、命令或授权状态。只画禁用的菜单项，不复用可执行行的事件处理。
export function ComposerResourcePreview({ rows, enabled, query, loading }: {
  rows: ResourceSummary[]; enabled?: string[]; query: string; loading: boolean
}) {
  const selected = new Set(enabled)
  const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/)
  const visible = rows.filter(({ name }) => {
    const title = name.normalize("NFKC").toLowerCase()
    return terms.every(term => title.includes(term))
  }).sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)))
  return <>
    <p role="status" className="dc-expert-label">{loading ? "正在核对设备配置…" : "上次同步的配置，仅供查看"}</p>
    {visible.map(({ id, name }) => (
      <DropdownMenuItem key={id} disabled label={name} className="gap-1.5 px-2 py-[7px]">
        <span className="dc-expert-icon bg-muted text-xs" aria-hidden="true">{Array.from(name)[0]}</span>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {selected.has(id) && <small>默认启用</small>}
      </DropdownMenuItem>
    ))}
  </>
}

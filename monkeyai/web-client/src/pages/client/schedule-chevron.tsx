import { ChevronDown } from "lucide-react"

// 展开状态由所在的 Select 或 Popover 按钮提供，键盘关闭时也与按钮同步。
export function ScheduleChevron() {
  return <ChevronDown aria-hidden="true" strokeWidth={1.75}
    className="pointer-events-none size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform [[aria-expanded=true]>&]:rotate-180" />
}

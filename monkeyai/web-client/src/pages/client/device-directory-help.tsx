import { Download01Icon, InformationCircleIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "@/lib/utils"
import { Button, buttonVariants } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { cloudAdminPath } from "@/lib/workspace-cloud"

export const directoryActionClassName = "ms-auto justify-end gap-1.5 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5"

export function CloudSetupTip() {
  return <Popover>
    <PopoverTrigger openOnHover aria-label="查看管理员配置位置" render={<Button type="button" variant="ghost" size="icon-xs" className="relative -top-px" />}>
      <HugeiconsIcon icon={InformationCircleIcon} className="size-3.5" aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent align="end" className="w-auto max-w-[calc(100vw-2rem)] gap-1.5 p-3">
      <PopoverTitle className="text-xs">管理员配置位置</PopoverTitle>
      <p className="text-xs leading-relaxed text-muted-foreground">{cloudAdminPath}</p>
    </PopoverContent>
  </Popover>
}

export function DesktopClientLink() {
  return <a href="/" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), directoryActionClassName)}>
    <HugeiconsIcon icon={Download01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />获取客户端
  </a>
}

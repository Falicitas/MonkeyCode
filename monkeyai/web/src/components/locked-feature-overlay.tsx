import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { LockKeyholeIcon, type LucideIcon } from "lucide-react"

type LockedFeatureOverlayProps = {
  message: string
  action?: ReactNode
  icon?: LucideIcon
}

// Render inside a positioned container. Disable the underlying controls separately.
export function LockedFeatureOverlay({
  message,
  action,
  icon: Icon = LockKeyholeIcon,
}: LockedFeatureOverlayProps) {
  return (
    <div
      className={cn(
        "group/feature-lock absolute inset-0 z-10 grid place-items-center bg-card/20 p-4 text-center text-sm font-medium text-card-foreground backdrop-blur-[1px] transition-[background-color,backdrop-filter] hover:bg-card/60 hover:backdrop-blur-[4px] motion-reduce:transition-none",
        action && "bg-card/60 backdrop-blur-[4px]"
      )}
      role={action ? undefined : "status"}
    >
      <div
        className={cn(
          "flex flex-col items-center gap-4",
          !action &&
            "opacity-0 transition-opacity group-hover/feature-lock:opacity-100 motion-reduce:transition-none"
        )}
      >
        <Icon className="size-8" aria-hidden="true" />
        <span role={action ? "status" : undefined}>{message}</span>
        {action}
      </div>
    </div>
  )
}

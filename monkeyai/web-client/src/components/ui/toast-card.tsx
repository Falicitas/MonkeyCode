import { X } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function ToastCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn(
      "flex items-center gap-3 rounded-[10px] border border-border bg-popover px-3 py-2.5 text-xs leading-[18px] text-popover-foreground shadow-[0_4px_14px_rgb(0_0_0/0.14)]",
      className
    )}>
      {children}
    </div>
  )
}

export function ToastMessage({ title, description, descriptionTitle, titleClassName, descriptionClassName }: {
  title: ReactNode
  description?: ReactNode
  descriptionTitle?: string
  titleClassName?: string
  descriptionClassName?: string
}) {
  // 名称单行省略；授权失败等富文本详情需保留换行和文本选择。
  const name = typeof description === "string" ? description : undefined
  return (
    <>
      <p className={cn("text-sm font-medium leading-[18px] [overflow-wrap:anywhere]", titleClassName)}>{title}</p>
      {description ? (
        <p title={descriptionTitle || name} className={cn("text-muted-foreground", name && "truncate", descriptionClassName)}>
          {description}
        </p>
      ) : null}
    </>
  )
}

export function ToastControls({ action, onDismiss, actionClassName, closeClassName }: {
  action?: { label: ReactNode; onClick: () => void; disabled?: boolean }
  onDismiss?: () => void
  actionClassName?: string
  closeClassName?: string
}) {
  const { t } = useTranslation()
  if (!action && !onDismiss) return null

  return (
    <div className="flex max-w-[55%] shrink-0 items-center gap-1">
      {action && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={action.disabled}
          onClick={action.onClick}
          className={cn(
            "h-auto min-h-8 min-w-0 shrink whitespace-normal py-1 text-center [overflow-wrap:anywhere]",
            onDismiss && "px-1",
            actionClassName
          )}
        >
          {action.label}
        </Button>
      )}
      {onDismiss && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("common.close")}
          onClick={onDismiss}
          className={cn("text-muted-foreground", closeClassName)}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}

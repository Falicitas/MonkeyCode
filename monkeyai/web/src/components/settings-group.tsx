import { useId, type ReactNode } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { Item, ItemActions, ItemContent } from "@/components/ui/item"
import { cn } from "@/lib/utils"

export function SettingsGroup({
  title,
  description,
  actions,
  children,
  className,
  id,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  id?: string
}) {
  const heading = useId()
  return (
    <section
      id={id}
      data-slot="settings-group"
      aria-labelledby={heading}
      className={cn("flex min-w-0 flex-col gap-2.5", className)}
    >
      <header className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={heading} className="font-heading text-base font-medium">
            {title}
          </h2>
          {description && (
            <p className="mt-1 text-xs text-muted-foreground">{description}</p>
          )}
        </div>
        {actions && (
          <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
            {actions}
          </div>
        )}
      </header>
      <Card size="sm" className="min-h-0 flex-auto">
        <CardContent className="min-h-0 flex-auto">{children}</CardContent>
      </Card>
    </section>
  )
}

export function SettingsActionRow({
  label,
  children,
}: {
  label: ReactNode
  children: ReactNode
}) {
  return (
    <Item size="sm">
      <ItemContent className="min-w-0 break-words font-medium">
        {label}
      </ItemContent>
      <ItemActions className="min-w-0 max-w-full flex-wrap text-end">
        {children}
      </ItemActions>
    </Item>
  )
}

export function SettingsDetailRow({
  label,
  children,
  tone,
}: {
  label: string
  children: ReactNode
  tone?: "danger"
}) {
  return (
    <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-4 py-1">
      <dt className="min-w-0 break-words font-medium">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-end [overflow-wrap:anywhere]",
          tone === "danger" ? "text-destructive" : "text-muted-foreground"
        )}
      >
        {children}
      </dd>
    </div>
  )
}

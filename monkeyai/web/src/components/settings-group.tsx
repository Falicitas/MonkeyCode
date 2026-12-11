import { useId, type ReactNode } from "react"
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
      <header className="flex flex-wrap items-start justify-between gap-3">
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
      <div className="divide-y rounded-xl bg-card px-4 py-2 text-sm text-card-foreground shadow-xs ring-1 ring-foreground/10">
        {children}
      </div>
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
    <div className="settings-row flex min-w-0 items-center justify-between gap-3">
      <div className="min-w-0 break-words font-medium">{label}</div>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-end">
        {children}
      </div>
    </div>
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
    <div className="settings-row grid min-h-10 grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-4 py-1">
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

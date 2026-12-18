import { useId, type ComponentProps, type ReactNode } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

export function SettingsPage({
  title,
  description,
  workspace,
  children,
}: {
  title: string
  description: string
  workspace?: boolean
  children: ReactNode
}) {
  const heading = useId()
  return (
    <section
      data-settings-page=""
      aria-labelledby={heading}
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-4 px-3 pb-3 pt-1 md:px-6",
        workspace && "md:h-[calc(100vh-5rem)] md:min-h-0 md:flex-none"
      )}
    >
      <header className="sr-only">
        <h1 id={heading}>{title}</h1>
        <p>{description}</p>
      </header>
      {children}
    </section>
  )
}

export function SettingsList({ children }: { children: ReactNode }) {
  return (
    <Card className="min-h-0 min-w-0 flex-1">
      <CardContent className="min-h-0 min-w-0 flex-1 gap-3 px-0">
        {children}
      </CardContent>
    </Card>
  )
}

export function SettingsFilters(props: ComponentProps<"form">) {
  return (
    <form
      {...props}
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-2 px-[var(--card-spacing)]",
        props.className
      )}
    />
  )
}

export function SettingsTableArea({
  children,
  className = "border-y",
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <ScrollArea
      horizontal
      className={cn(
        "min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible",
        className
      )}
    >
      {children}
    </ScrollArea>
  )
}

type SectionProps = { id: string; label: string; children: ReactNode }

export function SettingsSection({ id, label, children }: SectionProps) {
  return (
    <section
      id={id}
      aria-label={label}
      tabIndex={-1}
      className="flex min-w-0 scroll-mt-4 flex-col gap-4 rounded-xl focus-visible:outline-ring"
    >
      {children}
    </section>
  )
}

export function SettingsGroups({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="settings-groups"
      className={cn(
        "mx-auto flex w-full max-w-[960px] flex-col gap-7 pb-3",
        className
      )}
    >
      {children}
    </div>
  )
}

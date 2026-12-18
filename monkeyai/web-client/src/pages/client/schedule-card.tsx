import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { ArrowRight, CalendarCheck, MessageSquare } from "lucide-react"
import { Card } from "@/components/ui/card"

type Action = { open: (button: HTMLButtonElement) => void; controls: ReactNode; feedback: ReactNode } |
  { search: string; state: { name?: string; platform?: string; from: string }; canOpen: () => boolean }

export function ScheduleCard(props: Action & {
  name: string; prompt: string; tint?: string; frequency: string; timeHint: string; next: string; nextLabel?: string
}) {
  const { t } = useTranslation("schedule")
  const { name, prompt, tint, frequency, timeHint, next, nextLabel } = props
  const Icon = "search" in props ? MessageSquare : CalendarCheck
  const title = "block w-full truncate text-start outline-none after:absolute after:inset-0"
  return <Card className="relative min-w-0 gap-2.5 rounded-[14px] border px-4 pb-3 pt-4 ring-0 hover:border-muted-foreground focus-within:ring-2 focus-within:ring-ring">
    <div className="flex items-center gap-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted"
        style={tint ? { backgroundColor: "color-mix(in srgb, var(--card) 56%, " + tint + ")" } : undefined}>
        <Icon size={19} strokeWidth={1.6} aria-hidden="true" />
      </span>
      <h3 className="min-w-0 flex-1 text-base font-semibold">
        {"search" in props ? <Link to={{ search: props.search }} state={props.state} className={title} dir="auto"
          onClick={event => { if (!props.canOpen()) event.preventDefault() }}
          aria-label={t("view") + " · " + name} title={name}>{name}</Link>
          : <button type="button" className={title} dir="auto" title={name} aria-haspopup="dialog"
            onClick={event => props.open(event.currentTarget)}>{name}</button>}
      </h3>
      {"controls" in props ? props.controls : <span aria-hidden="true" className="flex max-w-[45%] items-center gap-1 text-xs text-muted-foreground">
        <span className="truncate">{t("view")}</span><ArrowRight size={14} className="shrink-0 rtl:rotate-180" />
      </span>}
    </div>
    {prompt.trim() !== name.trim() && <p className="line-clamp-2 text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]" dir="auto">{prompt}</p>}
    {"feedback" in props && props.feedback}
    <footer className="mt-auto flex flex-wrap items-center justify-between gap-1.5 pt-2.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      <span className="flex flex-wrap gap-2" title={timeHint}>
        {nextLabel}
        <strong className="font-medium tabular-nums text-foreground">{next}</strong>
      </span>
      <bdi>{frequency}</bdi>
    </footer>
  </Card>
}

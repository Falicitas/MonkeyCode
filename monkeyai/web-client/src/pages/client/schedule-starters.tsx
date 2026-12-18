import { useId } from "react"
import { useTranslation } from "react-i18next"
import { Clock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DEFAULT_LANGUAGE, matchSupportedLanguage } from "@/i18n/language"
import type { DeviceSchedules } from "@/lib/device-schedules"
import { scheduleStarters, type SchedulePreset } from "@/lib/schedule-starters"
import { FileIcon } from "./device-chat-files"

export function ScheduleStarters({ options, disabled, create }: {
  options: DeviceSchedules["options"]
  disabled: boolean
  create: (button: HTMLButtonElement, preset: SchedulePreset) => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const language = matchSupportedLanguage(i18n.resolvedLanguage ?? i18n.language) ?? DEFAULT_LANGUAGE
  const title = useId()
  return <>
    <p role="status" className="flex min-h-24 flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
      <Clock size={32} strokeWidth={1.5} aria-hidden="true" />{t("empty")}
    </p>
    <section aria-labelledby={title} className="shrink-0 pt-6 pb-[clamp(8px,3vh,32px)]">
      <h3 id={title} className="mb-4 text-lg font-semibold">{t("starters.title")}</h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
        {scheduleStarters(options, language, t).map(({ key, preset, timing, unavailable }) => (
          <Button key={key} type="button" variant="outline" aria-haspopup="dialog" disabled={disabled || unavailable}
            onClick={event => create(event.currentTarget, preset)}
            className="h-auto min-w-0 flex-col items-start justify-start gap-2 rounded-xl bg-card p-[18px] text-start font-normal whitespace-normal shadow-none [overflow-wrap:anywhere]">
            <small className="mb-1 flex items-center gap-1.5 text-xs leading-relaxed text-muted-foreground">
              <Clock aria-hidden="true" className="size-3.5" />{timing}
            </small>
            <strong className="text-[15px] font-semibold">{preset.name}</strong>
            <span className="line-clamp-3 text-xs leading-relaxed whitespace-pre-line text-muted-foreground">{preset.prompt}</span>
            {unavailable && <span className="text-xs">{t("starters.onboarding.unavailable")}</span>}
            {preset.attachments && <span className="flex max-w-full flex-wrap gap-x-1.5 gap-y-1 text-xs leading-relaxed text-muted-foreground">
              <span className="basis-full">{t("starters.onboarding.examples")}</span>
              {preset.attachments.map(file => <span key={file.uri} title={file.name}
                className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border px-1.5 py-px [&_svg]:!size-3.5">
                <FileIcon path={file.name} /><bdi className="truncate">{file.name}</bdi>
              </span>)}
            </span>}
          </Button>
        ))}
      </div>
    </section>
  </>
}

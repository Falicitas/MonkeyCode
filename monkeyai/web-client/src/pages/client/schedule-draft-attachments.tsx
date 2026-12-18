import { useId } from "react"
import { CircleAlert, Eye, Undo2, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { scheduleAttachmentImage, type ScheduleAttachment } from "@/lib/device-schedules"
import { FileIcon } from "./device-chat-files"

function AttachmentName({ file, image }: { file: ScheduleAttachment; image?: string }) {
  const { t } = useTranslation("schedule")
  const text = file.preview?.text?.trim()
  const label = <>
    {image ? <img alt="" src={image} className="size-[18px] shrink-0 rounded-sm object-cover" /> : <FileIcon path={file.name} />}
    <bdi className="min-w-0 flex-1 truncate text-start">{file.name}</bdi>
  </>
  if (!image && !text) return label
  return <Popover>
    <PopoverTrigger aria-label={t("attachmentPreview") + " · ⁨" + file.name + "⁩"} render={<Button type="button" variant="ghost" size="xs"
      className="h-7 min-w-0 flex-1 shrink gap-1.5 px-0 font-normal hover:bg-accent" />}>
      {label}<Eye aria-hidden="true" className="text-muted-foreground" />
    </PopoverTrigger>
    <PopoverContent side="top" align="start" aria-label={t("attachmentPreview")}
      className="max-h-[var(--available-height)] w-[min(260px,var(--available-width))] gap-2 overflow-y-auto p-3 text-xs [overflow-wrap:anywhere]">
      <bdi className="font-medium">{file.name}</bdi>
      {image ? <img src={image} alt={file.name} className="max-w-full self-center rounded" />
        : <p dir="auto" className="leading-relaxed text-muted-foreground">{text}</p>}
    </PopoverContent>
  </Popover>
}

export function ScheduleDraftAttachments({ original = [], files = [], images, issue, onChange }: {
  original?: ScheduleAttachment[]
  files?: ScheduleAttachment[]
  images?: ReadonlyMap<string, string>
  issue?: { reason: string; index?: number }
  onChange: (files: ScheduleAttachment[]) => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const issueId = useId()
  if (!original.length && !files.length) return null
  const removed = original.length - files.length
  return <ul aria-label={t("attachmentHeading")} aria-live="polite" aria-describedby={issue ? issueId : undefined}
    className="flex min-w-0 flex-wrap gap-1.5 px-3 py-1.5 text-xs">
    {files.map((file, index) => <li key={file.uri + ":" + index} title={file.name}
      className="flex h-7 w-[180px] min-w-0 max-w-full items-center gap-1.5 rounded-md bg-muted/65 ps-1.5 pe-0.5">
      {issue?.index === index && <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />}
      <AttachmentName file={file} image={scheduleAttachmentImage(file, images)} />
      <Button type="button" variant="ghost" size="icon-xs" aria-label={t("removeAttachment") + " · ⁨" + file.name + "⁩"} title={t("removeAttachment")}
        aria-describedby={issue?.index === index ? issueId : undefined}
        className="text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => onChange(files.filter((_, i) => i !== index))}>
        <X aria-hidden="true" />
      </Button>
    </li>)}
    {removed > 0 && <li className="max-w-full">
      <Button type="button" size="xs" variant="ghost" className="h-auto min-h-7 max-w-full whitespace-normal" onClick={() => onChange(original)}>
        <Undo2 aria-hidden="true" />{t("restoreAttachments")} ({removed.toLocaleString(i18n.language)})
      </Button>
    </li>}
    {issue && <li className="min-w-0 basis-full text-destructive [overflow-wrap:anywhere]">
      <span id={issueId}>{t(issue.reason)}{issue.index !== undefined && <> · <bdi>{files[issue.index]?.name}</bdi></>}</span>
    </li>}
  </ul>
}

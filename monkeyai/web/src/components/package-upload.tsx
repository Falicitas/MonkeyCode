import { useRef, useState, type InputHTMLAttributes } from "react"
import {
  CheckIcon,
  FileArchiveIcon,
  FolderOpenIcon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import type { UploadFile } from "@/lib/resource-upload"
import { cn } from "@/lib/utils"

export function PackageImportSteps({
  step,
  publish,
}: {
  step: number
  publish: boolean
}) {
  const { t } = useTranslation()
  const labels = [
    "importUi.chooseFiles",
    "importUi.uploadParse",
    publish ? "distributionUi.publish" : "importUi.confirm",
  ]
  return (
    <ol
      aria-label={t("importUi.steps")}
      className="flex items-start text-xs sm:items-center sm:text-sm"
    >
      {labels.map((label, index) => (
        <li
          key={label}
          aria-current={step === index ? "step" : undefined}
          className={cn(
            "flex min-w-0 items-center",
            index !== 2 && "flex-1",
            index > step ? "text-muted-foreground" : "font-medium"
          )}
        >
          <span className="flex min-w-0 flex-col items-center gap-1.5 text-center [overflow-wrap:anywhere] sm:flex-row sm:gap-2">
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border text-xs",
                index === step &&
                  "border-primary bg-primary text-primary-foreground",
                index < step &&
                  "border-transparent bg-secondary text-secondary-foreground"
              )}
            >
              {index < step ? (
                <CheckIcon className="size-3.5" strokeWidth={2.5} aria-hidden="true" />
              ) : (
                index + 1
              )}
            </span>
            {t(label)}
          </span>
          {index !== 2 && (
            <span
              aria-hidden="true"
              className="mx-2 mt-3 h-px min-w-2 flex-1 self-start bg-border sm:mx-4 sm:mt-0 sm:self-center"
            />
          )}
        </li>
      ))}
    </ol>
  )
}

function sizeLabel(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`
  return `${(size / 1024 / 1024).toFixed(2)} MiB`
}

type UploadProgress = {
  percent: number
  fileBytes: number[]
  uploaded: number
  total: number
  status: string
}

export function PackageUpload({
  files,
  busy,
  invalid,
  canAppend,
  resume,
  progress,
  onSelect,
  onRemove,
  onDirectory,
}: {
  files: readonly UploadFile[]
  busy: boolean
  invalid: boolean
  canAppend: boolean
  resume: boolean
  progress?: UploadProgress
  onSelect: (files: File[]) => void
  onRemove: (index: number) => void
  onDirectory?: (list: FileList) => void
}) {
  const { t } = useTranslation()
  const input = useRef<HTMLInputElement>(null)
  const directory = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const multi = !!onDirectory
  const canChoose = !busy && (!progress || resume)
  const chooseLabel = t(multi ? "importUi.chooseZip" : "distributionUi.choose")
  const choose = () => input.current?.click()
  const folderButton = onDirectory && (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="relative max-w-full"
      disabled={!canChoose}
      onClick={() => directory.current?.click()}
    >
      <FolderOpenIcon data-icon="inline-start" />
      <span className="truncate">{t("importUi.chooseDirectory")}</span>
    </Button>
  )
  return (
    <div
      className="min-w-0"
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = canChoose ? "copy" : "none"
        setDragging(canChoose)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        if (canChoose && event.dataTransfer.files.length)
          onSelect(Array.from(event.dataTransfer.files))
      }}
    >
      <Input
        ref={input}
        type="file"
        multiple={multi}
        accept={multi ? undefined : ".zip"}
        className="hidden"
        aria-label={chooseLabel}
        disabled={!canChoose}
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          if (selected.length) onSelect(selected)
        }}
      />
      {onDirectory && (
        <Input
          ref={directory}
          type="file"
          className="hidden"
          aria-label={t("importUi.chooseDirectory")}
          disabled={!canChoose}
          {...({
            webkitdirectory: "",
          } as InputHTMLAttributes<HTMLInputElement>)}
          onChange={(event) => {
            const list = event.currentTarget.files
            if (list?.length) onDirectory(list)
            event.currentTarget.value = ""
          }}
        />
      )}
      {!files.length ? (
        <div
          className={cn(
            "relative flex min-h-44 w-full flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-muted/30 px-3 py-6 text-center transition-colors hover:border-ring hover:bg-muted/60 sm:px-4",
            dragging && "border-foreground bg-muted"
          )}
        >
          <button
            type="button"
            disabled={!canChoose}
            aria-label={chooseLabel}
            onClick={choose}
            className="flex flex-col items-center gap-3 outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
          >
            <span className="grid size-11 place-items-center rounded-xl bg-background shadow-xs ring-1 ring-foreground/10">
              <UploadIcon strokeWidth={1.8} className="size-5" aria-hidden="true" />
            </span>
            <span className="flex flex-col gap-1 text-balance">
              <span className="font-medium max-[360px]:text-xs">
                <span className="inline-block max-w-full underline underline-offset-4">
                  {chooseLabel}
                </span>
                <span className="font-normal text-muted-foreground">
                  {t("importUi.dropFiles")}
                </span>
              </span>
              <span className="text-xs text-muted-foreground">
                {multi
                  ? t("importUi.supportedFiles")
                  : t("distributionUi.zipHint")}
              </span>
              {multi && (
                <span className="text-xs text-muted-foreground">
                  {t("importUi.clientFiles")}
                </span>
              )}
            </span>
          </button>
          {folderButton}
        </div>
      ) : (
        <div
          className={cn(
            "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-xl border p-4",
            invalid && "border-destructive/50",
            dragging && "border-ring bg-muted"
          )}
        >
          <div className="max-h-56 space-y-3 overflow-y-auto">
            {files.map((file, index) => {
              const bytes = progress?.fileBytes[index] ?? 0
              const details = (
                <>
                  <span
                    className="block truncate font-medium"
                    title={file.name}
                  >
                    {file.name}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {sizeLabel(file.size)}
                  </span>
                </>
              )
              return (
                <div
                  key={file.name + ":" + index}
                  className="flex min-w-0 items-center gap-3"
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
                    <FileArchiveIcon className="size-5" strokeWidth={1.8} aria-hidden="true" />
                  </span>
                  {!canAppend && canChoose && !resume && files.length === 1 ? (
                    <button
                      type="button"
                      onClick={choose}
                      aria-label={chooseLabel}
                      className="min-w-0 flex-1 text-start hover:underline"
                    >
                      {details}
                    </button>
                  ) : (
                    <div className="min-w-0 flex-1">{details}</div>
                  )}
                  {progress && files.length > 1 && (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {bytes >= file.size
                        ? t("importUi.uploaded")
                        : bytes > 0
                          ? Math.floor((bytes / file.size) * 100) + "%"
                          : t("importUi.queued")}
                    </span>
                  )}
                  {!progress && (
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={t("importUi.removeFile", { name: file.name })}
                      onClick={() => onRemove(index)}
                    >
                      <XIcon />
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
          {progress && (
            <div className="grid gap-2">
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span role="status">{progress.status}</span>
                <span className="tabular-nums">{progress.percent}%</span>
              </div>
              <Progress
                value={progress.percent}
                aria-label={t("importUi.progress")}
              />
              {multi && (
                <span className="text-xs text-muted-foreground">
                  {sizeLabel(progress.uploaded)} / {sizeLabel(progress.total)} ·{" "}
                  {t("importUi.retention")}
                </span>
              )}
            </div>
          )}
          {canChoose && (canAppend || resume) && (
            <div className="flex flex-wrap items-center gap-2">
              {files.length > 1 && !resume && (
                <span className="me-auto text-xs text-muted-foreground">
                  {t("importUi.fileSummary", {
                    count: files.length,
                    size: sizeLabel(
                      files.reduce((sum, file) => sum + file.size, 0)
                    ),
                  })}
                </span>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={choose}
              >
                {resume ? chooseLabel : t("importUi.addFiles")}
              </Button>
              {resume && folderButton}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

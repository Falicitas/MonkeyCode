import { useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Folder, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  nameForProjectFolder, projectFields, projectNameLimit,
  type ProjectRegistration, type scheduleProjectCreation,
} from "@/lib/schedule-project"
import type { Project } from "@/lib/device-workspace"
import type { ReadFolder } from "./device-sidebar-dialog"
import { DeviceFolderPicker } from "./device-folder-picker"

const errors: Record<string, string> = {
  project_name_invalid: "请输入有效的项目名称。",
  project_folder_invalid: "目录不可用，请选择设备上已有的文件夹。",
  project_folder_exists: "该目录已关联项目，请从项目列表中选择。",
}

export function DeviceProjectDialog({
  pickOnly,
  device,
  initialFolder,
  registration,
  read,
  canBrowse,
  createFolder,
  onClose,
  onPick,
  onCreate,
  onCreated,
}: {
  pickOnly: boolean
  device: string
  initialFolder: string
  registration?: ReturnType<typeof scheduleProjectCreation>
  read: ReadFolder
  canBrowse: boolean
  createFolder?: (path: string, name: string) => Promise<string>
  onClose: () => void
  onPick: (path: string) => void
  onCreate: (name: string, cwd: string) => Promise<string>
  onCreated: (id: string) => void
}) {
  const { t } = useTranslation("schedule")
  const [cwd, setCwd] = useState("")
  const [chosen, setChosen] = useState(false)
  const [name, setName] = useState("")
  const [open, setOpen] = useState(true)
  const [browsing, setBrowsing] = useState(false)
  const browseButton = useRef<HTMLButtonElement>(null)
  const created = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [response, setResponse] = useState<Exclude<ProjectRegistration, { project: Project }>>()
  const review = response && "cwd" in response ? response : undefined
  const fields = projectFields(name, cwd, chosen)
  const invalidName = fields.length > projectNameLimit || response?.kind === "invalidName"
  const invalidFolder = response?.kind === "invalidFolder"
  const frozen = review?.kind === "unconfirmed" || response?.kind === "rejected"
  const folderInput = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const lock = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => lock.current?.abort(), [])
  useLayoutEffect(() => {
    if (!open || busy) return
    if (response?.kind === "invalidName") nameInput.current?.focus()
    else if (response?.kind === "invalidFolder") folderInput.current?.focus()
    else if (review) submitButton.current?.focus()
  }, [busy, open, response, review])

  function dismiss() {
    if (browsing || (lock.current && !review)) return
    lock.current?.abort()
    setOpen(false)
  }
  function changeFolder(path: string, picked = false) {
    setName(previous => nameForProjectFolder(previous, cwd, path))
    setCwd(path)
    setChosen(picked)
    if (review?.cwd !== (picked ? path : path.trim())) setResponse(undefined)
    setError("")
  }
  async function submit(use?: Project) {
    if (!open || browsing || lock.current || created.current || (!review && (response || !fields.valid))) return
    const request = new AbortController()
    lock.current = request
    setBusy(true)
    setError("")
    try {
      if (registration) {
        const result = await registration.submit(fields, request.signal, use)
        if (request.signal.aborted) return
        if (!result || !("project" in result)) {
          setResponse(result ?? { kind: "rejected" })
          return
        }
        created.current = result.project.id
      } else {
        created.current = await onCreate(fields.name, fields.cwd)
      }
      setOpen(false)
    } catch (e) {
      if (registration) {
        setResponse({ kind: "rejected" })
        return
      }
      const message =
        e instanceof Error ? e.message : "创建失败，请核对设备上的项目列表。"
      setError(errors[message] ?? message)
    } finally {
      lock.current = null
      if (!request.signal.aborted) setBusy(false)
    }
  }
  if (pickOnly)
    return (
      <DeviceFolderPicker
        device={device}
        initial={initialFolder}
        read={read}
        createFolder={createFolder}
        onFinish={(path) => {
          if (path !== null) onPick(path)
          onClose()
        }}
      />
    )
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss()
      }}
      onOpenChangeComplete={(next) => {
        if (next) return
        if (created.current !== null) onCreated(created.current)
        onClose()
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-md"
        showCloseButton={!busy || !!review}
        closeLabel={t("close")}
      >
        <DialogHeader className="min-w-0 pe-7">
          <DialogTitle>{t("projectMenu.create")}</DialogTitle>
          <DialogDescription className="break-words">
            {registration ? <>{t("executionDevice")} · <bdi>{device}</bdi></> : "输入或选择项目文件夹并为项目命名，项目下的新任务将使用该目录。"}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="grid min-w-0 gap-1 text-sm">
            <label htmlFor="device-project-folder">{t("projectCreate.folder")}</label>
            <span className="flex min-w-0 flex-wrap gap-2">
              <Input
                ref={folderInput}
                className="min-w-32 flex-1"
                id="device-project-folder"
                dir="ltr"
                autoFocus
                required
                value={cwd}
                title={cwd}
                readOnly={frozen}
                disabled={busy}
                aria-invalid={invalidFolder || undefined}
                aria-describedby={invalidFolder ? "device-folder-error" : undefined}
                autoComplete="off"
                spellCheck={false}
                placeholder={t("projectCreate.path")}
                onChange={(e) => changeFolder(e.target.value)}
              />
              {!frozen && (canBrowse || !registration) && <Button
                ref={browseButton}
                type="button"
                variant="outline"
                className="h-auto min-h-9 max-w-full whitespace-normal"
                aria-haspopup="dialog"
                disabled={busy || !canBrowse}
                title={
                  !canBrowse
                    ? "当前连接不支持浏览设备目录，请手动输入路径。"
                    : undefined
                }
                onClick={() => setBrowsing(true)}
              >
                <Folder size={16} />
                {t("projectCreate.browse")}
              </Button>}
            </span>
            {invalidFolder && <p id="device-folder-error" role="alert" className="text-destructive">{t("projectCreate.invalidFolder")}</p>}
          </div>
          <div className="grid min-w-0 gap-1 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <label htmlFor="device-project-name">{t("projectCreate.name")}</label>
              <span id="device-project-count" dir="ltr" className="text-xs tabular-nums text-muted-foreground">{fields.length} / {projectNameLimit}</span>
            </div>
            <Input
              id="device-project-name"
              ref={nameInput}
              dir="auto"
              required
              value={name}
              readOnly={frozen || !!review}
              disabled={busy}
              aria-invalid={invalidName || undefined}
              aria-describedby={invalidName ? "device-project-count device-name-error" : "device-project-count"}
              onChange={(e) => {
                setName(e.target.value)
                if (response?.kind === "invalidName") setResponse(undefined)
                setError("")
              }}
            />
            {invalidName && <p id="device-name-error" role="alert" className="text-destructive">{t("projectCreate.invalidName", { limit: projectNameLimit })}</p>}
          </div>
          {response?.kind === "rejected" && <p role="alert" className="text-sm text-destructive">{t("projectCreate.rejected")}</p>}
          {review && <div className="grid min-w-0 gap-2 rounded-md border p-3 text-sm">
            <div role="status" className="grid min-w-0 gap-1">
              <span>{t(review.kind === "exists" ? "projectCreate.exists" : "projectCreate.unconfirmed")}</span>
              {busy ? <span>{t("projectMenu.loading")}</span>
                : review.match ? <>
                  {review.issue === "changed" && <span className="text-destructive">{t("projectCreate.changed")}</span>}
                  <bdi className="break-words font-medium">{review.match.name}</bdi>
                  <bdi dir="ltr" className="break-all text-xs text-muted-foreground">{review.match.cwd}</bdi>
                </> : review.issue && <span className="text-destructive">{t(review.issue === "failed" ? "projectMenu.failed" : "projectCreate.notFound")}</span>}
            </div>
            {!busy && review.match && <Button type="button" className="h-auto min-h-9 whitespace-normal"
              onClick={() => void submit(review.match)}>{t("projectCreate.use")}</Button>}
          </div>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="sm:flex-wrap">
            <Button
              type="button"
              variant="outline"
              disabled={busy && !review}
              onClick={dismiss}
            >
              {t(frozen ? "close" : "cancel")}
            </Button>
            {response?.kind !== "rejected" && <Button
              ref={submitButton}
              type="submit"
              variant={review?.match ? "outline" : "default"}
              className="h-auto min-h-9 max-w-full whitespace-normal"
              loading={busy}
              disabled={!review && (!!response || !fields.valid)}
            >
              {review ? <>{!busy && <RotateCw />}{t("projectCreate.check")}</> : t(busy ? "projectCreate.creating" : "projectMenu.create")}
            </Button>}
          </DialogFooter>
        </form>
      </DialogContent>
      {browsing && (
        <DeviceFolderPicker
          device={device}
          initial={fields.cwd}
          read={read}
          createFolder={createFolder}
          returnFocus={browseButton}
          onFinish={(path) => {
            if (path !== null) changeFolder(path, true)
            setBrowsing(false)
          }}
        />
      )}
    </Dialog>
  )
}

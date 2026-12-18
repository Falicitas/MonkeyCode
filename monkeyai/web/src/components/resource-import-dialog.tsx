import { useEffect, useMemo, useRef, useState } from "react"
import { api, ApiError } from "@/lib/api"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { defaultSections, designSummary, sectionDigests, successfulSections, type Discovery, type ImportResult, type ImportSection, type SectionPlan } from "@/lib/design-import"
import { archiveDirectory, clientChunksComplete, createUpload, matchArchives, singleZip, sortArchives, uploadArchives, uploadBase, uploadedFileBytes, validateSelection, type ResourceUpload, type StagedArchive, type UploadProgress } from "@/lib/resource-upload"
import { clientPlatform, distributionBase, type ClientPreview } from "@/lib/client-distribution"
import { PackageImportSteps, PackageUpload } from "@/components/package-upload"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

const base = "/api/admin/v1/resource-imports"
const actions = { create: "importUi.create", update: "importUi.update", skip: "importUi.skip", retain: "importUi.retain", retire: "importUi.retire", restore: "importUi.restore" } as const
const types = { skill: "importUi.skill", rule: "importUi.rule", connector: "importUi.connector", expert: "importUi.expert" } as const

type Change = {
  type: string
  slug: string
  name: string
  action: keyof typeof actions
  warnings?: string[]
  source_sha256?: string
  storage_sha256?: string
}
type Preview = {
  publisher: string
  release_id: string
  version: number
  package_sha256: string
  plan_digest: string
  changes: Change[]
  ignored_static: string[]
  already_imported: boolean
  sections?: ImportSection[]
  section_plans?: Partial<Record<ImportSection, SectionPlan>>
}
type Phase = "idle" | "packing" | "uploading" | "checking" | "previewing" | "applying" | "discarding"

function message(reason: unknown) { return uiError(reason, "importUi.failed") }

export function ResourceImportDialog({ initialUpload, onClose, onChanged, onImported, clientDestination }: {
  clientDestination?: ClientPreview["destination"]
  initialUpload: ResourceUpload | null
  onClose: () => void
  onChanged: () => void
  onImported: (notice?: string) => void
}) {
  const { t } = useTranslation()
  const [files, setFiles] = useState<File[]>([])
  const [upload, setUpload] = useState(initialUpload)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [clientPreview, setClientPreview] = useState<ClientPreview | null>(null)
  const [resumeDestination, setResumeDestination] = useState<ClientPreview["destination"] | null>(null)
  const [discovery, setDiscovery] = useState<Discovery | null>(null)
  const [sections, setSections] = useState<ImportSection[]>([])
  const [result, setResult] = useState<ImportResult | null>(null)
  const [stale, setStale] = useState(false)
  const [phase, setPhase] = useState<Phase>(initialUpload?.status === "ready" && initialUpload.purpose !== "client" ? "previewing" : "idle")
  const [sourceActionLabel, setSourceActionLabel] = useState<string | null>(null)
  const [error, setError] = useState<UiMessage>("")
  const [notice, setNotice] = useState<UiMessage>(initialUpload?.status === "uploading" && !clientChunksComplete(initialUpload) ? { key: "importUi.resumeHint" } : "")
  const [progress, setProgress] = useState<UploadProgress>({ chunks: initialUpload?.chunks ?? [], index: -1, loaded: 0 })
  const [modes, setModes] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [normalization, setNormalization] = useState(false)
  const [typeFilter, setTypeFilter] = useState("all")
  const [actionFilter, setActionFilter] = useState("changed")
  const cleanupRef = useRef<StagedArchive["cleanup"]>(undefined)
  const controllerRef = useRef<AbortController | null>(null)
  const busy = phase !== "idle"
  const canPreview = !!upload && (upload.status === "ready" || clientChunksComplete(upload))
  const clientOnly = !!clientDestination || upload?.purpose === "client"
  const resumingClient = !clientDestination && initialUpload?.purpose === "client" && upload?.id === initialUpload.id
  const destination = resumingClient ? resumeDestination : clientDestination
  const canAppend = !clientOnly && !upload && !singleZip(files)
  const sourceButtonLabel = canPreview ? "importUi.preview" : upload ? "importUi.resumePreview" : "importUi.uploadPreview"

  useEffect(() => () => {
    controllerRef.current?.abort()
    if (cleanupRef.current) void cleanupRef.current().catch(() => {})
  }, [])

  useEffect(() => {
    if (initialUpload?.status !== "ready" || initialUpload.purpose === "client") return
    const controller = new AbortController()
    controllerRef.current = controller
    void api<Discovery>(`${base}/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: initialUpload.id, discover_only: true }) })
      .then((value) => { setDiscovery(value); setSections(defaultSections(value)) })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(message(reason)) })
      .finally(() => { if (!controller.signal.aborted) setPhase("idle") })
    return () => controller.abort()
  }, [initialUpload])

  const selectionError = useMemo(() => {
    if (!files.length) return ""
    try {
      if (clientOnly && !singleZip(files)) {
        return { key: "distributionUi.clientOnly" }
      }
      validateSelection(files)
      if (upload && !matchArchives(files, upload.files)) return { key: "importUi.fileMismatch" }
      return ""
    } catch (reason) { return message(reason) }
  }, [files, upload, clientOnly])
  const listedFiles = upload?.files ?? files
  const total = upload?.total_size ?? files.reduce((sum, file) => sum + file.size, 0)
  const fileBytes = uploadedFileBytes(listedFiles, upload?.chunk_size ?? 64 * 1024 * 1024, progress)
  const uploaded = fileBytes.reduce((sum, size) => sum + size, 0)
  const percent = total ? Math.min(100, Math.floor(uploaded / total * 100)) : 0
  const step = preview || clientPreview ? 2 : upload || busy ? 1 : 0
  const needsNormalization = preview?.changes.some((item) => item.type === "skill" && item.action !== "retain" && (item.warnings?.length ?? 0) > 0)
  const filteredChanges = preview?.changes.filter((item) => (typeFilter === "all" || item.type === typeFilter) && (actionFilter === "all" || (actionFilter === "changed" ? item.action !== "skip" : item.action === actionFilter))) ?? []
  const retired = preview?.changes.filter((item) => item.action === "retire").length ?? 0
  const design = designSummary(preview?.section_plans)
  const knowledge = preview?.section_plans?.knowledge?.knowledge
  const allDone = Boolean(preview?.already_imported) || Boolean(result && successfulSections(result)) || Boolean(preview?.section_plans && Object.values(preview.section_plans).every((plan) => plan.already_imported))
  const selectSection = (section: ImportSection, checked: boolean) => {
    setSections((current) => checked ? [...current.filter((value) => value !== section), section] : current.filter((value) => value !== section))
    setStale(true)
    setConfirmed(false)
    setResult(null)
  }

  const cleanupStaged = () => {
    const cleanup = cleanupRef.current
    cleanupRef.current = undefined
    if (cleanup) void cleanup().catch(() => {})
  }
  const close = () => {
    if (phase === "applying" || phase === "packing" || phase === "discarding") return
    controllerRef.current?.abort()
    if (!clientDestination) onChanged()
    onClose()
  }
  const selectFiles = (selected: File[]) => {
    if (busy || (upload && upload.status !== "uploading")) return
    cleanupStaged()
    const next = canAppend ? [...new Map([...files, ...selected].map((file) => [file.name, file])).values()] : selected
    setFiles(sortArchives(next))
    setError("")
    setNotice("")
  }
  const removeFile = (index: number) => {
    if (busy || upload) return
    cleanupStaged()
    setFiles((current) => current.filter((_, at) => at !== index))
    setError("")
    setNotice("")
  }
  const selectDirectory = async (list: FileList) => {
    setPhase("packing")
    setError("")
    setNotice("")
    cleanupStaged()
    try {
      const staged = await archiveDirectory(list)
      cleanupRef.current = staged.cleanup
      setFiles([staged.file])
    } catch (reason) { setError(message(reason)) }
    finally { setPhase("idle") }
  }
  const options = (confirm = false) => ({ authorization_modes: modes, accept_normalization: normalization, confirm_final: confirm })

  const run = async (apply: boolean) => {
    if (busy || (resumingClient && !destination)) return
    const controller = new AbortController()
    controllerRef.current = controller
    setError("")
    setNotice("")
    try {
      let current = upload
      if (apply) {
        if (current?.purpose === "client" && clientPreview) {
          setPhase("applying")
          const release = await api<{ id: string; active: string; mode: "online" | "offline" }>(distributionBase + "/publish", {
            method: "POST",
            signal: controller.signal,
            body: JSON.stringify({ upload_id: current.id, package_sha256: clientPreview.package_sha256, revision: clientPreview.revision, destination: clientPreview.destination }),
          })
          const outcome = release.id !== release.active ? "registered"
            : release.mode === "online" ? "publishedStandby"
            : release.mode === "offline" ? "publishedActive" : "published"
          if (clientDestination) { onImported(outcome); return }
          setClientPreview(null)
          setUpload(null)
          setFiles([])
          setNotice({ key: "distributionUi." + outcome })
          onChanged()
          return
        }
        if (!current || !preview || stale) return
        setPhase("applying")
        const outcome = await api<ImportResult>(base, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, sections: preview.sections, section_plan_digests: sectionDigests(preview.section_plans ?? {}), options: preview.sections?.includes("agent") ? options(true) : { confirm_final: true, authorization_modes: {}, accept_normalization: false }, package_sha256: preview.package_sha256, plan_digest: preview.plan_digest }) })
        setResult(outcome)
        setConfirmed(false)
        setStale(!successfulSections(outcome))
        setNotice(outcome.warning ?? { key: successfulSections(outcome) ? "importUi.importedNotice" : "importUi.partialNotice" })
        onChanged()
        return
      }
      if (!current || current.status === "uploading") {
        setPhase("uploading")
        if (!current) {
          current = await createUpload(files, controller.signal, !!clientDestination)
          setUpload(current)
          if (!clientDestination) onChanged()
        } else {
          current = await api<ResourceUpload>(`${uploadBase}/${current.id}`, { signal: controller.signal })
          if (current.status === "imported") { onImported(); return }
          setUpload(current)
        }
        setProgress({ chunks: current.chunks, index: -1, loaded: 0 })
        if (current.status === "uploading" && (files.length || !clientChunksComplete(current))) {
          current = await uploadArchives(current, files, controller.signal, setProgress)
          setUpload(current)
        }
        if (current.status === "uploading" && current.purpose !== "client") {
          setPhase("checking")
          current = await api<ResourceUpload>(`${uploadBase}/${current.id}/complete`, { method: "POST", signal: controller.signal })
          setUpload(current)
          if (!clientDestination) onChanged()
        }
      }
      setPhase("previewing")
      if (current.purpose === "client") {
        const p = await api<ClientPreview>(distributionBase + "/preview", {method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, destination })})
        setClientPreview(p);if (!clientDestination) setNotice({key:"distributionUi.previewReady"});return
      }
      if (!discovery) {
        const found = await api<Discovery>(`${base}/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, discover_only: true }) })
        setDiscovery(found)
        setSections(defaultSections(found))
        setNotice({ key: "importUi.selectSectionsHint" })
        return
      }
      if (!sections.length) { setError({ key: "importUi.selectSection" }); return }
      const nextOptions = sections.includes("agent") ? options() : { authorization_modes: {}, accept_normalization: false, confirm_final: false }
      const result = await api<Preview>(`${base}/preview`, { method: "POST", signal: controller.signal, body: JSON.stringify({ upload_id: current.id, sections, options: nextOptions }) })
      setPreview(result)
      setResult(null)
      setStale(false)
      setConfirmed(false)
    } catch (reason) {
      if (controller.signal.aborted) setNotice({ key: "importUi.pausedNotice" })
      else {
        setError(message(reason))
        if (reason instanceof ApiError && reason.details && typeof reason.details === "object" && "sections" in reason.details) setResult(reason.details as ImportResult)
      }
      if (apply) { setClientPreview(null); setStale(true); setConfirmed(false) }
      onChanged()
    } finally {
      setProgress((value) => ({ ...value, index: -1, loaded: 0 }))
      setPhase("idle")
      setSourceActionLabel(null)
    }
  }

  const restart = async () => {
    if (busy) return
    setPhase("discarding")
    setError("")
    try {
      if (upload) await api(`${uploadBase}/${upload.id}`, { method: "DELETE" })
      cleanupStaged()
      setUpload(null)
      setFiles([])
      setPreview(null)
      setClientPreview(null)
      setDiscovery(null)
      setSections([])
      setResult(null)
      setStale(false)
      setProgress({ chunks: [], index: -1, loaded: 0 })
      setConfirmed(false)
      setNormalization(false)
      setModes({})
      setNotice("")
      if (!clientDestination) onChanged()
    } catch (reason) { setError(message(reason)) }
    finally { setPhase("idle") }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className={`max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto ${preview ? "sm:max-w-3xl" : "sm:max-w-xl"}`}>
        <DialogHeader className="pe-7">
          <DialogTitle className="text-base">
            {t(clientDestination ? "distributionUi.importPackage" : "importUi.title")}
          </DialogTitle>
        </DialogHeader>
        <PackageImportSteps step={step} publish={clientOnly || !!clientPreview} />
        {resumingClient && (
          <Select value={resumeDestination} disabled={busy} onValueChange={(value) => {
            if (value !== "instance" && value !== "oss") return
            setResumeDestination(value)
            setClientPreview(null)
            setError("")
            setNotice("")
          }}>
            <SelectTrigger aria-label={t("distributionUi.provider")} className="w-full">
              <SelectValue placeholder={t("distributionUi.selectStorage")}>
                {resumeDestination && t("distributionUi." + resumeDestination)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="instance">{t("distributionUi.instance")}</SelectItem>
              <SelectItem value="oss">{t("distributionUi.oss")}</SelectItem>
            </SelectContent>
          </Select>
        )}
        {!preview && !clientPreview && (
          <PackageUpload
            files={listedFiles}
            busy={busy}
            canAppend={canAppend}
            invalid={Boolean(error || selectionError)}
            resume={!!upload && !canPreview}
            onSelect={selectFiles}
            onRemove={removeFile}
            onDirectory={clientOnly ? undefined : selectDirectory}
            progress={upload || phase === "uploading" ? {
              percent, fileBytes, uploaded, total,
              status: t(phase === "checking" ? "importUi.checking" : phase === "previewing" ? "importUi.parsing" : phase === "uploading" ? "importUi.uploading" : upload?.status === "ready" ? "importUi.uploadReady" : "importUi.progressSaved"),
            } : undefined}
          />
        )}
        {phase === "packing" && <p role="status" className="text-sm">{t("importUi.packing")}</p>}
        {discovery && <fieldset disabled={busy} className="space-y-3 rounded-lg border p-4">
          <legend className="px-1 text-sm font-medium">{t("importUi.sections")}</legend>
          {discovery.available_sections.map((section) => <div key={section} className="flex items-start gap-2 text-sm">
            <Checkbox id={`import-section-${section}`} checked={sections.includes(section)} disabled={!discovery.sections[section].supported} onCheckedChange={(checked) => selectSection(section, checked)} />
            <label htmlFor={`import-section-${section}`} className="space-y-1"><span className="font-medium">{t(section === "agent" ? "importUi.agent" : section === "knowledge" ? "importUi.knowledge" : "importUi.design")}</span><p className="text-muted-foreground">{t(!discovery.sections[section].supported ? "importUi.unsupportedSection" : section === "agent" ? "importUi.agentWarning" : section === "knowledge" ? "importUi.knowledgeWarning" : "importUi.designWarning")}</p></label>
          </div>)}
          {!discovery.available_sections.length && <p role="status" className="text-sm text-muted-foreground">{t("importUi.noSections")}</p>}
        </fieldset>}
        {result && <div className="space-y-2 rounded-lg border p-3" aria-live="polite">
          <p className="text-sm font-medium">{t(result.status === "succeeded" ? "importUi.succeeded" : result.status === "partial" ? "importUi.partial" : "importUi.failed")}</p>
          {Object.entries(result.sections).map(([section, item]) => <div key={section} className="text-sm"><span>{t(section === "agent" ? "importUi.agent" : section === "knowledge" ? "importUi.knowledge" : "importUi.design")}：{t(item.status === "succeeded" ? item.replayed ? "importUi.replayed" : "importUi.succeeded" : "importUi.failed")}</span>{item.result?.release_id && <p className="break-all text-xs text-muted-foreground">{t("importUi.releaseId", { id: item.result.release_id })}</p>}{item.error && <p role="alert" className="text-destructive">{item.error.message}</p>}</div>)}
        </div>}
        {(error || selectionError) && <p role="alert" className="break-words text-sm text-destructive">{translateMessage(t, error || selectionError)}</p>}
        {notice && <p role="status" className="text-sm text-muted-foreground">{translateMessage(t, notice)}</p>}
        {typeof notice === "object" && (notice.key === "distributionUi.registered" || notice.key === "distributionUi.publishedStandby") && (
          <Link className="w-fit text-sm underline underline-offset-4" to={CONSOLE_ROUTES.otherSettings + "#distribution"}>
            {t("distributionUi.manageStorage")}
          </Link>
        )}
        {clientPreview && (
          <>
            <div className="grid min-w-0 gap-3 rounded-xl border p-4 text-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{clientPreview.oem_profile?.product_name || t("distributionUi.generic")}</h3>
                <Badge variant="secondary">{clientPreview.version}</Badge>
              </div>
              <span className="text-xs text-muted-foreground">{clientPreview.publisher_id}</span>
              <div className="flex flex-wrap gap-1.5">
                {clientPreview.targets.map(v => <Badge key={v} variant="outline">{clientPlatform(v)}</Badge>)}
              </div>
              <p className="border-t pt-3 text-muted-foreground">
                {t("distributionUi.publishTo")} <span className="text-foreground">{t("distributionUi." + clientPreview.destination)}</span>
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={close}>{t("importUi.later")}</Button>
              <Button disabled={busy} loading={busy} onClick={() => void run(true)}>{t("distributionUi.publish")}</Button>
            </DialogFooter>
          </>
        )}
        {!preview && !clientPreview && <DialogFooter className="flex-wrap">
          {upload && <Button type="button" variant="outline" loading={phase === "discarding"} disabled={busy} onClick={() => { void restart() }}>{t("importUi.restart")}</Button>}
          {!upload && files.length > 1 && <Button type="button" variant="outline" disabled={busy} onClick={() => { cleanupStaged(); setFiles([]); setError("") }}>{t("importUi.clear")}</Button>}
          <Button type="button" variant="outline" disabled={phase === "packing" || phase === "applying" || phase === "discarding"} onClick={close}>{t(upload ? "importUi.later" : "authUi.cancel")}</Button>
          {phase === "uploading" && <Button type="button" variant="outline" onClick={() => controllerRef.current?.abort()}>{t("importUi.pause")}</Button>}
          <Button type="button" loading={busy && phase !== "discarding"} disabled={busy || (resumingClient && !destination) || Boolean(selectionError) || (!files.length && !canPreview)} onClick={() => { setSourceActionLabel(sourceButtonLabel); void run(false) }}>{t(sourceActionLabel ?? sourceButtonLabel)}</Button>
        </DialogFooter>}
        {preview && <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="break-all font-medium">{knowledge && !preview.sections?.includes("agent") ? `${t("importUi.knowledge")} / ${knowledge.release_id}` : design && !preview.sections?.includes("agent") ? `${t("importUi.design")} / ${design.release_id}` : `${preview.publisher} / v${preview.version}`}</h2><span className="text-sm text-muted-foreground">{t("importUi.agentCount", { count: preview.changes.length })}{design ? ` · ${t("importUi.designCount", { count: Object.values(design.counts).reduce((total, count) => total + count, 0) })}` : ""}</span></div>
          {knowledge && <section className="flex flex-col gap-3 rounded-lg border p-4" aria-label={t("importUi.knowledgePreview")}>
            <h3 className="font-medium">{t("importUi.knowledge")}</h3>
            <p className="text-sm text-muted-foreground">{t("importUi.knowledgeVisibility")}</p>
            <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">{knowledge.changes.map((item) => <div key={item.slug} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{item.name}</span><Badge variant="outline" className="max-w-full whitespace-normal">{t("importUi.knowledgeCounts", { documents: item.documents, folders: item.folders, images: item.images ?? 0 })}</Badge>
            </div>)}</div>
            <p className="text-sm text-muted-foreground">{t("importUi.learningHint")}</p>
          </section>}
          {design && <section className="space-y-3 rounded-lg border p-4" aria-label={t("importUi.designPreview")}>
            <div className="space-y-1 text-sm"><h3 className="font-medium">{t("importUi.design")}</h3><p className="break-all text-muted-foreground">{t("importUi.publisher", { name: design.publisher_id })}</p><p className="break-all text-muted-foreground">{t("importUi.releaseId", { id: design.release_id })}</p></div>
            <div className="flex flex-wrap gap-2">{([["template", "importUi.template"], ["design-system", "importUi.designSystem"], ["style", "importUi.style"], ["direction", "importUi.direction"]] as const).map(([kind, label]) => <Badge key={kind} variant="outline">{t(label)} {design.counts[kind]}</Badge>)}</div>
            <div className="max-h-48 space-y-1 overflow-y-auto text-sm">{design.changes.map((item) => <div key={`${item.kind}:${item.id}`} className="flex justify-between gap-3"><span className="min-w-0 break-all">{item.name}</span><span className="max-w-[45%] shrink-0 break-words text-end text-muted-foreground">{t(({ create: "importUi.create", update: "importUi.update", skip: "importUi.unchanged", remove: "importUi.removeFromCatalog" } as Record<string, string>)[item.action] ?? item.action)}</span></div>)}</div>
            <p className="text-sm text-muted-foreground">{t("importUi.snapshotHint")}</p>
          </section>}
          {preview.sections?.includes("agent") && <>
          <div className="flex flex-wrap gap-2">{Object.entries(actions).map(([action, label]) => <Badge key={action} variant={action === "retire" ? "destructive" : "outline"}>{t(label)} {preview.changes.filter((item) => item.action === action).length}</Badge>)}</div>
          {preview.already_imported && <p role="status" className="text-sm">{t("importUi.alreadyImported")}</p>}
          {preview.ignored_static.length > 0 && <p className="text-sm text-muted-foreground">{t("importUi.ignoredCount", { count: preview.ignored_static.length })}</p>}
          <div className="flex flex-wrap gap-2">
            <Select value={typeFilter} onValueChange={(value) => { if (value) setTypeFilter(value) }}><SelectTrigger className="min-w-36 max-w-full w-auto" aria-label={t("importUi.filterType")}><SelectValue>{t(typeFilter === "all" ? "importUi.allTypes" : types[typeFilter as keyof typeof types])}</SelectValue></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">{t("importUi.allTypes")}</SelectItem>{Object.entries(types).map(([type, label]) => <SelectItem key={type} value={type}>{t(label)}</SelectItem>)}</SelectGroup></SelectContent></Select>
            <Select value={actionFilter} onValueChange={(value) => { if (value) setActionFilter(value) }}><SelectTrigger className="min-w-36 max-w-full w-auto" aria-label={t("importUi.filterAction")}><SelectValue>{t(actionFilter === "all" ? "importUi.allActions" : actionFilter === "changed" ? "importUi.changesOnly" : actions[actionFilter as keyof typeof actions])}</SelectValue></SelectTrigger><SelectContent><SelectGroup><SelectItem value="changed">{t("importUi.changesOnly")}</SelectItem><SelectItem value="all">{t("importUi.allActions")}</SelectItem>{Object.entries(actions).map(([action, label]) => <SelectItem key={action} value={action}>{t(label)}</SelectItem>)}</SelectGroup></SelectContent></Select>
          </div>
          <div className="max-h-80 space-y-2 overflow-y-auto rounded-lg border p-2">
            {!filteredChanges.length && <p className="p-3 text-sm text-muted-foreground">{t("importUi.noChanges")}</p>}
            {filteredChanges.map((item) => <div key={`${item.type}:${item.slug}`} className="rounded-md bg-muted/50 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 break-all font-medium">{item.name} <span className="font-normal text-muted-foreground">· {t(types[item.type as keyof typeof types] ?? item.type)} / {item.slug}</span></span><Badge variant={item.action === "retire" ? "destructive" : item.action === "restore" ? "default" : "outline"}>{t(actions[item.action])}</Badge></div>
              {item.warnings?.map((warning) => <p key={warning} className="mt-1 text-warning">{warning}</p>)}
              {(item.warnings?.length ?? 0) > 0 && item.storage_sha256 && <p className="mt-1 break-all text-xs text-muted-foreground">{t("importUi.hashes", { source: item.source_sha256, stored: item.storage_sha256 })}</p>}
              {item.type === "connector" && item.action !== "retire" && item.action !== "retain" && <div className="mt-2 flex flex-wrap items-center gap-2"><span>{t("importUi.credentials")}</span><Select disabled={busy} value={modes[item.slug] ?? "independent"} onValueChange={(value) => {
                if (!value) return
                setModes((old) => ({ ...old, [item.slug]: value }))
                setStale(true)
                setConfirmed(false)
              }}><SelectTrigger size="sm" aria-label={t("importUi.credentialsFor", { name: item.name })}><SelectValue>{t(modes[item.slug] === "centralized" ? "importUi.centralized" : "importUi.independent")}</SelectValue></SelectTrigger><SelectContent><SelectGroup><SelectItem value="independent">{t("importUi.independent")}</SelectItem><SelectItem value="centralized">{t("importUi.centralized")}</SelectItem></SelectGroup></SelectContent></Select></div>}
            </div>)}
          </div>
          </>}
          {stale && <p role="status" className="text-sm text-warning">{t("importUi.stale")}</p>}
          {retired > 0 && <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm">{t("importUi.retireWarning", { count: retired })}</p>}
          {!allDone && <>
            {needsNormalization && <div className="flex items-start gap-2 text-sm"><Checkbox id="import-normalization" disabled={busy} checked={normalization} onCheckedChange={setNormalization} /><label htmlFor="import-normalization">{t("importUi.normalization")}</label></div>}
            <div className="flex items-start gap-2 text-sm"><Checkbox id="import-final" disabled={busy || stale} checked={confirmed} onCheckedChange={setConfirmed} /><label htmlFor="import-final">{t(sections.includes("knowledge") ? "importUi.confirmKnowledge" : sections.includes("agent") && sections.includes("design") ? "importUi.confirmBoth" : sections.includes("design") ? "importUi.confirmDesign" : "importUi.confirmAgent")}</label></div>
          </>}
          <DialogFooter className="flex-wrap">
            <Button type="button" variant="outline" loading={phase === "discarding"} disabled={busy} onClick={() => { void restart() }}>{t("importUi.reselect")}</Button>
            <Button type="button" variant="outline" disabled={phase === "applying" || phase === "discarding"} onClick={close}>{t("importUi.later")}</Button>
            <Button type="button" variant="outline" loading={phase === "previewing"} disabled={busy || !sections.length} onClick={() => { void run(false) }}>{t("importUi.repreview")}</Button>
            {allDone ? <Button type="button" onClick={() => onImported()}>{t("importUi.done")}</Button> : <Button type="button" loading={phase === "applying"} disabled={busy || stale || !confirmed || (needsNormalization && !normalization)} onClick={() => { void run(true) }}>{t("importUi.confirm")}</Button>}
          </DialogFooter>
        </div>}
      </DialogContent>
    </Dialog>
  )
}

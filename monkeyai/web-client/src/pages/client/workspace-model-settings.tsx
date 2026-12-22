import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Brain, Check, ChevronRight, Image, RefreshCw, Video } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAuth } from "@/hooks/use-auth"
import { modelBrand } from "@/lib/device-model-brand/model-brand"
import {
  filterModelDirectory, modelCategories, modelPreviewRows, type ModelCategory, type ModelDirectory, type ModelEntry, type ScheduleModelSettings,
} from "@/lib/schedule-model-settings"
import { DeviceSkillContext, ModelPreferenceContext, useDeviceSelector } from "./device-skill-context"

function ModelFacts({ model }: { model: ModelEntry }) {
  const { t, i18n } = useTranslation("schedule")
  const level = (value: string) => t("modelMenu.effort." + (value === "none" ? "off" : value))
  const fields = [
    [t("modelSettings.type"), model.protocol],
    [t("modelSettings.model"), model.upstream !== model.id && model.upstream !== model.title && model.upstream],
    ...(model.chat ? [
      [t("modelSettings.supportsImages"), model.vision === undefined ? undefined : t(model.vision ? "modelSettings.supported" : "modelSettings.unsupported")],
      [t("modelSettings.supportedEfforts"), model.recommended && (model.recommended.levels.map(level).join(" · ") || "—")],
      [t("modelSettings.defaultEffort"), model.recommended && level(model.recommended.level)],
      [t("modelSettings.contextWindow"), model.context?.toLocaleString(i18n.language)],
      [t("modelSettings.maxOutput"), model.output?.toLocaleString(i18n.language)],
    ] : [[t("modelMenu.kind"), model.kind === "image" || model.kind === "video" ? t("modelMenu." + model.kind) : model.kind]]),
    [t("modelMenu.rate"), model.rate !== undefined && model.rate.toLocaleString(i18n.language, { maximumSignificantDigits: 21 }) + "×"],
    [t("modelSettings.creator"), model.creator],
  ]
  return <dl className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere] sm:grid-cols-2">
    {fields.map(([label, value], index) => value && <div key={index} className="min-w-0 space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt><dd><bdi>{value}</bdi></dd>
    </div>)}
    <div className="space-y-1 sm:col-span-2"><dt className="text-xs text-muted-foreground">{t("modelSettings.resourceId")}</dt>
      <dd className="font-mono text-xs"><bdi>{model.id}</bdi></dd></div>
  </dl>
}

function CatalogRow({ model, current, open }: { model: ModelEntry; current: boolean; open: () => void }) {
  const { t, i18n } = useTranslation("schedule")
  const brand = model.upstream && model.upstream !== model.id ? modelBrand(model.upstream) : undefined
  const Icon = model.kind === "image" ? Image : model.kind === "video" ? Video : Brain
  const kind = model.chat ? t("modelMenu.text") : model.kind === "image" || model.kind === "video" ? t("modelMenu." + model.kind)
    : model.kind === "text" ? model.protocol : model.kind
  const context = model.chat && model.context ? model.context.toLocaleString(i18n.language, model.context % 1000 === 0
    ? { notation: "compact", maximumSignificantDigits: 21 } : {}) : undefined
  return <Button type="button" variant="ghost" aria-haspopup="dialog" onClick={open}
    className="h-auto min-h-14 w-full min-w-0 justify-start gap-3 whitespace-normal px-2 py-3 text-start font-normal">
    {brand ? <img alt="" src={brand.icon} className="size-5 shrink-0" /> : <Icon aria-hidden="true" />}
    <span className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
      <span className="flex flex-wrap items-center gap-1.5 font-medium"><bdi>{model.title}</bdi>
        {current && <span className="inline-flex items-center gap-1 text-xs"><Check aria-hidden="true" />{t("modelSettings.deviceDefault")}</span>}
      </span>
      {model.upstream && model.upstream !== model.id && model.upstream !== model.title && <bdi className="text-xs text-muted-foreground">{model.upstream}</bdi>}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <bdi>{kind}</bdi>
        {context && <span title={t("modelSettings.contextWindow") + ": " + model.context?.toLocaleString(i18n.language)}>{t("modelSettings.context", { size: context })}</span>}
        {model.chat && model.vision && <span className="inline-flex items-center gap-1"><Image aria-hidden="true" />{t("modelSettings.supportsImages")}</span>}
        {!model.ready && <span className="text-destructive">{t("modelMenu.unavailable")}</span>}
        {model.creator && <bdi>{model.creator}</bdi>}
        {model.users + model.groups > 0 && <span>{t("modelSettings.shared", { users: model.users.toLocaleString(i18n.language), groups: model.groups.toLocaleString(i18n.language) })}</span>}
        {model.rate !== undefined && <span>{t("modelMenu.rate")} <bdi>{model.rate.toLocaleString(i18n.language, { maximumSignificantDigits: 21 })}×</bdi></span>}
      </span>
    </span>
    <ChevronRight className="rtl:rotate-180" aria-hidden="true" />
  </Button>
}

type Snapshot = { target: ScheduleModelSettings; data?: ModelDirectory; status?: "changed" | "rejected" | "unknown" | "saved" }

function ModelCatalog({ target, machine }: { target: ScheduleModelSettings; machine: string }) {
  const { t, i18n } = useTranslation("schedule")
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const preference = useContext(ModelPreferenceContext)
  const [query, search] = useState("")
  const [category, setCategory] = useState<ModelCategory>("team")
  const [limit, show] = useState(30)
  const more = useRef<HTMLButtonElement>(null)
  const searched = useRef("")
  const [detail, select] = useState<ModelEntry>()
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController>(undefined)
  const current = snapshot?.target === target ? snapshot : undefined
  const data = current?.data
  const cached = useDeviceSelector(state => (!current || data?.loading) && state.source !== "denied"
    ? state.catalog.preview ?? state.catalog.models : undefined)
  const groups = useMemo(() => data && !data.loading ? filterModelDirectory(data.rows, query)
    : filterModelDirectory(modelPreviewRows(cached ?? []), query), [data, cached, query])
  useEffect(() => {
    if (!data || data.loading || searched.current === query) return
    searched.current = query
    // 同一个查询只自动定位一次，随后尊重用户手动切回的空分类。
    if (query.trim() && !groups[category].length) {
      const first = modelCategories.find(key => groups[key].length)
      if (first) setCategory(first)
    }
  }, [data, query, category, groups])
  useEffect(() => {
    const button = more.current
    if (!button || typeof IntersectionObserver !== "function") return
    const observer = new IntersectionObserver(items => {
      if (items.some(item => item.isIntersecting)) {
        observer.disconnect()
        show(limit + 30)
      }
    }, { root: button.closest("[data-settings-section]"), rootMargin: "0px 0px 160px" })
    observer.observe(button)
    return () => observer.disconnect()
  }, [category, limit, groups])
  const run = useCallback(async (operation: (signal: AbortSignal) => Promise<Omit<Snapshot, "target">>) => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    try {
      const result = await operation(controller.signal)
      if (!controller.signal.aborted) setSnapshot({ target, ...result })
    } catch {
      if (!controller.signal.aborted) setSnapshot({ target })
    } finally {
      if (active.current === controller) { active.current = undefined; setBusy(false) }
    }
  }, [target])
  const refresh = useCallback((sync: boolean, verify = false) => run(async signal => ({ data: await target.load(signal, sync, verify) })), [target, run])
  useEffect(() => {
    select(undefined)
    void refresh(false)
    return () => { active.current?.abort(); active.current = undefined }
  }, [refresh])
  const model = data?.rows.find(item => item.id === detail?.id)
  const isDefault = !!model && model.id === data?.current
  const unknown = current?.status === "unknown"
  const change = (depth?: string) => {
    if (data && model && !unknown) void run(async signal => {
      const remember = preference?.prepareDevice(model.id)
      const result = await target.change(data, { id: model.id, depth }, signal)
      if (!signal.aborted) remember?.(result)
      return result
    })
  }
  const problem = unknown ? t("modelSettings.unknown") : current && (!data || data.failed) ? t("modelMenu.loadFailed")
    : detail && current?.status && current.status !== "saved" ? t("modelSettings." + current.status) : ""
  const feedback = <>
    {busy && <span role="status" className="inline-flex items-center gap-2 text-sm"><Spinner small />{t("loading")}</span>}
    {!busy && problem && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
      {problem}<Button type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal text-foreground"
        onClick={() => void refresh(false, unknown)}>{t(unknown ? "checkSave" : "retry")}</Button>
    </div>}
    {!busy && !problem && detail && current?.status === "saved" && <span role="status" className="text-sm text-muted-foreground">{t("saved")}</span>}
  </>
  return <section className="flex min-w-0 flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-2xl font-semibold">{t("modelSettings.title")}</h2>
      <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={busy || unknown}
        onClick={() => void refresh(true)}><RefreshCw aria-hidden="true" />{t("modelMenu.refresh")}</Button>
    </div>
    <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t("executionDevice")} · <bdi>{machine}</bdi></div>
    {!detail && feedback}
    {((data && !data.loading) || !!cached?.length) && <>
      <Input type="search" placeholder={t("modelMenu.search")} aria-label={t("modelSettings.search")} value={query}
        onChange={e => { search(e.currentTarget.value); show(30) }} />
      <Tabs value={category} onValueChange={value => {
        if (value === "team" || value === "mine" || value === "shared") {
          searched.current = query
          setCategory(value)
          show(30)
        }
      }} className="min-w-0">
        <TabsList activateOnFocus aria-label={t("modelSettings.title")} className="w-full flex-wrap group-data-horizontal/tabs:h-auto">
          {modelCategories.map(key => <TabsTrigger key={key} value={key} className="h-auto min-h-9 min-w-0 flex-wrap whitespace-normal px-1.5 text-xs [overflow-wrap:anywhere]">
            {t("modelMenu." + key)} <span className="tabular-nums">{groups[key].length.toLocaleString(i18n.language)}</span>
          </TabsTrigger>)}
        </TabsList>
        {modelCategories.map(key => <TabsContent key={key} value={key} className="min-w-0">
          <ul className="divide-y">{groups[key].slice(0, limit).map(item => <li key={item.id}>
            {"ready" in item ? <CatalogRow model={item} current={item.id === data?.current} open={() => select(item)} />
              : <div className="flex min-h-14 items-center gap-3 px-2 py-3 text-sm text-muted-foreground">
                <bdi className="min-w-0 flex-1 truncate font-medium">{item.title}</bdi>
                <span className="text-xs">{t("modelMenu." + item.kind)}</span>
              </div>}
          </li>)}</ul>
          {!groups[key].length && !cached && <p role="status" className="py-6 text-center text-muted-foreground">{t(query.trim() ? "modelMenu.noMatch" : "modelMenu.empty")}</p>}
          {key === category && groups[key].length > limit && <Button ref={more} type="button" variant="outline" onClick={() => show(limit + 30)}>{t("modelSettings.more")}</Button>}
        </TabsContent>)}
      </Tabs>
    </>}
    {!busy && data?.loading && <p role="status" className="text-sm text-muted-foreground">{t("modelMenu.loading")}</p>}
    {detail && current && <Dialog open onOpenChange={(open, event) => {
      if (open) return
      if (active.current) return event.cancel()
      select(undefined)
      if (!unknown) setSnapshot({ target, data })
    }}>
      <DialogContent closeLabel={t("close")} showCloseButton={!busy} className="gap-4 overscroll-contain [overflow-wrap:anywhere]">
        <DialogTitle className="min-w-0 pe-8"><bdi>{model?.title ?? detail.title}</bdi></DialogTitle>
        <DialogDescription>{t("modelMenu." + (model ?? detail).group)} · {t("executionDevice")} · <bdi>{machine}</bdi></DialogDescription>
        {feedback}
        {!model && data && <p role="status">{t("modelMenu.unavailable")}</p>}
        {model && <>
          {!model.ready && <p role="status" className="text-sm text-destructive">{t("modelMenu.unavailable")}</p>}
          {model.chat && <Button type="button" size="sm" variant="outline" className="h-auto min-h-9 max-w-full justify-self-start whitespace-normal"
            disabled={busy || unknown || isDefault || !model.ready} onClick={() => change()}>
            {isDefault && <Check aria-hidden="true" />}{t(isDefault ? "modelSettings.deviceDefault" : "modelSettings.setDefault")}
          </Button>}
          {model.chat && isDefault && model.depth && model.choices.length > 0 && <fieldset className="flex flex-wrap gap-1" disabled={busy || unknown || !model.ready}>
            <legend className="mb-2 text-xs text-muted-foreground">{t("modelSettings.deviceDepth")}</legend>
            {["default", ...model.choices].map(level => <Button type="button" key={level} size="sm" variant={level === model.depth ? "secondary" : "ghost"}
              aria-pressed={level === model.depth} className="h-auto min-h-8 max-w-full whitespace-normal" onClick={() => { if (level !== model.depth) change(level) }}>
              {level === model.depth && <Check aria-hidden="true" />}{t("modelMenu.effort." + level)}
            </Button>)}
          </fieldset>}
          <ModelFacts model={model} />
        </>}
      </DialogContent>
    </Dialog>}
  </section>
}

export function ModelSettingsPanel() {
  const { t } = useTranslation("schedule")
  const { user } = useAuth()
  const channel = useContext(DeviceSkillContext)
  const source = channel?.schedules
  if (!source?.modelSettings || source.scope[1] !== user?.id || channel?.connectionSignal?.aborted) return <p role="status">{t("disconnected")}</p>
  return <ModelCatalog key={JSON.stringify(source.scope)} target={source.modelSettings} machine={source.scope[3]} />
}

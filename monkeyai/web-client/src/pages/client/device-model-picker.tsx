import { useEffect, useId, useRef, useState, type RefObject } from "react"
import { createPortal } from "react-dom"
import { useTranslation } from "react-i18next"
import { Check, LoaderCircle, Settings, TriangleAlert } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AiBrain01Icon,
  ArrowDown01Icon,
} from "@hugeicons/core-free-icons"
import { Tabs as BaseTabs } from "@base-ui/react/tabs"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import type { DeviceChannel } from "@/lib/device-connection"
import type { useDeviceModelCatalog } from "./use-device-model-catalog"
import type { ModelPreference } from "./model-preference"
import { useBranding } from "@/hooks/use-branding"
import {
  chatLevels,
  isRecord,
  modelState,
  switchSetting,
  thinkingFromLevel,
  thinkingLevel,
  type ChatModel,
  type ModelState,
  type Selection,
} from "@/lib/device-models"

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { modelBrand } from "@/lib/device-model-brand/model-brand"
import { depthLabel, DeviceThinkingDepth } from "./device-thinking-depth"
const kinds = { text: "对话", image: "图片", video: "视频" } as const
const positiveCount = (n?: number): n is number =>
  typeof n === "number" && Number.isFinite(n) && n > 0
const shortTokens = (n: number) =>
  n >= 1_000_000
    ? Math.round(n / 100_000) / 10 + "M"
    : n >= 1000
      ? Math.round(n / 1000) + "K"
      : String(Math.round(n))
const groups = [
  { source: "系统模型", title: "团队", category: "team" },
  { source: "我的模型", title: "我创建的", category: "mine" },
  { source: "分享给我", title: "他人分享", category: "shared" },
] as const
const nameOrder = new Intl.Collator("zh-CN-u-co-pinyin", {
  numeric: true,
  sensitivity: "base",
})

function modelDetails(model: ChatModel, workspace: string, label?: PlanMenu["label"]) {
  const owner =
    model.group === "系统模型"
      ? workspace || label?.("team") || "团队"
      : model.group === "我的模型"
        ? label?.("mine") ?? "我的"
        : model.owner.trim() || label?.("shared") || "共享"
  const rate =
    model.rate !== undefined && Number.isFinite(model.rate) && model.rate >= 0
      ? model.rate + "×"
      : "—"
  const title = [
    model.name,
    owner,
    model.group === "系统模型" && (label ? label("rate") + ": " : "积分倍率：") + rate,
    !model.ready && (label?.("unavailable") ?? "模型不可用"),
  ]
    .filter(Boolean)
    .join(" · ")
  return { owner, rate, title }
}

function ModelRow({
  model,
  category,
  selected,
  disabled,
  workspace,
  label,
  onSelect,
}: {
  model: ChatModel
  category: (typeof groups)[number]["category"]
  selected: boolean
  disabled: boolean
  workspace: string
  label?: PlanMenu["label"]
  onSelect: () => void
}) {
  const brand = modelBrand(model.upstream || model.name)
  const { owner, rate, title } = modelDetails(model, workspace, label)
  return (
    <button
      type="button"
      className="dw-model-row"
      data-category={category}
      data-unavailable={!model.ready || undefined}
      disabled={disabled || !model.ready}
      aria-pressed={selected}
      title={title}
      aria-label={title}
      onClick={onSelect}
    >
      <span
        className="dw-model-icon"
        data-brand={brand?.name}
        aria-hidden="true"
      >
        {brand ? (
          <img width={18} height={18} alt="" src={brand.icon} />
        ) : (
          <HugeiconsIcon icon={AiBrain01Icon} size={18} strokeWidth={1.6} />
        )}
      </span>
      <bdi className="dw-model-name">{model.name}</bdi>
      {category === "team" && (
        <span className="dw-model-rate" title={label?.("rate") ?? "积分倍率"}>
          {rate}
        </span>
      )}
      {category === "shared" && (
        <span className="dw-model-owner" title={owner}>
          {owner}
        </span>
      )}
      {selected && (
        <Check className="dw-model-check" size={16} aria-hidden="true" />
      )}
    </button>
  )
}
export function DeviceModelPicker({
  channel,
  modelActionHost,
  catalog,
  session,
  snapshot,
  draft,
  inherited,
  onDraft,
  modelPreference,
  blocked,
  onBusy,
  onConfirmed,
  onCompact,
}: {
  channel: DeviceChannel
  modelActionHost?: HTMLSpanElement | null
  catalog: ReturnType<typeof useDeviceModelCatalog>
  session: string
  snapshot?: ModelState
  draft?: Selection
  inherited?: boolean
  onDraft: (s: Selection) => void
  modelPreference: ModelPreference
  blocked: false | "running" | "readonly"
  onBusy: (b: boolean) => void
  onConfirmed: (next: ModelState) => void
  onCompact: () => void
}) {
  const [writeError, fail] = useState(""),
    [busy, setBusy] = useState(false),
    [confirmed, confirm] = useState<ModelState>()
  const lock = useRef(false),
    active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      onBusy(false)
    }
  }, [onBusy])
  const state =
    confirmed && (!snapshot || confirmed.revision > snapshot.revision)
      ? confirmed
      : snapshot
  const disabled =
    !!blocked || busy || !channel.canWrite || Boolean(session && !state)
  async function choose(request: Selection) {
    if (disabled || lock.current) return
    const { change, remember } = modelPreference.prepare(request, session ? state : draft, catalog.models)
    if (!session) {
      onDraft(change)
      remember?.(change.thinking)
      return true
    }
    if (!state) return
    lock.current = true
    setBusy(true)
    onBusy(true)
    fail("")
    try {
      const next = await switchSetting(channel, session, state, change)
      remember?.(next.thinking)
      if (active.current) {
        confirm(next)
        onConfirmed(next)
      }
      return true
    } catch (e) {
      if (active.current)
        fail(e instanceof Error ? e.message : "设备未确认切换。")
      // 冲突或断线后只回读，不重发写入。
      try {
        const page = await channel.history(session)
        if (
          active.current &&
          isRecord(page) &&
          isRecord(page.session) &&
          page.session.id === session
        )
          confirm(modelState(page.session))
      } catch {
        /* 保留原始错误 */
      }
    } finally {
      lock.current = false
      if (active.current) {
        setBusy(false)
        onBusy(false)
      }
    }
  }
  return <DeviceModelMenu catalog={catalog} value={session ? state : draft} disabled={disabled} choose={choose}
    chat={{ session, modelActionHost, inherited, snapshot, busy, blocked: blocked || (!channel.canWrite && "readonly"),
      writeError, clearError: () => fail(""), onCompact }} />
}

type ChatMenu = {
  session: string
  modelActionHost?: HTMLSpanElement | null
  inherited?: boolean
  snapshot?: ModelState
  busy: boolean
  blocked: false | "running" | "readonly"
  writeError: string
  clearError: () => void
  onCompact: () => void
}

type PlanMenu = {
  effort: string
  levels: string[]
  defaultLevel?: string
  kinds: ChatModel["kind"][]
  unavailable: ChatModel["kind"][]
  label: (key: string) => string
  trigger: RefObject<HTMLButtonElement | null>
  explicit: Selection
  onEffort: (level: string) => void
  onManage?: () => void
}

// 任务草稿只复用选择界面。会话写入、偏好和上下文操作都留在聊天控制器。
export function DeviceModelMenu({ catalog, value, choose, disabled, chat, plan }: {
  catalog: Omit<ReturnType<typeof useDeviceModelCatalog>, "preview"> & { preview?: ReturnType<typeof useDeviceModelCatalog>["preview"] }
  value?: Selection
  choose: (change: Selection) => Promise<boolean | undefined> | boolean
  disabled: boolean
} & ({ chat: ChatMenu; plan?: never } | { chat?: never; plan: PlanMenu })) {
  const [open, show] = useState(false), [query, search] = useState("")
  const { t } = useTranslation("schedule")
  const [requestedKind, setKind] = useState<keyof typeof kinds>("text")
  const { branding } = useBranding()
  const { models, preview, loading, reload } = catalog
  const { session, inherited, snapshot, busy, blocked } = chat ?? {}
  const label = plan?.label
  const kindName = (kind: ChatModel["kind"]) => label?.(kind) ?? kinds[kind]
  const planLocked = !!plan && disabled
  // 重新打开任务菜单会刷新设备目录。旧行只保留位置，不再接受选择。
  const refreshingPlan = !!plan && loading
  useEffect(() => { if (planLocked) show(false) }, [planLocked])
  const error = chat?.writeError || catalog.error
  const listRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const model = models.find((m) => m.kind === "text" && m.id === value?.model)
  const levels = plan?.levels ?? (model ? chatLevels(model) : [])
  const depth = plan?.effort ?? (value?.thinking && thinkingLevel(value.thinking))
  const currentMedia = (type: "image" | "video") =>
    models.find(
      (m) => m.kind === type && m.ready && m.id === value?.mediaModels?.[type]
    ) ?? (plan ? undefined : models.find((m) => m.kind === type && m.ready))
  const media = { image: currentMedia("image"), video: currentMedia("video") }
  const tabs = plan?.kinds ?? (["text", "image", "video"] as const).filter(
    (k) => session || k === "text" || media[k] || preview?.some(m => m.kind === k)
  )
  const kind = tabs.includes(requestedKind) ? requestedKind : "text"
  const explicit = kind === "text" ? plan?.explicit.model : plan?.explicit.mediaModels?.[kind]
  const unavailable = plan?.unavailable[0]
  const missing = plan?.unavailable.includes(kind)
  const selected = kind === "text" ? (inherited ? undefined : value?.model) : media[kind]?.id
  const needle = query.trim().toLocaleLowerCase()
  const cachedRows = preview?.filter(m => m.kind === kind && [m.name, m.group].join(" ").toLocaleLowerCase().includes(needle))
    .sort((a, b) => nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id))
  const visible = models
    .filter(
      (m) =>
        m.kind === kind &&
        (kind === "text" || m.ready) &&
        (!needle || [
          m.name,
          m.upstream,
          m.owner,
          m.group,
          modelDetails(m, branding.workspace_name, label).owner,
          label && label(groups.find(g => g.source === m.group)?.category ?? "shared"),
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(needle))
    )
    .sort(
      (a, b) => nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id)
    )
  const used = snapshot?.context?.used
  const size = [snapshot?.context?.size, model?.window].find(positiveCount)
  const ratio = positiveCount(used) && size ? used / size : undefined
  const level =
    ratio === undefined
      ? undefined
      : ratio >= 1
        ? "full"
        : ratio >= 0.8
          ? "high"
          : undefined
  const percentage = ratio === undefined ? "" : Math.round(ratio * 100) + "%"
  const contextLabel = positiveCount(used)
    ? "上下文：已用 " +
      Math.round(used).toLocaleString("zh-CN") +
      " / 容量 " +
      (size ? Math.round(size).toLocaleString("zh-CN") : "—") +
      " tokens" +
      (percentage ? "（" + percentage + "）" : "")
    : ""
  const cachedName = preview?.find(m => m.kind === "text" && m.id === value?.model)?.name
  const modelLabel =
    inherited ? "跟随专家" : model?.name || cachedName || value?.model || label?.("defaultModel") || (session ? "默认模型" : "选择模型")
  const mediaName = (type: "image" | "video") => media[type]?.name || (plan && value?.mediaModels?.[type])
  const warning = unavailable && kindName(unavailable) + " · " + plan.label("unavailable")
  const modelTitle = [
    warning,
    !session && model && !inherited
      ? modelDetails(model, branding.workspace_name, label).title
      : modelLabel,
    contextLabel,
    !session && !inherited && depth && (label ? label("depth") + ": " : "思考深度：") + depthLabel(depth, label, plan?.defaultLevel),
    !session && mediaName("image") && kindName("image") + ": " + mediaName("image"),
    !session && mediaName("video") && kindName("video") + ": " + mediaName("video"),
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <div className="ms-auto min-w-0 max-w-full">
      <Popover
        open={open}
        onOpenChange={(v, details) => {
          show(v)
          if (v) {
            setKind(unavailable ?? "text")
            if (!loading && (plan || chat?.modelActionHost?.contains(details.trigger ?? null))) reload()
          }
          search("")
        }}
      >
        {/* 在报错处打开同一个选择器，复用会话的写入锁、选中状态和切换回执。 */}
        {chat?.modelActionHost && createPortal(
          <PopoverTrigger disabled={disabled} render={<Button type="button" size="xs" variant="outline" className="text-foreground" />}>
            {t("modelMenu.select")}
          </PopoverTrigger>,
          chat.modelActionHost
        )}
        <PopoverTrigger
          ref={plan?.trigger}
          type="button"
          disabled={busy || planLocked}
          aria-label={(label ? label("select") + ": " : "选择模型：") + modelTitle}
          title={modelTitle}
          className="dw-model-trigger flex min-w-[3em] max-w-full items-center gap-1 rounded-[10px] px-2 text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:text-foreground"
        >
          {warning && <TriangleAlert size={14} className="shrink-0 text-destructive" aria-hidden="true" />}
          <bdi className="truncate">{warning || modelLabel}</bdi>
          {level && (
            <span
              aria-hidden="true"
              data-context-level={level}
              className="dw-context-dot size-1.5 shrink-0 rounded-full"
            />
          )}
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            aria-hidden="true"
            size={11}
            strokeWidth={1.8}
            className={
              "dw-model-chevron shrink-0 text-muted-foreground " +
              (open ? "rotate-180" : "")
            }
          />
        </PopoverTrigger>
        <PopoverContent
          side={session || plan ? "top" : "bottom"}
          align="end"
          sideOffset={8}
          collisionAvoidance={
            session
              ? undefined
              : { side: "flip", align: "shift", fallbackAxisSide: "none" }
          }
          aria-label={label?.("select") ?? "模型选择"}
          aria-busy={busy || loading}
          data-new={!session || undefined}
          data-plan={!!plan || undefined}
          data-kinds={tabs.length > 1 || undefined}
          className="dw-model-popup w-[340px] max-w-[calc(100vw-16px)] gap-0 overflow-y-auto overscroll-contain p-1.5"
        >
          {!busy && blocked && (
            <p
              role="note"
              className="mx-1 mb-1.5 mt-0.5 shrink-0 rounded-[9px] bg-muted px-[9px] py-1.5 text-xs leading-[1.45] text-muted-foreground"
            >
              {blocked === "running"
                ? "任务执行中，结束后才能切换模型和思考深度"
                : "当前只能查看模型，不能修改设置。"}
            </p>
          )}
          <div className="dw-model-categories">
            {tabs.length > 1 && (
              <Tabs
                value={kind}
                onValueChange={(k) => {
                  setKind(k as keyof typeof kinds)
                  search("")
                  if (listRef.current) listRef.current.scrollTop = 0
                }}
                className="shrink-0 gap-0"
              >
                <TabsList
                  activateOnFocus
                  className="dw-model-tabs relative isolate mx-1 mb-1.5 mt-0.5 flex w-auto"
                  aria-label={label?.("kind") ?? "模型用途"}
                  onKeyDown={(e) => {
                    if (
                      ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
                    )
                      e.stopPropagation()
                  }}
                >
                  <BaseTabs.Indicator
                    aria-hidden="true"
                    className="dw-model-tab-indicator rounded-md bg-background shadow-sm dark:border dark:border-input dark:bg-input/30"
                  />
                  {tabs.map((k) => (
                    <TabsTrigger
                      key={k}
                      value={k}
                      id={panelId + "-" + k}
                      aria-controls={panelId}
                    >
                      {kindName(k)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            )}
            <div
              id={panelId}
              role={tabs.length > 1 ? "tabpanel" : undefined}
              aria-labelledby={
                tabs.length > 1 ? panelId + "-" + kind : undefined
              }
              className="flex min-h-0 flex-auto flex-col"
            >
              <label className="dw-model-search mx-1 mb-2 mt-0.5 flex h-7 shrink-0 items-center rounded-lg border bg-background px-2.5 focus-within:border-ring">
                <input
                  aria-label={label?.("search") ?? "搜索模型"}
                  placeholder={label?.("search") ?? "搜索模型"}
                  className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-xs outline-none"
                  value={query}
                  onChange={(e) => {
                    search(e.target.value)
                    if (listRef.current) listRef.current.scrollTop = 0
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown" && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      const popup = e.currentTarget.closest('[data-slot="popover-content"]')
                      const next =
                        listRef.current?.querySelector<HTMLButtonElement>(
                          "button:enabled"
                        ) ??
                        popup?.querySelector<HTMLElement>(".dw-depth input:checked:enabled, .dw-depth [data-slot=select-trigger]:enabled") ??
                        (plan ? popup?.querySelector<HTMLButtonElement>("[data-model-retry]:enabled, [data-model-manage]:enabled") : undefined)
                      next?.focus()
                    }
                    if (e.key !== "Escape" && e.key !== "Tab")
                      e.stopPropagation()
                  }}
                />
                {refreshingPlan && <span role="status" className="shrink-0">
                  <LoaderCircle aria-hidden="true" className="size-3 motion-safe:animate-spin" />
                  <span className="sr-only">{label?.("loading")}</span>
                </span>}
              </label>
              <div ref={listRef} className="dw-model-list" onKeyDown={e => {
                if (!plan || e.nativeEvent.isComposing || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return
                const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"))
                const index = items.findIndex(item => item === e.target)
                if (index === -1) return
                e.preventDefault()
                e.stopPropagation()
                const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : index + (e.key === "ArrowUp" ? -1 : 1)
                if (next < 0) e.currentTarget.parentElement?.querySelector("input")?.focus()
                else items[next]?.focus()
              }}>
                {plan && explicit && (!query.trim() || missing) && <>
                  {missing && <div role="status" className="px-2.5 py-1 text-xs text-destructive [overflow-wrap:anywhere]">
                    {plan.label("unavailable")} · <bdi>{explicit}</bdi>
                  </div>}
                  <Button type="button" variant="ghost" disabled={disabled} className="h-auto min-h-9 w-full justify-start whitespace-normal rounded-lg px-2.5 py-2 text-start font-normal"
                    onClick={async () => {
                      if (await choose(kind === "text" ? { model: "" } : { mediaModels: { [kind]: "" } })) show(false)
                    }}>{plan.label("reset." + kind)}</Button>
                </>}
                {!!preview?.length && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
                  {loading ? "正在核对模型目录…" : "上次同步的模型，仅供查看"}
                </p>}
                <div className="dw-model-grid">
                  {groups.map(({ source, title, category }) => {
                    const rows = visible.filter((m) => m.group === source)
                    const cached = cachedRows?.filter(m => m.group === source)
                    return (
                      (rows.length > 0 || !!cached?.length) && (
                        <section
                          key={category}
                          className="dw-model-group"
                          aria-label={label?.(category) ?? title}
                        >
                          <h3>{label?.(category) ?? title}</h3>
                          {cached?.map(m => (
                            <button key={m.id} type="button" className="dw-model-row" data-category={category} disabled>
                              <span className="dw-model-icon" aria-hidden="true"><HugeiconsIcon icon={AiBrain01Icon} size={18} strokeWidth={1.6} /></span>
                              <span className="dw-model-name">{m.name}</span>
                            </button>
                          ))}
                          {rows.map((m) => (
                            <ModelRow
                              key={m.id}
                              model={m}
                              category={category}
                              workspace={branding.workspace_name}
                              label={label}
                              disabled={disabled || refreshingPlan}
                              selected={selected === m.id}
                              onSelect={async () => {
                                if (refreshingPlan || disabled || !m.ready) return
                                if (kind === "text" && !inherited && m.id === value?.model) {
                                  show(false)
                                  return
                                }
                                if (
                                  await choose(
                                    kind === "text"
                                      ? { model: m.id }
                                      : { mediaModels: { [kind]: m.id } }
                                  )
                                )
                                  show(false)
                              }}
                            />
                          ))}
                        </section>
                      )
                    )
                  })}
                </div>
                {!visible.length && !cachedRows?.length && !(plan && error) && (
                  <p role="status" className="p-4 text-center text-xs text-muted-foreground">
                    {loading
                      ? label?.("loading") ?? "正在读取模型…"
                      : error
                        ? "目录暂不可用"
                        : query.trim()
                          ? label?.("noMatch") ?? "没有匹配的模型"
                          : label?.("empty") ?? "此分类暂无可选模型。个人模型可在桌面客户端的「设置 → 模型」中添加。"}
                  </p>
                )}
              </div>
            </div>
          </div>
          {kind === "text" && model && levels.length > 1 && (
            <DeviceThinkingDepth
              levels={levels}
              selectedLevel={depth}
              defaultLevel={plan?.defaultLevel}
              label={label}
              disabled={disabled || refreshingPlan || !model.ready}
              onSelect={level => plan ? plan.onEffort(level) : void choose({ thinking: thinkingFromLevel(level) })}
            />
          )}
          {kind === "text" && session && model && positiveCount(used) && (
            <>
              <div className="dw-context-divider" aria-hidden="true" />
              <section
                className="dw-context"
                data-context-level={level}
                aria-label={contextLabel}
              >
                <div className="dw-context-head">
                  <span>上下文</span>
                  <span
                    className="dw-context-value"
                    title={
                      contextLabel + "。会话最近一次统计的用量，不含当前草稿。"
                    }
                  >
                    {shortTokens(used)}
                    {size ? " / " + shortTokens(size) + " · " + percentage : ""}
                  </span>
                </div>
                {ratio !== undefined && (
                  <div className="dw-context-meter" aria-hidden="true">
                    <i style={{ width: Math.min(ratio, 1) * 100 + "%" }} />
                  </div>
                )}
                <div className="dw-context-foot">
                  <span>
                    {level
                      ? "快满了，压缩后可以继续长对话"
                      : "释放上下文空间，继续对话"}
                  </span>
                  <button
                    type="button"
                    disabled={disabled}
                    title={blocked === "running" ? "任务执行中不能压缩上下文，请先停止" : "压缩上下文"}
                    aria-label="压缩上下文"
                    onClick={() => { show(false); chat?.onCompact() }}
                  >
                    压缩
                  </button>
                </div>
              </section>
            </>
          )}
          {busy && (
            <small role="status" className="sr-only">
              正在切换…
            </small>
          )}
          {error && (
            <div role="alert" className="flex flex-wrap items-center gap-1 px-2 text-xs">
              {error}{" "}
              <Button variant="outline" size="xs" className="h-auto min-h-8 max-w-full whitespace-normal"
                type="button" data-model-retry=""
                disabled={loading}
                onClick={() => {
                  chat?.clearError()
                  reload()
                }}
              >
                {label?.("refresh") ?? "刷新目录"}
              </Button>
            </div>
          )}
          {plan?.onManage && <div className="dw-model-footer">
            <Button type="button" data-model-manage="" variant="ghost" size="sm" aria-haspopup="dialog" disabled={disabled}
              className="h-auto min-h-9 w-full justify-start whitespace-normal text-start"
              onClick={() => { show(false); plan.onManage?.() }}>
              <Settings aria-hidden="true" />{plan.label("manage")}
            </Button>
          </div>}
        </PopoverContent>
      </Popover>
    </div>
  )
}

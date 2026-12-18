import {
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Cancel01Icon,
  FilterHorizontalIcon,
  GridViewIcon,
  InformationCircleIcon,
  LockKeyIcon,
  Menu01Icon,
  MoreHorizontalIcon,
  PlusSignIcon,
  RefreshIcon,
  Share08Icon,
  Shield01Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Card, CardDescription } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { Field, FieldLabel } from "@/components/ui/field"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useAuth } from "@/hooks/use-auth"
import { useAppToast } from "@/components/animated-toast-provider"
import { beginDeviceAuthorization, restoreDeviceGrant } from "@/lib/workspace-oauth"
import { groups, title, WorkspaceAuthError, type Source } from "@/lib/workspace-experts"
import { groupRules, ruleClient, type Rule } from "@/lib/workspace-rules"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import { cn } from "@/lib/utils"
import { maskEmail, useIdentityPreference } from "./identity-preference"
import { ConnectorSharingDialog } from "./connector-sharing-dialog"
import { DeviceSkillContext } from "./device-skill-context"
import { ExpertSearch as ResourceSearch, LoadState, useExpertRead as useResourceRead } from "./expert-preview"
import { creator, Review } from "./workspace-expert-settings"
import { RuleEditor } from "./rule-editor"
import { useSettingCatalog } from "./use-setting-pages"

const sources = Object.keys(groups) as Source[]
const ruleHint = "让助理按你的习惯回答和做事，例如使用中文、先给结论或遵守项目规范。常用规则可默认启用，必选规则始终生效。"
const empty = { team: "暂无团队资源", mine: "暂无个人资源", shared: "暂无共享给你的资源" }
type Action = "share" | "view" | "edit" | "delete"
type Selection = { action: Action; item: Rule } | { action: "new" }
const noUpdates = () => () => {},
  noVersion = () => 0
export function RuleSettingsPanel() {
  const { user } = useAuth()
  return user && <Directory key={user.id} user={user.id} />
}
function Directory({ user }: { user: string }) {
  const [hidden] = useIdentityPreference()
  const { showToast } = useAppToast()
  const client = useMemo(() => ruleClient(() => restoreDeviceGrant(user)?.token, user), [user])
  const catalog = useSettingCatalog(user, "rule", client.catalog),
    policy = useResourceRead(client.policies)
  const device = useContext(DeviceSkillContext)
  const library =
    device?.skillConfig && device.canWrite && !device.connectionSignal?.aborted
      ? deviceSkillLibrary(device)
      : undefined
  const version = useSyncExternalStore(library?.subscribe ?? noUpdates, library?.snapshot ?? noVersion)
  useEffect(() => library?.watch(""), [library])
  useEffect(() => { void device?.defaultViews?.connect() }, [device])
  const prefs = useMemo(() => library?.rules("", ""), [library, version])
  const defaults = useMemo(() => {
    if (!prefs || prefs.error) return
    if (prefs.loading && !prefs.items.length) return library?.ruleDefaults()
    const values = new Set<string>(),
      available = new Set<string>()
    for (const item of prefs.items)
      if (!item.local) {
        if (!item.required) available.add(item.ref)
        const edit = prefs.defaultEdits.find(e => e.resource === item.id && e.status !== "failed")
        if (edit?.enabled ?? item.selected) values.add(item.ref)
      }
    return { values, available }
  }, [prefs, library])
  const [initial, setInitial] = useState<{ library: typeof library; values: Set<string> }>()
  useEffect(() => {
    if (defaults && !prefs?.loading && initial?.library !== library) setInitial({ library, values: defaults.values })
  }, [library, defaults, initial, prefs?.loading])
  const [source, select] = useState<Source>("team"),
    [query, search] = useState(""),
    [composing, compose] = useState<string>()
  const [only, filter] = useState(false),
    [list, layout] = useState(false),
    [limit, show] = useState(30)
  const [selection, open] = useState<Selection>(),
    [authError, fail] = useState<WorkspaceAuthError>(),
    [authorizing, authorize] = useState(false)
  const filterId = useId(),
    opener = useRef<HTMLElement | null>(null),
    create = useRef<HTMLButtonElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    root = useRef<HTMLDivElement>(null)
  const navigated = useRef(false)
  const keyword = useDeferredValue(composing ?? query)
  const { rows, counts } = useMemo(
    () =>
      groupRules(
        catalog.value ?? [],
        user,
        keyword,
        hidden,
        only,
        defaults?.values,
        initial?.library === library ? initial?.values : undefined
      ),
    [catalog.value, user, keyword, hidden, only, defaults, initial, library]
  )
  const write = policy.loading ? undefined : policy.value?.write
  const canWrite = write === "allow" || write === "approval"
  const writeDenied = write === "deny" ? "团队已禁止新建和修改个人规则。" : undefined
  const shareDenied = policy.value?.share === "deny" ? "团队已禁止新增共享，仍可取消已有共享。" : undefined
  const restriction = writeDenied
    ? shareDenied ? "禁止新建、修改或新增共享" : "禁止新建和修改"
    : shareDenied ? "禁止新增共享" : undefined
  const error =
    authError ??
    (catalog.error instanceof WorkspaceAuthError
      ? catalog.error
      : policy.error instanceof WorkspaceAuthError
        ? policy.error
        : undefined)
  const refresh = () => {
    catalog.reload()
    policy.reload()
    if (library) void library.refreshRules().catch(() => {})
  }
  const filtered = !!query || only
  const total = rows[source].length
  const more = total > limit
  const canObserve = typeof IntersectionObserver === "function"
  const partial = only && !defaults
  useEffect(() => {
    navigated.current = false
  }, [query])
  useEffect(() => {
    if (!query.trim() || composing !== undefined || keyword !== query || navigated.current) return
    if (!catalog.value || catalog.loading || partial) return
    navigated.current = true
    if (!counts[source]) select(sources.find((s) => counts[s]) ?? source)
  }, [source, query, composing, keyword, counts, catalog.value, catalog.loading, partial])
  useEffect(() => {
    show(30)
    const el = root.current?.closest("[data-settings-section]")
    if (el) el.scrollTop = 0
  }, [source, keyword, only])
  useEffect(() => {
    const el = bottom.current
    if (!el || !more || !canObserve || keyword !== query || partial) return
    let consumed = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (!consumed && entries.some((e) => e.isIntersecting)) {
          consumed = true
          observer.disconnect()
          show((n) => Math.min(total, n + 30))
        }
      },
      { root: el.closest("[data-settings-section]"), rootMargin: "0px 0px 160px" }
    )
    observer.observe(el)
    return () => {
      consumed = true
      observer.disconnect()
    }
  }, [more, limit, total, source, keyword, query, only, partial, canObserve])
  function clear() {
    search("")
    compose(undefined)
    filter(false)
  }
  function close(changed = false, created = false) {
    open(undefined)
    if (changed) refresh()
    if (created) {
      clear()
      select("mine")
      show(30)
      const el = root.current?.closest("[data-settings-section]")
      if (el) el.scrollTop = 0
    }
    requestAnimationFrame(() => {
      const el = opener.current
      ;(el?.isConnected ? el : create.current)?.focus({ preventScroll: true })
    })
  }
  const onAuth = useCallback((error: WorkspaceAuthError) => {
    open(undefined)
    fail(error)
  }, [])
  function choose(action: Action, item: Rule, target: HTMLElement) {
    opener.current = target
    open({ action, item })
  }
  const selected = selection && "item" in selection ? selection.item : undefined
  return (
    <div ref={root} className="min-w-0 space-y-6 text-sm [container-type:inline-size]">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-[min(100%,180px)] flex-1 items-center gap-1.5 [container-type:inline-size]">
          <h2 className="max-w-[calc(100%-30px)] shrink-0 text-2xl font-semibold [@container(max-width:340px)]:shrink">
            规则
          </h2>
          <Popover>
            <PopoverTrigger
              openOnHover
              render={
                <Button
                  variant="ghost"
                  size={restriction ? "xs" : "icon-xs"}
                  aria-label={restriction ? restriction + " · 规则使用说明" : "规则使用说明"}
                  aria-description={ruleHint}
                  className={restriction ? "h-auto min-h-6 min-w-0 shrink border-0 bg-muted px-[7px] text-start [@container(max-width:340px)]:shrink-0" : "text-muted-foreground"}
                />
              }
            >
              <HugeiconsIcon icon={restriction ? LockKeyIcon : InformationCircleIcon} className="size-4" aria-hidden="true" />
              {restriction && (
                <>
                  <span className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere] [@container(max-width:340px)]:hidden">{restriction}</span>
                  <span className="hidden [@container(max-width:340px)]:block">操作受限</span>
                </>
              )}
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={8} aria-label="规则使用说明" className="w-80 max-w-[calc(100vw-2rem)] gap-2 text-sm leading-relaxed">
              <div role="status" className="space-y-1 text-muted-foreground empty:hidden">
                {writeDenied && <p>{writeDenied}</p>}
                {write === "approval" && <p>新建和修改规则需要管理员审核。</p>}
                {shareDenied && <p>{shareDenied}</p>}
                {policy.value?.share === "approval" && <p>新增共享需要管理员审核。</p>}
              </div>
              <p>{ruleHint}</p>
              <p>开关只影响新对话，未设置时可随专家启用。单次对话可在「＋ → 规则」调整。</p>
            </PopoverContent>
          </Popover>
        </div>
        <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            title="刷新规则"
            aria-label="刷新规则"
            loading={catalog.loading}
            disabled={!!prefs?.changingDefault}
            onClick={refresh}
          >
            {!catalog.loading && <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" />}
          </Button>
          <Button
            ref={create}
            variant="secondary"
            size="sm"
            aria-description={writeDenied}
            disabled={!canWrite || catalog.loading || !catalog.value || !!error}
            onClick={(e) => {
              opener.current = e.currentTarget
              open({ action: "new" })
            }}
          >
            <HugeiconsIcon icon={writeDenied ? LockKeyIcon : PlusSignIcon} className="size-3.5" aria-hidden="true" />
            新建规则
          </Button>
        </div>
      </header>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          {error.message}
          <Button
            size="sm"
            loading={authorizing}
            onClick={async () => {
              authorize(true)
              try {
                window.location.assign(await beginDeviceAuthorization(user))
              } catch {
                authorize(false)
                fail(new WorkspaceAuthError("无法打开工作台授权页。"))
              }
            }}
          >
            授权工作台
          </Button>
        </div>
      ) : !catalog.value ? (
        <LoadState {...catalog} />
      ) : (
        <>
          {!policy.loading && (!policy.value || write === "unknown" || policy.value.share === "unknown") && (
            <div role="alert" className="flex items-center gap-2 text-sm">
              未能确认团队权限
              <Button variant="link" size="xs" onClick={policy.reload}>
                重试
              </Button>
            </div>
          )}
          {prefs?.error && (
            <div role="alert" className="flex items-center gap-2 text-sm">
              {prefs.error}
              <Button variant="link" size="xs" onClick={() => void library?.refreshRules().catch(() => {})}>
                重试
              </Button>
            </div>
          )}
          <Tabs
            value={source}
            onValueChange={(value) => {
              if (sources.includes(value as Source)) {
                navigated.current = true
                select(value as Source)
              }
            }}
            className="min-w-0 flex-col gap-6"
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-5 gap-y-3">
              <TabsList
                aria-label="资源分类"
                className="min-w-0 max-w-full rounded-[9px] border [@container(max-width:400px)]:!h-auto [@container(max-width:400px)]:min-h-9 [@container(max-width:400px)]:w-full [@container(max-width:400px)]:items-stretch"
              >
                {sources.map((s) => (
                  <TabsTrigger
                    key={s}
                    value={s}
                    aria-label={groups[s]}
                    className="min-w-0 flex-auto gap-1.5 px-2.5 [@container(max-width:400px)]:h-auto [@container(max-width:400px)]:min-h-[30px] [@container(max-width:400px)]:gap-1 [@container(max-width:400px)]:whitespace-normal [@container(max-width:400px)]:px-1.5 [@container(max-width:400px)]:text-center"
                  >
                    {groups[s]}
                    <span aria-hidden="true" className="min-w-[1.5em] truncate text-center text-xs tabular-nums text-muted-foreground">
                      {partial ? "…" : counts[s]}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
              <div className="ms-auto flex min-w-0 max-w-full items-center justify-end gap-2 [@container(max-width:640px)]:ms-0 [@container(max-width:640px)]:w-full">
                {(catalog.value.length > 0 || filtered) && (
                  <>
                    <ResourceSearch
                      label="搜索规则名称或内容"
                      query={query}
                      change={search}
                      compose={compose}
                      className="w-[190px] [@container(max-width:640px)]:w-auto [@container(max-width:640px)]:flex-1"
                    />
                    <Popover>
                      <PopoverTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label="筛选资源"
                            className={cn("relative text-muted-foreground", only && "bg-muted text-foreground")}
                          />
                        }
                      >
                        <HugeiconsIcon icon={FilterHorizontalIcon} size={18} />
                        {only && <span className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" />}
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] p-3">
                        <Field orientation="horizontal" className="justify-between gap-3">
                          <FieldLabel htmlFor={filterId} className="font-normal">
                            仅看默认启用
                          </FieldLabel>
                          <Switch
                            id={filterId}
                            checked={only}
                            disabled={!defaults && !only}
                            onCheckedChange={filter}
                          />
                        </Field>
                        {!library && (
                          <p className="text-xs text-muted-foreground">连接并授权设备后可查看新对话默认设置。</p>
                        )}
                      </PopoverContent>
                    </Popover>
                  </>
                )}
                <div role="group" aria-label="目录布局" className="flex shrink-0 gap-0.5 border-s ps-2">
                  {[true, false].map((compact) => {
                    const name = compact ? "紧凑列表" : "双列卡片"
                    return (
                      <Tooltip key={name}>
                        <TooltipTrigger
                          render={
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={name}
                              aria-pressed={compact === list}
                              className="size-[29px] text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                              onClick={() => layout(compact)}
                            />
                          }
                        >
                          <HugeiconsIcon icon={compact ? Menu01Icon : GridViewIcon} size={16} />
                        </TooltipTrigger>
                        <TooltipContent>{name}</TooltipContent>
                      </Tooltip>
                    )
                  })}
                </div>
              </div>
            </div>
            {filtered && (
              <div className="-mt-3 flex flex-wrap items-center gap-2">
                {only && (
                  <Button size="xs" variant="secondary" className="gap-2 bg-muted" onClick={() => filter(false)}>
                    仅看默认启用
                    <HugeiconsIcon icon={Cancel01Icon} size={12} />
                  </Button>
                )}
                <Button size="xs" variant="ghost" className="h-[26px] text-muted-foreground" onClick={clear}>
                  清除筛选
                </Button>
              </div>
            )}
            {sources.map((s) => (
              <TabsContent key={s} value={s} className="min-w-0">
                {s === source && (
                  <>
                    {partial ? (
                      <p role="status" className="text-sm text-muted-foreground">
                        {prefs?.loading ? "正在读取默认设置…" : "无法确认默认设置"}
                      </p>
                    ) : !rows[s].length ? (
                      <Empty role="status" className="min-h-[260px] px-6 py-12">
                        <EmptyHeader>
                          <EmptyTitle className="text-sm font-normal tracking-normal text-muted-foreground">
                            {filtered ? "没有匹配的资源" : empty[s]}
                          </EmptyTitle>
                        </EmptyHeader>
                      </Empty>
                    ) : (
                      <ul
                        aria-label={groups[s] + "规则"}
                        className={cn(
                          "grid min-w-0 grid-cols-1",
                          list ? "gap-1" : "gap-4 [@container(min-width:641px)]:grid-cols-2"
                        )}
                      >
                        {rows[s].slice(0, limit).map((item) => {
                          const name = title(item),
                            mine = s === "mine",
                            draft = item.has_effective_content === false
                          const owner = creator(item, hidden) || "未提供",
                            email = item.user?.email?.trim(),
                            mail = email && (hidden ? maskEmail(email) : email)
                          const shared = [
                            item.sharedUserCount ? item.sharedUserCount + " 人" : "",
                            item.sharedGroupCount ? item.sharedGroupCount + " 个分组" : "",
                          ]
                            .filter(Boolean)
                            .join("、")
                          const key = "rule/server/" + item.id,
                            edit = prefs?.defaultEdits.find(e => e.resource === key),
                            checked = defaults?.available.has(item.id) ? defaults.values.has(item.id) : undefined,
                            label = "在新对话中默认启用 " + name,
                            hint = !library
                              ? "连接并授权设备后可设置默认规则"
                              : prefs?.loading
                                ? "正在读取默认设置…"
                                : "请刷新设备规则目录，核实默认设置"
                          return (
                            <li key={item.id} className="min-w-0">
                              <Card
                                className={cn(
                                  "grid h-full min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] gap-2.5 bg-transparent shadow-none ring-0 transition-colors motion-reduce:transition-none",
                                  list
                                    ? "grid-rows-[auto_auto_auto] gap-y-[3px] rounded-none border-b px-1 py-3.5 hover:rounded-[10px] hover:bg-muted focus-within:rounded-[10px] focus-within:bg-muted [@container(min-width:641px)]:grid-cols-[2rem_minmax(0,1fr)_136px_auto] [@container(min-width:641px)]:grid-rows-[auto_auto] [@container(min-width:641px)]:gap-x-4 [@container(min-width:641px)]:px-2"
                                    : "grid-rows-[auto_1fr_auto] rounded-[14px] border border-border/70 p-4 hover:border-border focus-within:border-border"
                                )}
                              >
                                <div
                                  className={cn(
                                    "grid size-8 place-items-center rounded-lg bg-muted text-muted-foreground",
                                    list && "row-span-full mt-0.5 self-start"
                                  )}
                                >
                                  <HugeiconsIcon icon={Shield01Icon} size={20} />
                                </div>
                                <div className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-center gap-1.5 self-center">
                                  <h3 className="flex min-w-0 max-w-full">
                                    <Button
                                      variant="link"
                                      title={name}
                                      aria-label={name}
                                      aria-haspopup="dialog"
                                      disabled={catalog.loading || (draft && !canWrite)}
                                      onClick={(e) =>
                                        choose(mine && canWrite ? "edit" : "view", item, e.currentTarget)
                                      }
                                      className="h-auto min-w-0 max-w-full cursor-pointer justify-start whitespace-normal border-0 p-0 text-start text-foreground hover:no-underline"
                                    >
                                      <span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span>
                                    </Button>
                                  </h3>
                                  <Review item={item} />
                                </div>
                                <CardDescription
                                  className={cn(
                                    "row-start-2 min-w-0 select-text text-xs [overflow-wrap:anywhere]",
                                    list
                                      ? "col-start-2 -col-end-1 line-clamp-1 [@container(min-width:641px)]:col-end-3"
                                      : "col-span-full line-clamp-2"
                                  )}
                                >
                                  {draft ? "尚未发布" : item.content}
                                </CardDescription>
                                {mine && (
                                  <div
                                    className={cn(
                                      "col-start-3 row-start-1 flex items-center justify-self-end self-start gap-0.5 text-muted-foreground",
                                      list &&
                                        "[@container(min-width:641px)]:col-start-4 [@container(min-width:641px)]:row-span-2 [@container(min-width:641px)]:self-center"
                                    )}
                                  >
                                    <Tooltip>
                                      <TooltipTrigger
                                        render={
                                          <Button
                                            variant="ghost"
                                            size="icon-sm"
                                            aria-label={"共享“" + name + "”"}
                                            aria-description={shareDenied}
                                            disabled={catalog.loading}
                                            onClick={(e) => choose("share", item, e.currentTarget)}
                                          />
                                        }
                                      >
                                        <HugeiconsIcon icon={Share08Icon} size={16} />
                                      </TooltipTrigger>
                                      <TooltipContent>{shareDenied ?? "共享规则"}</TooltipContent>
                                    </Tooltip>
                                    {(canWrite || !draft) && (
                                      <DropdownMenu>
                                        <DropdownMenuTrigger
                                          render={
                                            <Button
                                              size="icon-sm"
                                              variant="ghost"
                                              aria-label={"管理“" + name + "”"}
                                              disabled={catalog.loading}
                                              onFocus={(e) => {
                                                opener.current = e.currentTarget
                                              }}
                                            />
                                          }
                                        >
                                          <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end" className="min-w-40">
                                          {canWrite && (
                                            <DropdownMenuItem onClick={() => open({ action: "edit", item })}>
                                              编辑
                                            </DropdownMenuItem>
                                          )}
                                          {canWrite && !draft && <DropdownMenuSeparator />}
                                          {!draft && (
                                            <DropdownMenuItem
                                              variant="destructive"
                                              onClick={() => open({ action: "delete", item })}
                                            >
                                              删除
                                            </DropdownMenuItem>
                                          )}
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    )}
                                  </div>
                                )}
                                <div
                                  className={cn(
                                    "row-start-3 flex min-h-6 min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground [@container(max-width:400px)]:gap-x-3",
                                    list
                                      ? "col-start-2 -col-end-1 pt-1 [@container(min-width:641px)]:col-start-3 [@container(min-width:641px)]:col-end-4 [@container(min-width:641px)]:row-start-1 [@container(min-width:641px)]:row-end-3 [@container(min-width:641px)]:grid [@container(min-width:641px)]:grid-cols-[minmax(0,1fr)_auto] [@container(min-width:641px)]:self-center [@container(min-width:641px)]:gap-5 [@container(min-width:641px)]:pt-0"
                                      : "col-span-full"
                                  )}
                                >
                                  <div className={cn("flex min-w-0 flex-[1_1_80px] flex-wrap items-center", list ? "gap-0.5" : "gap-x-1.5 gap-y-1")}>
                                    <Tooltip>
                                      <TooltipTrigger
                                        render={
                                          <span
                                            tabIndex={0}
                                            className="max-w-full truncate rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
                                            aria-label={"创建者：" + owner}
                                          />
                                        }
                                      >
                                        {owner}
                                      </TooltipTrigger>
                                      <TooltipContent className="max-w-64 break-all">
                                        创建者：{owner}
                                        {mail && mail !== owner && <p>{mail}</p>}
                                      </TooltipContent>
                                    </Tooltip>
                                    {shared && (
                                      <span className="truncate" title={"已共享给 " + shared}>
                                        已共享给 {shared}
                                      </span>
                                    )}
                                  </div>
                                  {!draft && (
                                    <div className="ms-auto flex items-center justify-end px-1">
                                      {edit?.status === "failed" && <span role="status" className="me-2 text-xs text-destructive">未保存，请重试</span>}
                                      {edit?.status === "unknown" && <Button size="xs" variant="outline" className="me-2" onClick={() => void library?.retryDefault("rule", item.id)}>核对状态</Button>}
                                      {item.required ? (
                                        <span className="shrink-0">必选</span>
                                      ) : checked === undefined ? (
                                        <Tooltip>
                                          <TooltipTrigger render={<span tabIndex={0} className="shrink-0" />}>
                                            <span className="sr-only">{name} · </span>待核实
                                          </TooltipTrigger>
                                          <TooltipContent>{hint}</TooltipContent>
                                        </Tooltip>
                                      ) : (
                                        <Tooltip>
                                          <TooltipTrigger
                                            data-slot="switch"
                                            render={
                                              <Switch
                                                size="sm"
                                                className="cursor-pointer data-disabled:cursor-not-allowed"
                                                aria-label={label}
                                                checked={checked}
                                                disabled={prefs?.loading || !!prefs?.changingDefault || edit?.status === "unknown" || edit?.status === "saving" || catalog.loading}
                                                aria-busy={prefs?.changingDefault === key || edit?.status === "saving"}
                                                onCheckedChange={(enabled) => {
                                                  void library?.changeRuleDefault(key, enabled).catch(() => {})
                                                }}
                                              />
                                            }
                                          />
                                          <TooltipContent className="[overflow-wrap:anywhere]">{label}</TooltipContent>
                                        </Tooltip>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </Card>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                    {more && !partial && (canObserve ? (
                      <div ref={bottom} aria-hidden="true" className="mt-3 h-px" />
                    ) : (
                      <Button className="mx-auto mt-3 flex" variant="ghost" size="sm" onClick={() => show((n) => Math.min(total, n + 30))}>
                        显示更多
                      </Button>
                    ))}
                  </>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </>
      )}
      {selection?.action === "share" && selected ? (
        <ConnectorSharingDialog
          key={selected.id}
          kind="rule"
          service={selected}
          title={title(selected)}
          user={user}
          hidden={hidden}
          client={client}
          policy={policy.value?.share}
          checkingPolicy={policy.loading}
          reloadRules={policy.reload}
          onWorkspaceAuthError={onAuth}
          onClose={close}
        />
      ) : (
        selection && (
          <RuleEditor
            key={selected?.id ?? "new"}
            item={selected}
            client={client}
            removing={selection.action === "delete"}
            view={selection.action === "view"}
            approval={write === "approval"}
            onAuth={onAuth}
            onClose={close}
            onSuccess={(message, created) => {
              showToast({ status: "success", title: message })
              close(true, created)
            }}
          />
        )
      )}
    </div>
  )
}

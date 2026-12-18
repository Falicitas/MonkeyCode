import { useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import { DeviceSkillContext } from "./device-skill-context"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  FilterHorizontalIcon,
  GridViewIcon,
  InformationCircleIcon,
  Menu01Icon,
  MoreHorizontalIcon,
  PlusSignIcon,
  RefreshIcon,
  Share08Icon,
  FileZipIcon,
  PencilEdit02Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Badge, badgeVariants } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogDescription } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Popover, PopoverContent, PopoverTrigger, PopoverTitle } from "@/components/ui/popover"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { useAuth } from "@/hooks/use-auth"
import { useAppToast } from "@/components/animated-toast-provider"
import { beginDeviceAuthorization, restoreDeviceGrant } from "@/lib/workspace-oauth"
import {
  category,
  description,
  expertClient,
  groupExperts,
  groups,
  issueText,
  matches,
  title,
  WorkspaceAuthError,
  type CatalogItem,
  type ExpertClient,
  type Source,
} from "@/lib/workspace-experts"
import { cn } from "@/lib/utils"
import { maskEmail, maskName, useIdentityPreference } from "./identity-preference"
import { ConnectorSharingDialog, ReviewTicket } from "./connector-sharing-dialog"
import { ExpertAvatar, ExpertSearch, ExpertDetails, LoadState, useExpertRead } from "./expert-preview"
import { useSettingCatalog } from "./use-setting-pages"
import { ExpertEditor } from "./expert-editor"
import { ExpertImport } from "./expert-import"

const sources = Object.keys(groups) as Source[]
type Action = "view" | "edit" | "delete" | "share"
type Selection =
  { action: Action; item: CatalogItem } | { action: "new" | "manual" } | { action: "import"; file: File }
export function creator(item: CatalogItem, hidden: boolean) {
  const name = item.user?.name?.trim(),
    email = item.user?.email?.trim()
  return name ? (hidden ? maskName(name) : name) : email ? (hidden ? maskEmail(email) : email) : undefined
}
export function Review({ item }: { item: CatalogItem }) {
  const rejected = item.review_status === "rejected"
  if (!rejected && item.review_status !== "pending") return null
  const label = rejected ? "未通过" : "审核中"
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label + "：" + title(item)}
        render={
          <Button
            size="xs"
            variant="ghost"
            className={cn(
              badgeVariants({ variant: rejected ? "destructive" : "amber" }),
              "h-auto rounded-full px-2 py-1"
            )}
          />
        }
      >
        {label}
        <HugeiconsIcon icon={ArrowDown01Icon} size={12} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[min(70dvh,var(--available-height))] w-72 max-w-[calc(100vw-2rem)] gap-2 overflow-auto [overflow-wrap:anywhere]"
      >
        <PopoverTitle>{label}</PopoverTitle>
        {item.reason && <p className="text-sm">{item.reason}</p>}
        {item.approval_id && <ReviewTicket id={item.approval_id} />}
      </PopoverContent>
    </Popover>
  )
}
type TagProps = {
  client: ExpertClient
  items: CatalogItem[]
  keyword: string
  hidden: boolean
  selected: string[]
  change: (ids: string[]) => void
}
function ExpertTags({ client, items, keyword, hidden, selected, change }: TagProps) {
  const catalog = useExpertRead(client.tags)
  const [query, set] = useState("")
  const [limit, show] = useState(30)
  const scroll = useRef<HTMLDivElement>(null)
  const counts = useMemo(() => {
    const result = new Map([["untagged", 0]])
    for (const item of items) {
      if (item.ownership_type !== "system") continue
      // 先按关键词统计，后按选中标签过滤。零匹配的已有标签仍可见。
      const count = matches(item, keyword, hidden) ? 1 : 0
      for (const { id } of item.tags?.length ? item.tags : [{ id: "untagged" }])
        result.set(id, (result.get(id) ?? 0) + count)
    }
    return result
  }, [items, keyword, hidden])
  const shown = [{ id: "untagged", name: "未标记" }, ...(catalog.value ?? [])].filter(
    (tag) => counts.has(tag.id) && tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  )
  return <>
    <Input type="search" aria-label="搜索标签" placeholder="搜索标签" value={query} onChange={e => {
      set(e.target.value)
      show(30)
      if (scroll.current) scroll.current.scrollTop = 0
    }} />
    <div ref={scroll} className="-me-3 min-h-0 max-h-64 space-y-1 overflow-y-auto overscroll-contain pe-3 [scrollbar-gutter:stable]"
      onScroll={e => {
        const node = e.currentTarget
        if (node.scrollHeight - node.scrollTop - node.clientHeight <= 48 && limit < shown.length) show(limit + 30)
      }}>
      {!catalog.value ? <LoadState {...catalog} /> : !shown.length ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">没有匹配的标签</p>
      ) : shown.slice(0, limit).map(tag => (
        <label key={tag.id} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 hover:bg-accent">
          <Checkbox checked={selected.includes(tag.id)} onCheckedChange={checked =>
            change(checked ? [...selected, tag.id] : selected.filter(id => id !== tag.id))
          } />
          <span className="min-w-0 flex-1 truncate" title={tag.name}>{tag.name}</span>
          <span className="text-xs tabular-nums text-muted-foreground">{counts.get(tag.id)}</span>
        </label>
      ))}
    </div>
    {!!selected.length && <Button size="sm" variant="ghost" onClick={() => change([])}>清除筛选</Button>}
  </>
}
function TagFilter(props: TagProps) {
  const active = props.selected.length > 0
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            title="筛选专家"
            aria-label="筛选专家"
            className={cn("relative text-muted-foreground", active && "bg-muted text-foreground")}
          />
        }
      >
        <HugeiconsIcon icon={FilterHorizontalIcon} size={16} />
        {active && <span className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" />}
      </PopoverTrigger>
      <PopoverContent align="end" data-workspace-settings="" className="max-h-[min(80dvh,var(--available-height))] w-72 max-w-[calc(100vw-2rem)] gap-3 rounded-2xl p-3">
        <PopoverTitle className="sr-only">筛选专家标签</PopoverTitle>
        <ExpertTags {...props} />
      </PopoverContent>
    </Popover>
  )
}
export function ExpertSettingsPanel() {
  const { user } = useAuth()
  return user && <Directory key={user.id} user={user.id} />
}
function Directory({ user }: { user: string }) {
  const device = useContext(DeviceSkillContext)
  const [hidden] = useIdentityPreference()
  const { showToast } = useAppToast()
  const client = useMemo(() => expertClient(() => restoreDeviceGrant(user)?.token, user), [user])
  const catalog = useSettingCatalog(
    user,
    "expert",
    useCallback((signal: AbortSignal) => client.catalog("experts", signal), [client])
  )
  const policy = useExpertRead(client.policies)
  const write = policy.loading ? undefined : policy.value?.write
  const canWrite = write === "allow" || write === "approval"
  const [authError, setAuthError] = useState<WorkspaceAuthError>()
  const [authorizing, setAuthorizing] = useState(false)
  const [source, select] = useState<Source>("team")
  const [list, layout] = useState(false)
  const [query, search] = useState("")
  const [composing, compose] = useState<string>()
  const keyword = useDeferredValue(composing ?? query)
  const [tags, filter] = useState<string[]>([])
  const [limit, show] = useState(30)
  const [selection, open] = useState<Selection>()
  const opener = useRef<HTMLElement | null>(null)
  const create = useRef<HTMLButtonElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const navigated = useRef("")
  const rows = useMemo(
    () => groupExperts(catalog.value ?? [], user, keyword, tags, hidden),
    [catalog.value, user, keyword, tags, hidden]
  )
  const teamTotal = !keyword.trim() && tags.length ? catalog.value?.filter(item => category(item, user) === "team").length : undefined
  useEffect(() => {
    if (!catalog.value || navigated.current === keyword) return
    navigated.current = keyword
    if (keyword.trim() && !rows[source].length) select(sources.find((s) => rows[s].length) ?? source)
  }, [source, keyword, rows, catalog.value])
  useEffect(() => {
    show(30)
  }, [source, keyword, tags])
  function close(changed = false, created = false) {
    open(undefined)
    if (changed) {
      catalog.reload()
      policy.reload()
      if (device?.skillConfig && device.canWrite && !device.connectionSignal?.aborted) {
        void deviceSkillLibrary(device)
          .refreshExperts()
          .catch(() => {
            if (!device.connectionSignal?.aborted)
              showToast({ status: "error", title: "设备专家目录未同步，请在输入框刷新。" })
          })
      }
    }
    if (created) {
      search("")
      filter([])
      select("mine")
      show(30)
    }
    requestAnimationFrame(() => {
      ;(opener.current?.isConnected ? opener.current : create.current)?.focus({ preventScroll: true })
    })
  }
  const failAuth = useCallback((reason: WorkspaceAuthError) => {
    open(undefined)
    setAuthError(reason)
  }, [])
  const error =
    authError ?? catalog.error ?? (policy.error instanceof WorkspaceAuthError ? policy.error : undefined)
  const filtered = !!keyword.trim() || (source === "team" && tags.length > 0)
  const item = selection && "item" in selection ? selection.item : undefined
  const notice =
    write === "deny"
      ? "团队已禁止新建和修改个人专家。"
      : write === "approval"
        ? "新建和修改专家需要管理员审核。"
        : undefined
  const sharePolicy = policy.value?.share
  const unknown = !policy.loading && (!policy.value || write === "unknown" || sharePolicy === "unknown")
  function choose(target: HTMLElement, action: Action, item: CatalogItem) {
    opener.current = target
    open({ item, action })
  }
  return (
    <div className="expert-directory min-w-0 space-y-6 [container-type:inline-size]" data-layout={list ? "list" : "cards"}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="text-2xl font-semibold">专家</h2>
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="专家使用说明"
                className="text-muted-foreground"
              />
            }
          >
            <HugeiconsIcon icon={InformationCircleIcon} size={16} />
          </PopoverTrigger>
          <PopoverContent align="start" className="max-w-[calc(100vw-2rem)] gap-2 text-sm">
            <p>在输入框选择专家，使用它的角色设定和关联资源。</p>
            {notice && <p>{notice}</p>}
            {sharePolicy === "approval" && <p>新增共享需要管理员审核。</p>}
            {sharePolicy === "deny" && <p>团队已禁止新增共享，仍可取消已有共享。</p>}
          </PopoverContent>
        </Popover>
        {unknown && !error && (
          <Button size="xs" variant="link" onClick={policy.reload}>
            权限未确认，重试
          </Button>
        )}
        {write === "deny" && <Badge variant="outline">操作受限</Badge>}
        <div className="ms-auto flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新专家"
            title="刷新专家"
            loading={catalog.loading}
            onClick={() => {
              setAuthError(undefined)
              catalog.reload()
              policy.reload()
            }}
          >
            {!catalog.loading && <HugeiconsIcon icon={RefreshIcon} size={16} />}
          </Button>
          <Button
            ref={create}
            size="sm"
            disabled={!canWrite || !catalog.value || catalog.loading || !!error}
            onClick={(e) => {
              opener.current = e.currentTarget
              open({ action: "new" })
            }}
          >
            <HugeiconsIcon icon={PlusSignIcon} size={16} />
            新建专家
          </Button>
        </div>
      </header>
      {error instanceof WorkspaceAuthError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          {error.message}
          <Button
            size="sm"
            loading={authorizing}
            onClick={async () => {
              setAuthorizing(true)
              try {
                window.location.assign(await beginDeviceAuthorization(user))
              } catch {
                setAuthorizing(false)
                setAuthError(new WorkspaceAuthError("无法打开工作台授权页。"))
              }
            }}
          >
            授权工作台
          </Button>
        </div>
      ) : !catalog.value ? (
        <LoadState {...catalog} />
      ) : (
        <Tabs
          value={source}
          onValueChange={(value) => {
            if (!sources.includes(value as Source)) return
            navigated.current = keyword
            select(value as Source)
            if (!query.trim()) filter([])
          }}
          className="min-w-0 flex-col gap-6"
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <TabsList
              aria-label="专家来源"
              className="max-w-full rounded-[9px] border [@container(max-width:400px)]:!h-auto [@container(max-width:400px)]:w-full"
            >
              {sources.map((s) => (
                <TabsTrigger
                  key={s}
                  value={s}
                  aria-label={groups[s]}
                  className="min-w-0 flex-auto gap-1.5 px-2.5 [@container(max-width:400px)]:h-auto [@container(max-width:400px)]:whitespace-normal [@container(max-width:400px)]:px-1"
                >
                  {groups[s]}
                  <span aria-hidden="true" className="text-xs tabular-nums text-muted-foreground">
                    {s === "team" ? teamTotal ?? rows[s].length : rows[s].length}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="ms-auto flex min-w-0 max-w-full items-center gap-2 [@container(max-width:640px)]:w-full">
              <ExpertSearch
                label="搜索专家名称或用途"
                query={query}
                change={search}
                compose={compose}
                className="expert-search w-[190px] [@container(max-width:640px)]:w-auto [@container(max-width:640px)]:flex-1"
              />
              {source === "team" && <TagFilter client={client} items={catalog.value} keyword={keyword} hidden={hidden} selected={tags} change={filter} />}
              <div role="group" aria-label="专家显示方式" className="flex shrink-0 gap-0.5 border-s ps-2">
                {[true, false].map(isList => {
                  const label = isList ? "列表视图" : "卡片视图"
                  return <Button key={label} variant="ghost" size="icon-sm" aria-pressed={list === isList}
                    className="text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                    aria-label={label} title={label} onClick={() => layout(isList)}>
                    <HugeiconsIcon icon={isList ? Menu01Icon : GridViewIcon} size={16} aria-hidden="true" />
                  </Button>
                })}
              </div>
            </div>
          </div>
          {filtered && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>找到 {rows[source].length} 位专家</span>
              <Button
                variant="link"
                size="xs"
                onClick={() => {
                  search("")
                  filter([])
                }}
              >
                重置筛选
              </Button>
            </div>
          )}
          {sources.map((s) => (
            <TabsContent key={s} value={s} className="min-w-0">
              {s === source &&
                (!rows[s].length ? (
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle className="text-sm font-normal tracking-normal text-muted-foreground">
                        {filtered
                          ? "没有匹配的专家"
                          : s === "team"
                            ? "暂无团队专家"
                            : s === "mine"
                              ? "还没有创建专家"
                              : "还没有人与你分享专家"}
                      </EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <>
                    <ul
                      className={cn(
                        "grid min-w-0 grid-cols-1",
                        list ? "gap-1" : "gap-4 [@container(min-width:641px)]:grid-cols-2"
                      )}
                      aria-label={groups[s] + "专家"}
                    >
                      {rows[s].slice(0, limit).map((row) => {
                        const mine = category(row, user) === "mine",
                          draft = row.has_effective_content === false
                        const name = title(row),
                          owner = creator(row, hidden)
                        const dependencyIssues = [
                          ...new Set(
                            row.issues?.filter((x) => x.code !== "knowledge_access_missing").map((x) => issueText(x.code))
                          ),
                        ]
                        const shared = [
                          row.sharedUserCount ? row.sharedUserCount + " 人" : "",
                          row.sharedGroupCount ? row.sharedGroupCount + " 个分组" : "",
                        ]
                          .filter(Boolean)
                          .join("、")
                        return (
                          <li key={row.id} className="expert-entry min-w-0 transition-colors motion-reduce:transition-none">
                              <ExpertAvatar client={client} id={row.id} path={row.avatar_path} />
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5 self-center">
                                <h3 className="min-w-0">
                                  <Button
                                    variant="link"
                                    title={name}
                                    aria-haspopup="dialog"
                                    disabled={catalog.loading || (draft && !canWrite)}
                                    onClick={(e) =>
                                      choose(e.currentTarget, mine && canWrite ? "edit" : "view", row)
                                    }
                                    className="expert-title h-auto max-w-full justify-start whitespace-normal p-0 text-start text-foreground hover:no-underline"
                                  >
                                    <span className="line-clamp-2 [overflow-wrap:anywhere]">{name}</span>
                                  </Button>
                                </h3>
                                {mine && <Review item={row} />}
                              </div>
                              <div className="expert-actions flex items-center gap-1">
                                {mine && (
                                  <>
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      aria-label={"共享 " + name}
                                      disabled={catalog.loading}
                                      title="共享"
                                      onClick={(e) => choose(e.currentTarget, "share", row)}
                                    >
                                      <HugeiconsIcon icon={Share08Icon} size={16} />
                                    </Button>
                                    {(canWrite || !draft) && (
                                      <DropdownMenu>
                                        <DropdownMenuTrigger
                                          render={
                                            <Button
                                              variant="ghost"
                                              size="icon-sm"
                                              aria-label={"更多操作：" + name}
                                              disabled={catalog.loading}
                                              onClick={(e) => {
                                                opener.current = e.currentTarget
                                              }}
                                            />
                                          }
                                        >
                                          <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end">
                                          {canWrite && (
                                            <DropdownMenuItem onClick={() => open({ action: "edit", item: row })}>
                                              编辑
                                            </DropdownMenuItem>
                                          )}
                                          {!draft && (
                                            <>
                                              <DropdownMenuItem onClick={() => open({ action: "view", item: row })}>
                                                查看详情
                                              </DropdownMenuItem>
                                              <DropdownMenuSeparator />
                                              <DropdownMenuItem
                                                variant="destructive"
                                                onClick={() => open({ action: "delete", item: row })}
                                              >
                                                删除
                                              </DropdownMenuItem>
                                            </>
                                          )}
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    )}
                                  </>
                                )}
                              </div>
                              <div className="expert-content flex min-w-0 flex-col gap-1.5">
                                {description(row) && (
                                  <p className="line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                                    {description(row)}
                                  </p>
                                )}
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden">
                                  {!draft && catalog.loading && row.available == null && !row.issues && (
                                    <Badge variant="outline">状态待确认</Badge>
                                  )}
                                  {row.issues?.some((x) => x.code === "knowledge_access_missing") && (
                                    <Badge variant="outline">部分知识库无权限</Badge>
                                  )}
                                  {!draft && row.available === false && (
                                    <Badge variant="outline" title={dependencyIssues.join("、") || undefined}>
                                      不可用
                                    </Badge>
                                  )}
                                  {!draft &&
                                    row.available !== false &&
                                    dependencyIssues.map((message) => (
                                      <Badge key={message} variant="outline">
                                        {message}
                                      </Badge>
                                    ))}
                                  {s === "team" &&
                                    row.tags?.slice(0, 3).map((t) => (
                                      <button
                                        type="button"
                                        className="expert-tag max-w-full truncate rounded-full px-2 text-xs text-muted-foreground focus-visible:outline-ring"
                                        key={t.id}
                                        title={t.name}
                                        onClick={() => filter([t.id])}
                                      >
                                        <span className="truncate">{t.name}</span>
                                      </button>
                                    ))}
                                  {s === "team" && row.tags && row.tags.length > 3 && (
                                    <span className="text-xs text-muted-foreground" title={row.tags.slice(3).map(t => t.name).join("、")}>+{row.tags.length - 3}</span>
                                  )}
                                </div>
                              </div>
                              {(owner || (mine && shared)) && (
                                <div className="expert-meta flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                  <span title={owner} className="truncate">
                                    {owner}
                                  </span>
                                  {mine && shared && <span>已共享给 {shared}</span>}
                                </div>
                              )}
                          </li>
                        )
                      })}
                    </ul>
                    {rows[s].length > limit && (
                      <Button variant="ghost" className="mt-4 w-full" onClick={() => show((n) => n + 30)}>
                        加载更多
                      </Button>
                    )}
                  </>
                ))}
            </TabsContent>
          ))}
        </Tabs>
      )}
      <input
        type="file"
        hidden
        ref={file}
        accept=".zip,application/zip"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ""
          if (f) open({ action: "import", file: f })
        }}
      />
      {selection?.action === "new" && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) close()
          }}
        >
          <DialogContent data-workspace-settings="" closeLabel="关闭新建专家">
            <DialogHeader>
              <DialogTitle>新建专家</DialogTitle>
              <DialogDescription className="sr-only">选择创建方式</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              {[
                {
                  icon: FileZipIcon,
                  label: "导入专家 ZIP 包",
                  description: "从 ZIP 文件导入专家和关联资源",
                  action: () => file.current?.click(),
                },
                {
                  icon: PencilEdit02Icon,
                  label: "手动创建专家",
                  description: "填写角色设定，选择需要的资源",
                  action: () => open({ action: "manual" }),
                },
              ].map((option) => (
                <Button
                  key={option.label}
                  variant="outline"
                  className="h-auto justify-start gap-3 whitespace-normal px-4 py-4 text-left"
                  onClick={option.action}
                >
                  <HugeiconsIcon icon={option.icon} className="size-5" />
                  <span className="min-w-0">
                    {option.label}
                    <span className="mt-1 block text-xs font-normal text-muted-foreground">
                      {option.description}
                    </span>
                  </span>
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {item && selection?.action === "view" && (
        <ExpertDetails
          key={item.id}
          client={client}
          item={item}
          owner={creator(item, hidden)}
          onClose={() => close()}
        />
      )}
      {item && selection?.action === "share" && (
        <ConnectorSharingDialog
          key={item.id}
          kind="expert"
          service={item}
          user={user}
          title={title(item)}
          hidden={hidden}
          client={client}
          policy={sharePolicy}
          checkingPolicy={policy.loading}
          reloadRules={policy.reload}
          onWorkspaceAuthError={failAuth}
          onClose={(changed) => close(changed)}
        />
      )}
      {(selection?.action === "manual" || selection?.action === "edit" || selection?.action === "delete") && (
        <ExpertEditor
          client={client}
          user={user}
          item={item}
          removing={selection.action === "delete"}
          approval={write === "approval"}
          onClose={close}
          onAuth={failAuth}
          onSuccess={(message, created) => {
            showToast({ status: "success", title: message })
            close(true, created)
          }}
        />
      )}
      {selection?.action === "import" && (
        <ExpertImport client={client} file={selection.file} onClose={close} onAuth={failAuth} />
      )}
    </div>
  )
}

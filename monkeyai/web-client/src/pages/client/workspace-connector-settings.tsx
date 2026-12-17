import {
  createContext,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react"
import type { AccessSetup } from "@/lib/device-connectors"
import { useSettingPages } from "./use-setting-pages"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  Cancel01Icon,
  FilterHorizontalIcon,
  GridViewIcon,
  InformationCircleIcon,
  LockKeyIcon,
  McpServerIcon,
  Menu01Icon,
  MoreHorizontalIcon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Share08Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from "@hugeicons/core-free-icons"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Spinner } from "@/components/ui/spinner"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge, badgeVariants } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Card, CardContent, CardDescription, CardFooter } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAppToast } from "@/components/animated-toast-provider"
import { useAuth } from "@/hooks/use-auth"
import { cn } from "@/lib/utils"
import { maskEmail, maskName, useIdentityPreference } from "./identity-preference"
import { beginDeviceAuthorization, restoreDeviceGrant } from "@/lib/workspace-oauth"
import {
  authorizationRecord,
  changeConnectorDefault,
  defaultConnectorAccount,
  readConnectorDefaults,
  type ConnectorDefaults,
  connectorClient,
  connectorPublicFieldIssue,
  connectorTestSummary,
  connectorSources,
  ConnectorFieldError,
  ConnectorRefreshRequired,
  type ConnectorAuth,
  type ConnectorEdit,
  type ConnectorPolicies,
  groupConnectors,
  untaggedConnector,
  type ConnectorSource,
  type ConnectorRow,
  presentation,
  WorkspaceAuthError,
  type Connector,
  type ConnectorClient,
} from "@/lib/workspace-connectors"
import { ConnectorDetail, useCredentialHeaders } from "./connector-detail"
import { ConnectorSharingDialog, ReviewTicket } from "./connector-sharing-dialog"
import { DeviceSkillContext } from "./device-skill-context"

export type ChatSetup = {
  id?: string
  account?: string
  create?: AccessSetup
  created: (receipt: { id: string; pending: boolean }) => void
  enable: (account: string) => Promise<void>
}
export const ChatSetupContext = createContext<ChatSetup | undefined>(undefined)
export function ConnectorSettingsPanel() {
  const { user } = useAuth()
  return user && <Directory key={user.id} user={user.id} />
}

export function ServiceIcon({
  service,
  client,
  size,
  className,
}: {
  service: Connector
  client: ConnectorClient
  size?: "lg"
  className?: string
}) {
  const [src, setSrc] = useState("")
  useEffect(() => {
    setSrc("")
    if (!service.icon_path) return
    const controller = new AbortController()
    let url = ""
    void client
      .icon(service, controller.signal)
      .then((blob) => {
        if (!controller.signal.aborted && blob.type.startsWith("image/")) {
          url = URL.createObjectURL(blob)
          setSrc(url)
        }
      })
      .catch(() => {})
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [service.id, service.icon_path, client])
  return (
    <Avatar
      aria-hidden="true"
      size={size}
      className={cn("overflow-hidden rounded-lg bg-muted after:rounded-lg", className)}
    >
      {src && <AvatarImage src={src} alt="" draggable={false} className="rounded-none object-contain" />}
      <AvatarFallback className="rounded-none">
        <HugeiconsIcon icon={McpServerIcon} size={size ? 24 : 22} strokeWidth={1.6} aria-hidden="true" />
      </AvatarFallback>
    </Avatar>
  )
}

type Entry = "detail" | "connect" | "share" | "enable"
type CatalogTest = { id: string; state: "testing" | "empty" | "error"; message: string }

function Creator({ user, hidden }: { user: Connector["user"]; hidden: boolean }) {
  const name = user?.name?.trim()
  const email = user?.email?.trim()
  const displayEmail = email && (hidden ? maskEmail(email) : email)
  const displayName = name ? (hidden ? maskName(name) : name) : displayEmail
  if (!displayName)
    return (
      <span className="truncate">
        <span className="sr-only">创建者：</span>未提供
      </span>
    )
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className="block max-w-full cursor-default truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          />
        }
      >
        <span className="sr-only">创建者：</span>
        {displayName}
      </TooltipTrigger>
      <TooltipContent align="start" className="block max-w-[min(20rem,85vw)] space-y-1 break-all">
        <p className="font-medium">创建者：{displayName}</p>
        {displayEmail && displayEmail !== displayName && <p className="opacity-80">{displayEmail}</p>}
      </TooltipContent>
    </Tooltip>
  )
}

function CatalogItem({
  row,
  client,
  list,
  hidden,
  loading,
  changeTags,
  openService,
  sharePolicy,
  onEdit,
  onRemove,
  test,
  onTest,
  defaults,
  changing,
  changeDefault,
}: {
  row: ConnectorRow
  client: ConnectorClient
  list: boolean
  hidden: boolean
  loading: boolean
  changeTags: (ids: string[]) => void
  openService: (button: HTMLButtonElement, id: string, entry?: Entry) => void
  sharePolicy?: ConnectorPolicies["share"]
  onEdit?: (button: HTMLButtonElement, id: string) => void
  onRemove: (button: HTMLButtonElement, id: string) => void
  test?: CatalogTest
  onTest: (row: ConnectorRow) => void
  defaults?: ConnectorDefaults
  changing: boolean
  changeDefault: (row: ConnectorRow, enabled: boolean, accountId?: string) => void
}) {
  const {
    service,
    title,
    description,
    label,
    updateLabel,
    authorReview,
    pending,
    personal,
    canAddAccount,
    availableCount,
    draft,
    teamAuth,
    connectionAttention,
  } = row
  const menu = useRef<HTMLButtonElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const count = service.credentials?.length ?? 0
  const configure = canAddAccount && !availableCount
  const firstAccount = configure && !count
  const feedback = test?.id === service.id ? test : undefined
  const showTools = !personal && !draft && !teamAuth
  const action = pending
    ? "查看进度"
    : configure
      ? "配置凭证"
      : showTools
        ? "查看工具"
        : availableCount
          ? availableCount + " 份可用凭证"
          : "查看详情"
  const entry = firstAccount ? "connect" : "detail"
  const review = authorReview?.approvalId || authorReview?.rejected ? authorReview : undefined
  const showStatus = draft ? !review : connectionAttention || (personal && !configure && !count)
  const tags = row.source === "团队提供" ? service.tags : undefined
  function openMenuEntry(target: Entry) {
    if (menu.current) openService(menu.current, service.id, target)
  }
  return (
    <li className="min-w-0">
      <Card
        className={cn(
          "grid h-full min-w-0 grid-cols-[2rem_minmax(0,1fr)_auto] gap-2.5 bg-transparent shadow-none ring-0 transition-colors motion-reduce:transition-none",
          list
            ? "grid-rows-[auto_auto_auto] gap-y-[3px] rounded-none border-b px-1 py-3.5 hover:rounded-[10px] hover:bg-muted focus-within:rounded-[10px] focus-within:bg-muted [@container(min-width:641px)]:grid-cols-[2rem_minmax(0,1fr)_14rem_auto] [@container(min-width:641px)]:grid-rows-[auto_auto] [@container(min-width:641px)]:gap-x-4 [@container(min-width:641px)]:px-2"
            : "grid-rows-[auto_1fr_auto] rounded-[14px] border border-border/70 p-4 hover:border-border focus-within:border-border"
        )}
      >
        <ServiceIcon
          service={service}
          client={client}
          className={cn(
            "col-start-1 rounded-[8px] after:hidden",
            list ? "row-span-full mt-0.5 self-start" : "row-start-1"
          )}
        />
        <div
          className={cn(
            "col-start-2 row-start-1 min-w-0 self-center",
            list && "flex flex-wrap items-center gap-x-3 gap-y-1"
          )}
        >
          <h3 className="flex min-w-0">
            <Button
              variant="link"
              title={title}
              aria-haspopup="dialog"
              disabled={loading}
              aria-label={[title, label, updateLabel, pending ? "查看进度" : "查看详情"].filter(Boolean).join("，")}
              onClick={(event) => openService(event.currentTarget, service.id)}
              className={cn(
                "h-auto min-w-0 max-w-full justify-start whitespace-normal border-0 p-0 text-start text-foreground hover:no-underline",
                list ? "text-sm leading-[22px]" : "text-base leading-6"
              )}
            >
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{title}</span>
            </Button>
          </h3>
          {(showStatus || review || updateLabel || feedback) && (
            <div
              className={cn(
                "flex min-w-0 flex-wrap items-center gap-1 [overflow-wrap:anywhere]",
                !list && "mt-[5px]"
              )}
            >
              {review ? (
                <Popover key={review.approvalId}>
                  <PopoverTrigger
                    aria-label={review.label + "：" + title}
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className={cn(
                          badgeVariants({ variant: review.rejected ? "destructive" : "amber" }),
                          "h-auto min-h-6 max-w-full cursor-pointer gap-[5px] whitespace-normal rounded-full border-0 px-[9px] py-[3px] font-semibold leading-[18px] [@media(pointer:coarse)]:min-h-8",
                          review.rejected
                            ? "hover:bg-destructive/15 hover:text-destructive aria-expanded:bg-destructive/15"
                            : "hover:bg-amber-100 hover:text-amber-800 aria-expanded:bg-amber-100 dark:hover:bg-amber-900 dark:hover:text-amber-200 dark:aria-expanded:bg-amber-900"
                        )}
                      />
                    }
                  >
                    {review.label}
                    <HugeiconsIcon icon={ArrowDown01Icon} className="size-3" aria-hidden="true" />
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    sideOffset={6}
                    className="max-h-[min(80dvh,var(--available-height))] w-[19rem] max-w-[min(var(--available-width),calc(100vw-2rem))] gap-2.5 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
                  >
                    <PopoverTitle>{review.label}</PopoverTitle>
                    {review.reason ? (
                      <div className="min-w-0 border-s-2 ps-2.5">
                        <span className="text-xs text-muted-foreground">审核意见</span>
                        <p dir="auto" className="mt-0.5 select-text whitespace-pre-wrap text-[13px] leading-[1.55]">
                          {review.reason}
                        </p>
                      </div>
                    ) : review.rejected ? (
                      <p className="text-xs text-muted-foreground">未填写审核意见</p>
                    ) : null}
                    {review.approvalId && <ReviewTicket id={review.approvalId} />}
                  </PopoverContent>
                </Popover>
              ) : updateLabel ? (
                <Badge
                  className="h-auto min-h-5 max-w-full whitespace-normal"
                  variant={service.review_status === "rejected" ? "amber" : "secondary"}
                >
                  {updateLabel}
                </Badge>
              ) : null}
              {feedback && (
                <Badge
                  role="status"
                  className="h-auto min-h-5 max-w-full whitespace-normal text-left"
                  variant={feedback.state === "testing" ? "secondary" : "amber"}
                >
                  {feedback.message}
                </Badge>
              )}
              {showStatus && !feedback && (
                <Badge
                  className="h-auto min-h-5 max-w-full whitespace-normal"
                  variant={
                    connectionAttention || (draft && service.review_status === "rejected") ? "amber" : "secondary"
                  }
                >
                  {label}
                </Badge>
              )}
            </div>
          )}
        </div>
        {(description || !!tags?.length) && (
          <CardContent
            className={cn(
              "row-start-2 min-w-0 gap-1.5 px-0",
              list ? "col-start-2 col-end-[-1] [@container(min-width:641px)]:col-end-3" : "col-span-full"
            )}
          >
            {description && (
              <CardDescription
                className={cn(
                  "min-w-0 select-text [overflow-wrap:anywhere]",
                  list ? "line-clamp-1 text-[13px] leading-5" : "line-clamp-2 leading-[21px]"
                )}
              >
                {description}
              </CardDescription>
            )}
            {!!tags?.length && (
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                {tags.slice(0, 3).map((item) => (
                  <Badge
                    key={item.id}
                    variant="secondary"
                    render={<button type="button" disabled={loading} onClick={() => changeTags([item.id])} />}
                    className="max-w-full rounded-full bg-muted font-normal text-muted-foreground hover:text-foreground focus-visible:text-foreground disabled:opacity-50"
                    aria-label={"按标签筛选：" + item.name}
                  >
                    <span className="truncate" title={item.name}>
                      {item.name}
                    </span>
                  </Badge>
                ))}
                {tags.length > 3 && <span>+{tags.length - 3}</span>}
              </div>
            )}
          </CardContent>
        )}
        <div
          className={cn(
            "col-start-3 row-start-1 inline-flex items-center gap-1 self-start justify-self-end text-muted-foreground",
            list &&
              "[@container(min-width:641px)]:col-start-4 [@container(min-width:641px)]:row-span-full [@container(min-width:641px)]:self-center"
          )}
        >
          {row.source === "我创建的" && service.ownership_type === "user" && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loading}
              aria-haspopup="dialog"
              aria-label={"共享“" + title + "”"}
              aria-description={sharePolicy === "deny" ? "仅可查看和取消已有共享" : undefined}
              title={sharePolicy === "deny" ? "查看和取消已有共享" : "共享"}
              onClick={(event) => openService(event.currentTarget, service.id, "share")}
            >
              <HugeiconsIcon icon={Share08Icon} size={16} aria-hidden="true" />
            </Button>
          )}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              ref={menu}
              disabled={loading}
              aria-label={title + "的更多操作"}
              render={<Button size="icon-sm" variant="ghost" />}
            >
              <HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {onEdit && row.source === "我创建的" && (
                <DropdownMenuItem onClick={() => menu.current && onEdit(menu.current, service.id)}>
                  编辑
                </DropdownMenuItem>
              )}
              {!showTools && (
                <DropdownMenuItem onClick={() => openMenuEntry("detail")}>
                  {pending ? "查看进度" : personal && !draft ? "凭证与工具" : "连接器详情"}
                </DropdownMenuItem>
              )}
              {canAddAccount && (
                <DropdownMenuItem onClick={() => openMenuEntry("connect")}>
                  {count ? "添加凭证" : "配置凭证"}
                </DropdownMenuItem>
              )}
              {showTools && (
                <>
                  <DropdownMenuItem onClick={() => openMenuEntry("detail")}>查看工具</DropdownMenuItem>
                  <DropdownMenuItem disabled={test?.state === "testing"} onClick={() => onTest(row)}>
                    测试连接
                  </DropdownMenuItem>
                </>
              )}
              {row.source === "我创建的" && service.has_effective_content !== false && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={changing || feedback?.state === "testing"}
                    onClick={() => menu.current && onRemove(menu.current, service.id)}
                  >
                    删除
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <CardFooter
          className={cn(
            "min-h-6 min-w-0 flex-wrap gap-x-4 gap-y-2 px-0 text-xs text-muted-foreground [@container(max-width:400px)]:gap-x-3",
            list
              ? "col-start-2 col-end-[-1] row-start-3 [@container(max-width:640px)]:pt-1 [@container(min-width:641px)]:col-start-3 [@container(min-width:641px)]:col-end-4 [@container(min-width:641px)]:row-span-full [@container(min-width:641px)]:grid [@container(min-width:641px)]:grid-cols-[minmax(0,64px)_minmax(0,1fr)_28px] [@container(min-width:641px)]:gap-5 [@container(min-width:641px)]:self-center"
              : "col-span-full row-start-3"
          )}
        >
          <div className={cn("flex min-w-0 flex-[1_1_80px] items-center gap-1.5", list && "flex-wrap gap-0.5")}>
            <Creator user={service.user} hidden={hidden} />
            {row.sharingSummary && (
              <span className="max-w-full truncate" title={row.sharingSummary}>
                {row.sharingSummary}
              </span>
            )}
          </div>
          <Button
            size="sm"
            variant={configure ? "secondary" : "link"}
            className={cn(
              "h-auto min-h-6 min-w-0 max-w-full justify-self-end whitespace-normal text-end text-xs",
              !configure &&
                "border-0 p-0 text-muted-foreground hover:text-foreground hover:no-underline focus-visible:text-foreground"
            )}
            disabled={loading}
            aria-label={action + "：" + title}
            aria-haspopup="dialog"
            onClick={(event) => openService(event.currentTarget, service.id, entry)}
          >
            {action}
          </Button>
          {defaults && !draft && (
            <Tooltip>
              <TooltipTrigger
                data-slot="switch"
                render={
                  <Switch
                    ref={toggle}
                    size="sm"
                    className="mx-1 cursor-pointer"
                    checked={defaults.enabled.has(service.id)}
                    aria-label={"默认启用「" + title + "」"}
                    disabled={changing || loading || (teamAuth && !defaults.enabled.has(service.id))}
                    onCheckedChange={(enabled) => {
                      const accountId = defaultConnectorAccount(service, defaults.bindings.get(service.id))
                      if (enabled && personal && (!accountId || pending)) {
                        if (toggle.current) openService(toggle.current, service.id, "enable")
                        return
                      }
                      changeDefault(row, enabled, enabled && personal ? accountId : undefined)
                    }}
                  />
                }
              />
              <TooltipContent>在此设备的新会话中默认启用</TooltipContent>
            </Tooltip>
          )}
        </CardFooter>
      </Card>
    </li>
  )
}

const filters = ["全部", "已授权", "需处理"] as const
const authentication = { none: "无需认证", http_header: "请求头认证", oauth: "OAuth" } as const
const sources = Object.keys(connectorSources) as ConnectorSource[]
const batchSize = 30

function Directory({ user }: { user: string }) {
  const setup = useContext(ChatSetupContext)
  const opened = useRef(false)
  const { showToast } = useAppToast()
  const device = useContext(DeviceSkillContext)
  const [preferences, setPreferences] = useState<{
    device: typeof device
    defaults?: ConnectorDefaults
    initialDefaults?: ReadonlySet<string>
    error?: string
  }>()
  const initialDefaults = device && device === preferences?.device ? preferences?.initialDefaults : undefined
  const defaults =
    device && device === preferences?.device && !device.connectionSignal?.aborted
      ? preferences?.defaults
      : undefined
  const preferenceError = device && device === preferences?.device ? preferences?.error : undefined
  const [onlyDefaults, setOnlyDefaults] = useState(false)
  const [changing, setChanging] = useState(false)
  const write = useRef<AbortController | null>(null)
  const read = useRef<AbortController | null>(null)
  const [reloadPreferences, setReloadPreferences] = useState(0)
  const client = useMemo(() => connectorClient(() => restoreDeviceGrant(user)?.token), [user])
  // 未收到目录与已确认的空目录不同，刷新时保留现有来源和操作焦点。
  const pages = useSettingPages(user)
  const [catalog, setCatalog] = useState<Connector[] | undefined>(() => pages?.connector.peek())
  const [loading, setLoading] = useState(true)
  const [authorizing, setAuthorizing] = useState(false)
  const [rules, setRules] = useState<ConnectorPolicies & { checking?: boolean }>()
  const [ruleRevision, setRuleRevision] = useState(0)
  const reloadRules = useCallback(() => setRuleRevision((v) => v + 1), [])
  const policy = rules?.checking ? undefined : rules?.write
  const [editor, setEditor] = useState<{
    id?: string
    before?: ConnectorEdit
    failure?: Error
    removing?: boolean
  }>()
  const editRequest = useRef<AbortController | null>(null)
  const editOpener = useRef<HTMLButtonElement | null>(null)
  const cancelRemoval = useRef<HTMLButtonElement>(null)
  const before = editor?.before
  const canWrite = policy === "allow" || policy === "approval"
  const [saving, setSaving] = useState(false)
  const [auth, setAuth] = useState<ConnectorAuth>("none")
  const [showSecret, setShowSecret] = useState(false)
  const headers = useCredentialHeaders()
  const inlineHeaders = !editor?.id && auth === "http_header" && policy === "allow"
  const [issue, setIssue] = useState<Error>()
  const [publicIssues, setPublicIssues] = useState<Partial<Record<"name" | "description", string>>>({})
  const [credentialIssues, setCredentialIssues] = useState<{ id: string; message: string }[]>([])
  const [test, setTest] = useState<CatalogTest>()
  const activeTest = useRef<AbortController | null>(null)
  const errorId = useId()
  const inFlight = useRef<AbortController | null>(null)
  const [error, setError] = useState<Error>()
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState<(typeof filters)[number]>("全部")
  const [source, setSource] = useState<ConnectorSource>("团队提供")
  const [layout, setLayout] = useState<"list" | "cards">("cards")
  const [tags, setTags] = useState<string[]>([])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const defaultsFilterId = useId()
  const [tagQuery, setTagQuery] = useState("")
  const [tagLimit, setTagLimit] = useState(30)
  const [tagDirectory, setTagDirectory] = useState<Awaited<ReturnType<ConnectorClient["tags"]>> | null>()
  const [tagRetry, setTagRetry] = useState(0)
  const tagSearch = useRef<HTMLInputElement>(null)
  const tagList = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState("")
  const [beforeComposition, setBeforeComposition] = useState<string>()
  const keyword = useDeferredValue(beforeComposition ?? query)
  const navigatedQuery = useRef("")
  const [limit, setLimit] = useState(batchSize)
  const bottom = useRef<HTMLDivElement>(null)
  const [hidden] = useIdentityPreference()
  const [selection, setSelection] = useState<{ id: string; entry: Entry; enableDevice?: typeof device }>()
  const [requests, setRequests] = useState(new Map<string, string>())
  const opener = useRef<HTMLButtonElement>(null)
  const mineTab = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const resetPage = useCallback(() => {
    setLimit(batchSize)
    const scroller = search.current?.closest("[data-settings-section]")
    if (scroller) scroller.scrollTop = 0
  }, [])
  const authorizeButton = useRef<HTMLButtonElement>(null)
  function dismissCredentialIssue(id: string) {
    setCredentialIssues((current) => current.filter((item) => item.id !== id))
  }
  function openService(button: HTMLButtonElement, id: string, entry: Entry = "detail") {
    opener.current = button
    // 授权期间可能切换设备，不能把原开关的操作转给新设备。
    setSelection({ id, entry, enableDevice: entry === "enable" ? device : undefined })
  }
  function closeService() {
    setSelection(undefined)
    requestAnimationFrame(() =>
      (opener.current?.isConnected && !opener.current.disabled ? opener.current : search.current)?.focus()
    )
  }
  const authFailed = useCallback((reason: WorkspaceAuthError) => {
    setSelection(undefined)
    setCatalog(undefined)
    setError(reason)
    requestAnimationFrame(() => authorizeButton.current?.focus())
  }, [])
  const refresh = () => {
    pages?.invalidate("connector")
    activeTest.current?.abort()
    activeTest.current = null
    setTest(undefined)
    setLoading(true)
    setRevision((v) => v + 1)
  }
  async function testConnection(row: ConnectorRow) {
    if (loading || activeTest.current || row.draft || row.personal || row.teamAuth) return
    const { service } = row
    const { id } = service
    const controller = new AbortController()
    activeTest.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 90000)
    setTest({ id, state: "testing", message: "正在测试连接…" })
    try {
      const { toolCount } = await client.check(service, controller.signal)
      if (activeTest.current !== controller) return
      controller.signal.throwIfAborted()
      const message = connectorTestSummary(service, toolCount)
      if (toolCount === 0) setTest({ id, state: "empty", message })
      else {
        setTest(undefined)
        showToast({ status: "success", title: message })
      }
      setCatalog((current) =>
        current?.map((item) => (item === service ? { ...item, connection_status: "connected" } : item))
      )
    } catch (reason) {
      if (activeTest.current !== controller) return
      if (reason instanceof WorkspaceAuthError) {
        setSelection(undefined)
        setTest(undefined)
        setCatalog(undefined)
        setError(reason)
        requestAnimationFrame(() => authorizeButton.current?.focus())
        return
      }
      const message = controller.signal.aborted
        ? "测试超时"
        : reason instanceof Error && !(reason instanceof SyntaxError)
          ? reason.message
          : "未能确认连接状态。"
      setTest({ id, state: "error", message })
    } finally {
      window.clearTimeout(timeout)
      if (activeTest.current === controller) activeTest.current = null
    }
  }
  useEffect(() => {
    setOnlyDefaults(false)
    setChanging(false)
    setPreferences(undefined)
    return () => {
      write.current?.abort()
      write.current = null
    }
  }, [device])
  useEffect(() => {
    if (!device?.skillConfig || !device.canWrite || device.connectionSignal?.aborted) return
    function load() {
      if (!device || write.current || device.connectionSignal?.aborted) return
      read.current?.abort()
      const controller = new AbortController()
      read.current = controller
      const timeout = window.setTimeout(() => controller.abort(), 15000)
      void readConnectorDefaults(device, controller.signal)
        .then((value) => {
          if (read.current === controller)
            setPreferences((previous) => ({
              device,
              defaults: value,
              // 只在进入当前设备目录时确定优先顺序，改变开关不移动用户正在操作的卡片。
              initialDefaults:
                previous?.device === device ? (previous.initialDefaults ?? value.enabled) : value.enabled,
            }))
        })
        .catch(() => {
          if (read.current === controller) setPreferences({ device, error: "未能读取设备的默认设置。" })
        })
        .finally(() => window.clearTimeout(timeout))
    }
    load()
    const unsubscribe = device.watchConfig?.(load)
    return () => {
      unsubscribe?.()
      read.current?.abort()
      read.current = null
    }
  }, [device, revision, reloadPreferences])
  async function changeDefault(row: ConnectorRow, enabled: boolean, accountId?: string) {
    if (!device || !defaults || write.current || loading) return
    const confirming = selection?.entry === "enable"
    if (confirming && (selection.enableDevice !== device || selection.id !== row.service.id)) return
    const controller = new AbortController()
    write.current = controller
    read.current?.abort()
    read.current = null
    setChanging(true)
    const timeout = window.setTimeout(() => controller.abort(), 30000)
    try {
      const value = await changeConnectorDefault(device, row, enabled, controller.signal, accountId)
      if (write.current !== controller) return
      setPreferences({ device, defaults: value, initialDefaults })
      if (confirming && enabled) closeService()
    } catch {
      if (write.current === controller) setPreferences({ device, error: "未确认默认设置，请刷新核对。" })
    } finally {
      window.clearTimeout(timeout)
      if (write.current === controller) {
        write.current = null
        setChanging(false)
      }
    }
  }
  useEffect(
    () => () => {
      inFlight.current?.abort()
      inFlight.current = null
      editRequest.current?.abort()
      editRequest.current = null
      activeTest.current?.abort()
      activeTest.current = null
    },
    []
  )
  useEffect(() => {
    const controller = new AbortController()
    // 回到窗口时保留共享搜索框和焦点，策略核实前暂停写入。
    setRules((previous) => previous && { ...previous, checking: true })
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    let current = true
    void client
      .policies(controller.signal)
      .then((rule) => {
        if (current) setRules(rule)
      })
      .catch((reason) => {
        if (!current) return
        if (reason instanceof WorkspaceAuthError) authFailed(reason)
        setRules({ write: "unknown", share: "unknown" })
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      current = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [client, revision, ruleRevision, authFailed])

  function closeEditor() {
    editRequest.current?.abort()
    editRequest.current = null
    setShowSecret(false)
    setEditor(undefined)
  }
  async function openEditor(button?: HTMLButtonElement, id?: string, removing = false) {
    if (inFlight.current || (!removing && !canWrite) || (removing && !id)) return
    if (
      id &&
      !catalog?.some(
        (item) =>
          item.id === id &&
          item.ownership_type === "user" &&
          item.user?.id === user &&
          (!removing || item.has_effective_content !== false)
      )
    )
      return
    editRequest.current?.abort()
    editOpener.current = button ?? null
    setIssue(undefined)
    setPublicIssues({})
    setAuth((!id && setup?.create?.auth) || "none")
    setShowSecret(false)
    headers.reset()
    setEditor({ id, removing })
    if (!id) return
    const controller = new AbortController()
    editRequest.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    try {
      const current = await client.readForEdit(id, user, controller.signal)
      if (editRequest.current !== controller) return
      if (removing && (!current.etag || !current.publishedName?.trim()))
        throw new ConnectorRefreshRequired("未找到已发布的连接器，请刷新目录。")
      setAuth(current.auth)
      if (!removing)
        setPublicIssues({
          name: connectorPublicFieldIssue("name", current.name),
          description: connectorPublicFieldIssue("description", current.description),
        })
      setEditor({ id, removing, before: current })
    } catch (reason) {
      if (editRequest.current !== controller) return
      if (reason instanceof WorkspaceAuthError) {
        closeEditor()
        setCatalog(undefined)
        setError(reason)
        requestAnimationFrame(() => authorizeButton.current?.focus())
        return
      }
      setEditor({
        id,
        removing,
        failure: controller.signal.aborted
          ? new Error("读取连接器超时。")
          : reason instanceof Error
            ? reason
            : new Error("无法读取连接器。"),
      })
    } finally {
      window.clearTimeout(timeout)
      if (editRequest.current === controller) editRequest.current = null
    }
  }
  async function confirmRemoval() {
    if (!editor?.removing || !before || before.id !== editor.id || issue || inFlight.current) return
    const controller = new AbortController()
    inFlight.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 45000)
    setSaving(true)
    try {
      await client.remove(before, user, controller.signal)
      if (inFlight.current !== controller) return
      authorizationRecord(user, before.id).write(undefined)
      setRequests((current) => {
        const next = new Map(current)
        next.delete(before.id)
        return next
      })
      setCatalog((current) => current?.filter((item) => item.id !== before.id))
      dismissCredentialIssue(before.id)
      showToast({ status: "success", title: "连接器已删除" })
      closeEditor()
      refresh()
    } catch (reason) {
      if (inFlight.current !== controller) return
      if (reason instanceof WorkspaceAuthError) {
        closeEditor()
        setCatalog(undefined)
        setError(reason)
        requestAnimationFrame(() => authorizeButton.current?.focus())
        return
      }
      setIssue(
        controller.signal.aborted || !(reason instanceof Error)
          ? new ConnectorRefreshRequired("删除结果未确认，请刷新目录核对。")
          : reason
      )
    } finally {
      window.clearTimeout(timeout)
      if (inFlight.current === controller) {
        inFlight.current = null
        setSaving(false)
      }
    }
  }
  function showMine() {
    // 刷新期间新建按钮不可聚焦，关闭表单时直接落在目标来源。
    editOpener.current = mineTab.current
    setOnlyDefaults(false)
    closeEditor()
    setSource("我创建的")
    setBeforeComposition(undefined)
    setFilter("全部")
    setTags([])
    setQuery("")
    resetPage()
    refresh()
  }
  async function saveDefinition(form: HTMLFormElement) {
    if (
      inFlight.current ||
      !editor ||
      editor.removing ||
      !canWrite ||
      (editor.id && before?.id !== editor.id) ||
      issue instanceof ConnectorRefreshRequired
    )
      return
    if (publicIssues.name || publicIssues.description) {
      form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      return
    }
    const data = new FormData(form)
    const withCredential = inlineHeaders && headers.hasRows
    const values = withCredential ? headers.read(form, data) : undefined
    if (withCredential && !values) return
    const controller = new AbortController()
    inFlight.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 45000)
    setIssue(undefined)
    setShowSecret(false)
    setSaving(true)
    try {
      if (before) {
        const receipt = await client.update(before, data, auth, controller.signal)
        if (inFlight.current !== controller) return
        showToast({
          status: receipt.pending ? "info" : "success",
          title: receipt.pending ? "修改已提交审核" : "连接器已更新",
        })
        closeEditor()
        refresh()
        return
      }
      const receipt = await client.create(
        data,
        auth,
        controller.signal,
        values ? { user, headers: values } : undefined
      )
      if (inFlight.current !== controller) return
      let message = ""
      if (receipt.pending && values) message = "已提交审核，个人凭证未保存。"
      else if (receipt.credential === "unconfirmed") message = "连接器已创建，凭证保存结果未确认。"
      else if (receipt.credential === "skipped") message = "连接器已创建，未能核对服务信息，未提交凭证。"
      if (message) {
        const { id } = receipt
        setCredentialIssues((current) => [{ id, message }, ...current.filter((item) => item.id !== id)])
      } else if (receipt.pending) showToast({ status: "info", title: "已提交审核" })
      else
        showToast({
          status: "success",
          title: receipt.credential === "saved" ? "连接器和个人凭证已保存" : "连接器已创建",
        })
      showMine()
      if (setup?.create) setup.created(receipt)
    } catch (reason) {
      if (inFlight.current !== controller) return
      if (reason instanceof WorkspaceAuthError) {
        closeEditor()
        setCatalog(undefined)
        setError(reason)
        requestAnimationFrame(() => authorizeButton.current?.focus())
        return
      }
      setIssue(
        controller.signal.aborted
          ? new ConnectorRefreshRequired("保存结果未确认，请先检查「我创建的」。")
          : reason instanceof Error
            ? reason
            : new ConnectorRefreshRequired("保存结果未确认。")
      )
      requestAnimationFrame(() => {
        const target =
          reason instanceof ConnectorFieldError && !controller.signal.aborted
            ? form.elements.namedItem(reason.field)
            : form.querySelector('[role="alert"]')
        if (target instanceof HTMLElement) target.focus()
      })
    } finally {
      window.clearTimeout(timeout)
      if (inFlight.current === controller) {
        inFlight.current = null
        setSaving(false)
      }
    }
  }
  function fieldMessage(name: string) {
    if ((name === "name" || name === "description") && publicIssues[name]) return publicIssues[name]
    return issue instanceof ConnectorFieldError && issue.field === name ? issue.message : undefined
  }
  function field(name: string) {
    const invalid = !!fieldMessage(name)
    const id = errorId + "-" + name
    return {
      name,
      id,
      "aria-invalid": invalid,
      "aria-describedby": invalid ? id + "-error" : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (issue instanceof ConnectorFieldError && issue.field === name) setIssue(undefined)
        if (name === "name" || name === "description") {
          const message = connectorPublicFieldIssue(name, event.currentTarget.value)
          if (message !== publicIssues[name]) setPublicIssues((current) => ({ ...current, [name]: message }))
        }
      },
    }
  }
  function fieldError(name: string) {
    return <FieldError id={errorId + "-" + name + "-error"}>{fieldMessage(name)}</FieldError>
  }
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      setCatalog(undefined)
      setSelection(undefined)
      setLoading(false)
      setError(new Error("连接器目录加载超时。"))
    }, 45000)
    setError(undefined)
    setLoading(true)
    void (pages ? pages.connector.read(controller.signal) : client.catalog(controller.signal))
      .then((rows) => {
        if (controller.signal.aborted) return
        setCatalog(rows)
        const saved = new Map<string, string>()
        for (const service of rows) {
          if (service.authorization_method !== "oauth") continue
          const id = authorizationRecord(user, service.id).read()
          if (id) saved.set(service.id, id)
        }
        setRequests((current) => new Map([...saved, ...current]))
        setTags((ids) =>
          ids.filter(
            (id) =>
              id === untaggedConnector ||
              rows.some((row) => row.ownership_type === "system" && row.tags?.some((item) => item.id === id))
          )
        )
        setSelection((current) => (rows.some((row) => row.id === current?.id) ? current : undefined))
      })
      .catch((reason) => {
        if (controller.signal.aborted) return
        setCatalog(undefined)
        setSelection(undefined)
        setError(reason instanceof SyntaxError ? new Error("目录响应异常。") : reason)
      })
      .finally(() => {
        window.clearTimeout(timer)
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [client, revision, user, pages])

  useEffect(() => {
    if (!setup || opened.current || loading || error || !catalog) return
    if (setup.create && canWrite) {
      opened.current = true
      void openEditor()
    } else if (setup.id) {
      const service = catalog.find((c) => c.id === setup.id)
      opened.current = true
      if (!service) {
        showToast({ status: "info", title: "这项连接器已不可用" })
        return
      }
      setSelection({
        id: service.id,
        entry: service.authorization_mode === "independent" ? "enable" : "detail",
        enableDevice: device,
      })
    }
  }, [setup, catalog, loading, error, canWrite, device])
  const rows = useMemo(
    () => (catalog ?? []).map((service) => ({ service, ...presentation(service, user, requests.get(service.id)) })),
    [catalog, user, requests]
  )
  useEffect(() => {
    if (!filtersOpen || source !== "团队提供") return
    const controller = new AbortController()
    let active = true
    const timer = window.setTimeout(() => controller.abort(), 15000)
    setTagDirectory(undefined)
    void client
      .tags(controller.signal)
      .then((items) => {
        if (active) setTagDirectory(items)
      })
      .catch((reason) => {
        if (!active) return
        if (reason instanceof WorkspaceAuthError) {
          setFiltersOpen(false)
          return authFailed(reason)
        }
        setTagDirectory(null)
      })
      .finally(() => window.clearTimeout(timer))
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [client, filtersOpen, source, tagRetry, authFailed])
  const detail = rows.find((row) => row.service.id === selection?.id)
  const deviceChanged = selection?.entry === "enable" && selection.enableDevice !== device
  const selectedDefaults = onlyDefaults ? defaults?.enabled : undefined
  const { groups, counts, tagCounts } = useMemo(
    () => groupConnectors(rows, keyword, tags, filter, selectedDefaults, { initialDefaults, hideIdentity: hidden }),
    [rows, keyword, tags, filter, selectedDefaults, initialDefaults, hidden]
  )
  useEffect(() => {
    if (
      beforeComposition !== undefined ||
      keyword !== query ||
      loading ||
      error ||
      navigatedQuery.current === keyword
    )
      return
    navigatedQuery.current = keyword
    if (!keyword.trim() || groups[source].length) return
    const next = sources.find((key) => groups[key].length > 0)
    if (next) {
      setSource(next)
      resetPage()
    }
  }, [beforeComposition, keyword, query, loading, error, groups, source, resetPage])
  const visible = groups[source]
  const canObserve = typeof IntersectionObserver === "function"
  const hasMore = visible.length > limit
  useEffect(() => {
    const node = bottom.current
    if (!node || !canObserve || !hasMore || loading || keyword !== query || beforeComposition !== undefined) return
    let consumed = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (consumed || !entries.some((entry) => entry.isIntersecting)) return
        consumed = true
        observer.disconnect()
        setLimit((current) => current + batchSize)
      },
      { root: node.closest("[data-settings-section]"), rootMargin: "0px 0px 160px 0px" }
    )
    observer.observe(node)
    return () => {
      consumed = true
      observer.disconnect()
    }
  }, [canObserve, hasMore, limit, visible, loading, keyword, query, beforeComposition])
  const filtersActive = filter !== "全部" || !!tags.length || !!selectedDefaults
  const filtered = filtersActive || !!query
  const tagOptions = useMemo(() => {
    const needle = tagQuery.trim().toLocaleLowerCase()
    return [{ id: untaggedConnector, name: "未标记" }, ...(tagDirectory ?? [])].filter(
      (item) => tagCounts.has(item.id) && item.name.toLocaleLowerCase().includes(needle)
    )
  }, [tagDirectory, tagCounts, tagQuery])
  function changeTags(value: string[]) {
    setTags(value)
    resetPage()
  }
  const emptyTitle =
    filtersActive || keyword.trim()
      ? "没有匹配的资源"
      : { 团队提供: "暂无团队资源", 我创建的: "暂无个人资源", 分享给我: "暂无共享给你的资源" }[source]
  const loadingStatus = (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      <span>加载中…</span>
    </div>
  )
  function clearSearch() {
    setBeforeComposition(undefined)
    navigatedQuery.current = ""
    setQuery("")
    resetPage()
    search.current?.focus()
  }
  function clearFilters() {
    setOnlyDefaults(false)
    setFilter("全部")
    setTags([])
    clearSearch()
  }
  const writeDenied = rules?.write === "deny"
  const shareDenied = rules?.share === "deny"
  const restriction =
    writeDenied && shareDenied
      ? "个人连接器禁止新建、修改或新增共享"
      : writeDenied
        ? "个人连接器禁止新建和修改"
        : shareDenied
          ? "禁止新增共享"
          : ""
  const unknownRules = !error && (rules?.write === "unknown" || rules?.share === "unknown")
  const policyLabel = restriction || (unknownRules ? "权限未确认" : "")
  const hint = "连接应用和服务，让助手查询日程、更新工单等。需要认证时，使用你自己的凭证。"
  return (
    <section aria-label="连接器管理" className="flex min-w-0 flex-col gap-6 text-sm [container-type:inline-size]">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-[min(100%,180px)] flex-1 items-center gap-1.5 [container-type:inline-size]">
          <h2 className="max-w-[calc(100%-30px)] shrink-0 text-[28px] font-semibold leading-9 tracking-tight [@container(max-width:340px)]:shrink">
            连接器
          </h2>
          <Popover>
            <PopoverTrigger
              openOnHover
              aria-label={policyLabel ? policyLabel + " · 连接器使用说明" : "连接器使用说明"}
              aria-description={hint}
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size={policyLabel ? "xs" : "icon-xs"}
                  className={
                    policyLabel
                      ? "h-auto min-h-6 min-w-0 shrink border-0 bg-muted px-[7px] text-start [@container(max-width:340px)]:shrink-0"
                      : "text-muted-foreground"
                  }
                />
              }
            >
              <HugeiconsIcon
                icon={restriction ? LockKeyIcon : InformationCircleIcon}
                className="size-4 shrink-0"
                aria-hidden="true"
              />
              {policyLabel && (
                <>
                  <span className="line-clamp-2 whitespace-normal text-xs [overflow-wrap:anywhere] [@container(max-width:340px)]:hidden">
                    {policyLabel}
                  </span>
                  <span className="hidden text-xs [@container(max-width:340px)]:block">
                    {restriction ? "操作受限" : "权限未确认"}
                  </span>
                </>
              )}
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={8}
              aria-label="连接器使用说明"
              className="max-h-[min(80dvh,var(--available-height))] w-80 max-w-[calc(100vw-2rem)] gap-2 overflow-y-auto overscroll-contain leading-relaxed"
            >
              <div role="status" className="space-y-1 text-sm text-muted-foreground empty:hidden">
                {writeDenied && <p>团队已禁止新建和修改个人连接器。</p>}
                {rules?.write === "approval" && <p>新建和修改个人连接器需要管理员审核。</p>}
                {shareDenied && <p>团队已禁止新增共享，仍可取消已有共享。</p>}
                {rules?.share === "approval" && <p>新增共享需要管理员审核。</p>}
                {unknownRules && (
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span>
                      未能读取
                      {rules?.write === "unknown" && rules?.share === "unknown"
                        ? "操作"
                        : rules?.write === "unknown"
                          ? "创建和编辑"
                          : "共享"}
                      权限。
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="link"
                      className="px-0"
                      loading={rules?.checking}
                      onClick={reloadRules}
                    >
                      重试
                    </Button>
                  </div>
                )}
              </div>
              <p>{hint}</p>
            </PopoverContent>
          </Popover>
        </div>
        <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            title="刷新连接器"
            aria-label="刷新连接器"
            loading={loading}
            disabled={authorizing}
            onClick={refresh}
          >
            {!loading && <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" />}
          </Button>
          <Dialog
            open={!!editor}
            onOpenChange={(open, details) => {
              if (!open && (inFlight.current || details.reason === "outside-press")) return details.cancel()
              if (open) void openEditor()
              else closeEditor()
            }}
          >
            <DialogTrigger
              disabled={loading || !!error || !canWrite}
              aria-description={
                writeDenied
                  ? "团队已禁止新建和修改个人连接器。"
                  : policy === "unknown"
                    ? "请在连接器使用说明中重试读取权限。"
                    : undefined
              }
              render={<Button variant="secondary" size="sm" />}
            >
              <HugeiconsIcon icon={PlusSignIcon} className="size-3.5" aria-hidden="true" />
              新建连接器
            </DialogTrigger>
            <DialogContent
              data-workspace-settings=""
              closeLabel={editor?.removing ? "关闭删除确认" : editor?.id ? "关闭编辑连接" : "关闭新建连接器"}
              initialFocus={editor?.removing ? cancelRemoval : undefined}
              finalFocus={() =>
                editOpener.current
                  ? editOpener.current.isConnected && !editOpener.current.disabled
                    ? editOpener.current
                    : search.current
                  : true
              }
              showCloseButton={!saving}
              className="flex min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
            >
              {editor?.removing ? (
                <>
                  <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-6 [overflow-wrap:anywhere]">
                    <DialogHeader className="pr-6">
                      <DialogTitle>
                        {before?.publishedName ? (
                          <>
                            删除“<bdi>{before.publishedName}</bdi>”？
                          </>
                        ) : (
                          "删除连接器"
                        )}
                      </DialogTitle>
                      <DialogDescription>
                        删除后，使用或接收共享的用户将无法继续使用此连接器。此操作不可撤销。
                      </DialogDescription>
                    </DialogHeader>
                    {editor.failure || issue ? (
                      <Alert variant="destructive">
                        <AlertDescription>{(editor.failure ?? issue)?.message}</AlertDescription>
                      </Alert>
                    ) : (
                      !before && (
                        <span role="status" className="flex items-center gap-2 text-muted-foreground">
                          <Spinner />
                          正在读取连接器…
                        </span>
                      )
                    )}
                  </div>
                  <DialogFooter className="shrink-0 border-t px-6 py-4">
                    <Button
                      ref={cancelRemoval}
                      type="button"
                      variant="outline"
                      disabled={saving}
                      onClick={closeEditor}
                    >
                      取消
                    </Button>
                    {editor.failure && !(editor.failure instanceof ConnectorRefreshRequired) ? (
                      <Button
                        type="button"
                        onClick={() => void openEditor(editOpener.current ?? undefined, editor.id, true)}
                      >
                        重新读取
                      </Button>
                    ) : issue || editor.failure ? (
                      <Button
                        type="button"
                        onClick={() => {
                          closeEditor()
                          refresh()
                        }}
                      >
                        刷新目录
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="destructive"
                        loading={saving}
                        disabled={!before}
                        onClick={confirmRemoval}
                      >
                        {saving ? "正在删除…" : "删除"}
                      </Button>
                    )}
                  </DialogFooter>
                </>
              ) : (
                <>
                  <DialogHeader className="shrink-0 pb-4 pl-6 pr-12 pt-6">
                    <DialogTitle>{editor?.id ? "编辑连接" : "新建连接器"}</DialogTitle>
                    <DialogDescription className={editor?.id ? undefined : "sr-only"}>
                      {editor?.id ? "修改地址或认证配置后，原凭证可能需要重新授权。" : "添加个人 MCP 服务"}
                    </DialogDescription>
                  </DialogHeader>
                  {editor?.id && !before ? (
                    <div className="flex min-h-0 items-center gap-3 overflow-y-auto px-6 pb-6 text-muted-foreground">
                      {editor.failure ? (
                        <>
                          <p role="alert" className="min-w-0 flex-1 text-destructive">
                            {editor.failure.message}
                          </p>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void openEditor(editOpener.current ?? undefined, editor.id)}
                          >
                            重新读取
                          </Button>
                        </>
                      ) : (
                        <span role="status" className="flex items-center gap-2">
                          <Spinner />
                          正在读取连接器…
                        </span>
                      )}
                    </div>
                  ) : (
                    editor && (
                      <form
                        key={editor.id ?? "new"}
                        noValidate
                        autoComplete="off"
                        className="flex min-h-0 min-w-0 flex-col"
                        onSubmit={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          void saveDefinition(event.currentTarget)
                        }}
                      >
                        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6 pb-5 pt-1">
                          {before?.review && (
                            <p role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                              {before.review === "pending"
                                ? "审核中"
                                : before.reason
                                  ? "审核未通过：" + before.reason
                                  : "审核未通过"}
                            </p>
                          )}
                          <fieldset
                            disabled={!canWrite || saving || issue instanceof ConnectorRefreshRequired}
                            className="grid min-w-0 grid-cols-1 gap-4"
                          >
                            <Field data-invalid={!!fieldMessage("name")}>
                              <FieldLabel htmlFor={field("name").id}>
                                名称<span aria-hidden="true">*</span>
                              </FieldLabel>
                              <Input
                                {...field("name")}
                                defaultValue={before?.name ?? setup?.create?.name}
                                required
                                autoFocus
                                maxLength={200}
                                dir="auto"
                              />
                              {fieldError("name")}
                            </Field>
                            <Field data-invalid={!!fieldMessage("description")}>
                              <FieldLabel htmlFor={field("description").id}>描述</FieldLabel>
                              <Textarea
                                {...field("description")}
                                defaultValue={before?.description ?? setup?.create?.description}
                                rows={2}
                              />
                              {fieldError("description")}
                            </Field>
                            <Field data-invalid={!!fieldMessage("url")}>
                              <FieldLabel htmlFor={field("url").id}>
                                服务地址{!before?.urlRedacted && <span aria-hidden="true">*</span>}
                              </FieldLabel>
                              <Input
                                {...field("url")}
                                defaultValue={before?.url ?? setup?.create?.url}
                                required={!before?.urlRedacted}
                                type="url"
                                dir="ltr"
                                autoCapitalize="none"
                                autoCorrect="off"
                                placeholder={before?.urlRedacted ? "留空保留原地址" : "https://mcp.example.com/mcp"}
                                spellCheck={false}
                              />
                              {fieldError("url")}
                            </Field>
                            <Field>
                              <FieldLabel htmlFor={errorId + "-auth"}>认证方式</FieldLabel>
                              <Select
                                items={authentication}
                                value={auth}
                                disabled={!canWrite || saving || issue instanceof ConnectorRefreshRequired}
                                onValueChange={(value) => {
                                  if (
                                    value !== auth &&
                                    (value === "none" || value === "http_header" || value === "oauth")
                                  ) {
                                    setShowSecret(false)
                                    headers.reset()
                                    setAuth(value)
                                    setIssue(undefined)
                                  }
                                }}
                              >
                                <SelectTrigger id={errorId + "-auth"} className="w-full">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent alignItemWithTrigger={false}>
                                  {Object.entries(authentication).map(([key, label]) => (
                                    <SelectItem key={key} value={key}>
                                      {label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </Field>
                            {inlineHeaders && (
                              <div className="min-w-0 space-y-2">
                                <h3 className="text-sm font-medium">我的凭证</h3>
                                {headers.render(saving || issue instanceof ConnectorRefreshRequired)}
                              </div>
                            )}
                            {before && before.auth !== "none" && auth === "none" && (
                              <p role="alert" className="text-sm text-destructive">
                                改为无需认证后，现有凭证将在修改生效时撤销。
                              </p>
                            )}
                            {!before && auth === "http_header" && policy === "approval" && (
                              <p className="text-xs text-muted-foreground">审核通过后再填写个人凭证。</p>
                            )}
                            {auth === "oauth" && before?.oauthRedacted && (
                              <p className="text-xs text-muted-foreground">OAuth 配置已隐藏，留空保留原配置。</p>
                            )}
                            {auth === "oauth" &&
                              before?.oauth.mode !== "dynamic" &&
                              (
                                [
                                  ["authorization_url", "授权地址", "url"],
                                  ["token_url", "Token 地址", "url"],
                                  ["client_id", "Client ID", "text"],
                                  ["client_secret", "Client Secret", "password"],
                                  ["scopes", "授权范围", "text"],
                                ] as const
                              ).map(([key, label, type]) => {
                                const required =
                                  !before?.oauthRedacted &&
                                  key !== "client_secret" &&
                                  key !== "scopes" &&
                                  !(key === "client_id" && before?.oauth.registration_url)
                                const secret = key === "client_secret"
                                const revealLabel = showSecret ? "隐藏内容" : "显示内容"
                                return (
                                  <Field key={key} data-invalid={!!fieldMessage(key)} className="min-w-0">
                                    <FieldLabel htmlFor={field(key).id}>
                                      {label}
                                      {required && <span aria-hidden="true">*</span>}
                                    </FieldLabel>
                                    <div className="relative min-w-0">
                                      <Input
                                        {...field(key)}
                                        defaultValue={
                                          key === "client_secret"
                                            ? undefined
                                            : (before?.oauth[key] ??
                                              (key === "authorization_url"
                                                ? setup?.create?.authorizationUrl
                                                : key === "token_url"
                                                  ? setup?.create?.tokenUrl
                                                  : undefined))
                                        }
                                        placeholder={
                                          secret && before?.secretConfigured ? "未修改时留空" : undefined
                                        }
                                        type={secret && showSecret ? "text" : type}
                                        className={secret ? "bg-background pr-9 shadow-none" : undefined}
                                        autoComplete={secret ? "new-password" : "off"}
                                        dir="ltr"
                                        autoCorrect="off"
                                        autoCapitalize="none"
                                        required={required}
                                        spellCheck={false}
                                      />
                                      {secret && (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-xs"
                                          className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                          disabled={saving || issue instanceof ConnectorRefreshRequired}
                                          title={revealLabel}
                                          aria-label={revealLabel + "：Client Secret"}
                                          aria-controls={field(key).id}
                                          aria-pressed={showSecret}
                                          onClick={() => setShowSecret((visible) => !visible)}
                                        >
                                          <HugeiconsIcon
                                            icon={showSecret ? ViewOffSlashIcon : ViewIcon}
                                            className="size-[15px]"
                                            aria-hidden="true"
                                          />
                                        </Button>
                                      )}
                                    </div>
                                    {fieldError(key)}
                                  </Field>
                                )
                              })}
                          </fieldset>
                          {issue && !(issue instanceof ConnectorFieldError) && (
                            <Alert variant="destructive" tabIndex={-1} className="[overflow-wrap:anywhere]">
                              <AlertDescription>{issue.message}</AlertDescription>
                            </Alert>
                          )}
                        </div>
                        <DialogFooter className="shrink-0 border-t px-6 py-4">
                          <Button type="button" variant="outline" disabled={saving} onClick={closeEditor}>
                            取消
                          </Button>
                          {issue instanceof ConnectorRefreshRequired ? (
                            <Button type="button" onClick={showMine}>
                              查看我创建的
                            </Button>
                          ) : (
                            <Button type="submit" loading={saving} disabled={!canWrite}>
                              {saving
                                ? "正在提交…"
                                : policy === "approval"
                                  ? "提交审核"
                                  : before
                                    ? "保存"
                                    : inlineHeaders && headers.hasRows
                                      ? "创建并保存凭证"
                                      : "创建"}
                            </Button>
                          )}
                        </DialogFooter>
                      </form>
                    )
                  )}
                </>
              )}
            </DialogContent>
          </Dialog>
        </div>
      </header>
      {preferenceError && !error && !selection && (
        <Alert className="flex flex-wrap items-center justify-between gap-2">
          <AlertDescription>{preferenceError}</AlertDescription>
          <Button size="xs" variant="outline" onClick={() => setReloadPreferences((n) => n + 1)}>
            刷新默认设置
          </Button>
        </Alert>
      )}
      {!error &&
        credentialIssues.map(({ id, message }) => {
          const target = rows.find(
            ({ service }) => service.id === id && service.ownership_type === "user" && service.user?.id === user
          )
          const action = target?.draft ? "查看进度" : target?.personal ? "核对凭证" : "查看详情"
          return (
            <Alert key={id} className="flex flex-wrap items-center gap-2">
              <AlertDescription className="min-w-0 flex-[1_1_12rem] text-foreground [overflow-wrap:anywhere]">
                {target && (
                  <>
                    <bdi>{target.title}</bdi>：
                  </>
                )}
                {message}
              </AlertDescription>
              {target ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading}
                  aria-haspopup="dialog"
                  aria-label={action + "：" + target.title}
                  onClick={(event) => {
                    openService(event.currentTarget, id)
                    dismissCredentialIssue(id)
                  }}
                >
                  {action}
                </Button>
              ) : (
                <Button type="button" size="sm" variant="outline" loading={loading} onClick={refresh}>
                  刷新目录
                </Button>
              )}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={target ? "关闭凭证提示：" + target.title : "关闭凭证提示"}
                onClick={() => {
                  dismissCredentialIssue(id)
                  ;(search.current ?? mineTab.current)?.focus()
                }}
              >
                <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
              </Button>
            </Alert>
          )
        })}
      {error ? (
        <Alert className="flex flex-wrap items-center justify-between gap-3">
          <AlertDescription className="min-w-0 text-foreground">{error.message}</AlertDescription>
          {error instanceof WorkspaceAuthError ? (
            <Button
              ref={authorizeButton}
              size="sm"
              loading={authorizing}
              onClick={async () => {
                setAuthorizing(true)
                try {
                  window.location.assign(await beginDeviceAuthorization(user))
                } catch {
                  setAuthorizing(false)
                  setError(new WorkspaceAuthError("无法打开工作台授权页。"))
                }
              }}
            >
              授权工作台
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={refresh}>
              重试
            </Button>
          )}
        </Alert>
      ) : !catalog ? (
        loadingStatus
      ) : (
        <>
          <Tabs
            className="min-w-0 flex-col gap-6"
            value={source}
            onValueChange={(value) => {
              const next = sources.find((key) => key === value)
              if (next) {
                navigatedQuery.current = query
                setSource(next)
                if (!query.trim()) setTags([])
                resetPage()
              }
            }}
          >
            <div className="grid min-w-0 gap-3">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-5 gap-y-3">
                <TabsList
                  aria-label="连接器来源"
                  className="min-w-0 max-w-full rounded-[9px] border [@container(max-width:400px)]:!h-auto [@container(max-width:400px)]:min-h-9 [@container(max-width:400px)]:w-full [@container(max-width:400px)]:items-stretch"
                >
                  {sources.map((key) => (
                    <TabsTrigger
                      key={key}
                      ref={key === "我创建的" ? mineTab : undefined}
                      value={key}
                      aria-label={connectorSources[key]}
                      className="min-w-0 flex-auto gap-[7px] px-2.5 text-xs [@container(max-width:400px)]:h-auto [@container(max-width:400px)]:min-h-[30px] [@container(max-width:400px)]:gap-1 [@container(max-width:400px)]:whitespace-normal [@container(max-width:400px)]:px-1.5 [@container(max-width:400px)]:text-center"
                    >
                      {connectorSources[key]}
                      <span
                        aria-hidden="true"
                        className="min-w-[1.5em] truncate text-center text-[11px] tabular-nums text-muted-foreground"
                      >
                        {counts[key]}
                      </span>
                    </TabsTrigger>
                  ))}
                </TabsList>
                <div className="ms-auto flex min-w-0 max-w-full items-center justify-end gap-2 [@container(max-width:640px)]:ms-0 [@container(max-width:640px)]:w-full">
                  {(catalog.length > 0 || filtered) && (
                    <>
                      <InputGroup
                        data-search-field=""
                        className="h-[34px] w-[190px] rounded-[8px] border-transparent bg-muted shadow-none dark:bg-muted [@container(max-width:640px)]:w-auto [@container(max-width:640px)]:flex-1"
                      >
                        <InputGroupAddon>
                          <HugeiconsIcon icon={Search01Icon} size={16} aria-hidden="true" />
                        </InputGroupAddon>
                        <InputGroupInput
                          ref={search}
                          type="search"
                          className="h-full text-xs md:text-xs [&::-webkit-search-cancel-button]:appearance-none"
                          aria-label={hidden ? "搜索连接器、用途或标签" : "搜索连接器、用途、标签、创建者或账号"}
                          placeholder="搜索连接器"
                          value={query}
                          onCompositionStart={() => setBeforeComposition(query)}
                          onCompositionEnd={(event) => {
                            setQuery(event.currentTarget.value)
                            setBeforeComposition(undefined)
                            resetPage()
                          }}
                          onChange={(e) => {
                            setQuery(e.target.value)
                            if (beforeComposition === undefined) resetPage()
                          }}
                        />
                        {query && (
                          <InputGroupAddon align="inline-end">
                            <InputGroupButton size="icon-xs" aria-label="清空搜索" onClick={clearSearch}>
                              <HugeiconsIcon icon={Cancel01Icon} className="size-[13px]" aria-hidden="true" />
                            </InputGroupButton>
                          </InputGroupAddon>
                        )}
                      </InputGroup>
                      <Popover
                        open={filtersOpen}
                        onOpenChange={(open) => {
                          setFiltersOpen(open)
                          if (open) {
                            setTagQuery("")
                            setTagLimit(30)
                            setTagDirectory(undefined)
                          }
                        }}
                      >
                        <PopoverTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="relative text-muted-foreground data-[active]:bg-muted data-[active]:text-foreground"
                              data-active={filtersActive || undefined}
                              aria-label="筛选连接器"
                              title="筛选连接器"
                            />
                          }
                        >
                          <HugeiconsIcon icon={FilterHorizontalIcon} className="size-[18px]" aria-hidden="true" />
                          {filtersActive && (
                            <span
                              aria-hidden="true"
                              className="absolute right-[3px] top-[3px] size-[5px] rounded-full bg-primary"
                            />
                          )}
                        </PopoverTrigger>
                        <PopoverContent
                          align="end"
                          aria-label="筛选连接器"
                          className="max-h-[min(80dvh,var(--available-height))] w-72 max-w-[85vw] gap-3 overflow-y-auto overscroll-contain p-3"
                        >
                          {defaults && (
                            <Field orientation="horizontal" className="justify-between gap-3 border-b pb-3">
                              <FieldLabel htmlFor={defaultsFilterId} className="cursor-pointer font-normal">
                                仅看默认启用
                              </FieldLabel>
                              <Switch
                                id={defaultsFilterId}
                                aria-label="仅看默认启用"
                                checked={onlyDefaults}
                                onCheckedChange={(checked) => {
                                  setOnlyDefaults(checked)
                                  resetPage()
                                }}
                              />
                            </Field>
                          )}
                          <RadioGroup
                            aria-label="连接状态"
                            value={filter}
                            onValueChange={(value) => {
                              const next = filters.find((item) => item === value)
                              if (next) {
                                setFilter(next)
                                resetPage()
                              }
                            }}
                            className="gap-1"
                          >
                            {filters.map((item) => (
                              <Label
                                key={item}
                                className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 font-normal hover:bg-muted"
                              >
                                <RadioGroupItem value={item} />
                                {item}
                              </Label>
                            ))}
                          </RadioGroup>
                          {source === "团队提供" && (
                            <div className="min-w-0 space-y-3 border-t pt-3">
                              <Input
                                ref={tagSearch}
                                data-search-field=""
                                type="search"
                                aria-label="搜索标签"
                                placeholder="搜索标签"
                                value={tagQuery}
                                onChange={(event) => {
                                  setTagQuery(event.target.value)
                                  setTagLimit(30)
                                  if (tagList.current) tagList.current.scrollTop = 0
                                }}
                              />
                              <div
                                ref={tagList}
                                data-tag-filter-scroll=""
                                role="group"
                                aria-label="标签"
                                aria-busy={tagDirectory === undefined}
                                className="-me-3 max-h-64 space-y-1 overflow-y-auto overscroll-contain pe-3 [scrollbar-gutter:stable]"
                                onScroll={(event) => {
                                  const node = event.currentTarget
                                  if (
                                    node.scrollHeight - node.scrollTop - node.clientHeight <= 48 &&
                                    tagLimit < tagOptions.length
                                  )
                                    setTagLimit(Math.min(tagOptions.length, tagLimit + 30))
                                }}
                              >
                                {tagDirectory === undefined ? (
                                  loadingStatus
                                ) : tagDirectory === null ? (
                                  <div role="alert" className="space-y-2 py-2 text-sm">
                                    <p className="text-muted-foreground">暂时无法读取标签</p>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => {
                                        tagSearch.current?.focus()
                                        setTagRetry((value) => value + 1)
                                      }}
                                    >
                                      重试
                                    </Button>
                                  </div>
                                ) : tagOptions.length ? (
                                  tagOptions.slice(0, tagLimit).map((item) => (
                                    <Label
                                      key={item.id}
                                      className="flex min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-1.5 font-normal hover:bg-accent"
                                    >
                                      <Checkbox
                                        checked={tags.includes(item.id)}
                                        onCheckedChange={(checked) =>
                                          changeTags(
                                            checked ? [...tags, item.id] : tags.filter((id) => id !== item.id)
                                          )
                                        }
                                      />
                                      <span className="min-w-0 flex-1 truncate" title={item.name}>
                                        {item.name}
                                      </span>
                                      <span className="text-xs tabular-nums text-muted-foreground">
                                        {tagCounts.get(item.id)}
                                      </span>
                                    </Label>
                                  ))
                                ) : (
                                  <p role="status" className="py-3 text-muted-foreground">
                                    没有匹配的标签
                                  </p>
                                )}
                              </div>
                              {!!tags.length && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    changeTags([])
                                    tagSearch.current?.focus()
                                  }}
                                >
                                  清除标签
                                </Button>
                              )}
                            </div>
                          )}
                        </PopoverContent>
                      </Popover>
                    </>
                  )}
                  <div role="group" aria-label="目录布局" className="flex gap-0.5 border-s ps-2">
                    {(["list", "cards"] as const).map((value) => {
                      const label = value === "list" ? "紧凑列表" : "双列卡片"
                      return (
                        <Tooltip key={value}>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                className="size-[29px] text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                                aria-pressed={layout === value}
                                aria-label={label}
                                onClick={() => setLayout(value)}
                              />
                            }
                          >
                            <HugeiconsIcon
                              icon={value === "list" ? Menu01Icon : GridViewIcon}
                              size={16}
                              aria-hidden="true"
                            />
                          </TooltipTrigger>
                          <TooltipContent>{label}</TooltipContent>
                        </Tooltip>
                      )
                    })}
                  </div>
                </div>
              </div>
              {filtered && (
                <div className="flex flex-wrap items-center gap-2">
                  {selectedDefaults && (
                    <Button
                      size="xs"
                      variant="secondary"
                      aria-label="移除筛选：仅看默认启用"
                      onClick={() => {
                        setOnlyDefaults(false)
                        resetPage()
                        search.current?.focus()
                      }}
                    >
                      仅看默认启用 <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
                    </Button>
                  )}
                  {filter !== "全部" && (
                    <Button
                      size="xs"
                      variant="secondary"
                      aria-label={"移除筛选：" + filter}
                      onClick={() => {
                        setFilter("全部")
                        resetPage()
                        search.current?.focus()
                      }}
                    >
                      {filter}
                      <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
                    </Button>
                  )}
                  {!!tags.length && (
                    <Button
                      size="xs"
                      variant="secondary"
                      className="max-w-full"
                      aria-label={"清除标签，共 " + tags.length + " 项"}
                      onClick={() => {
                        changeTags([])
                        search.current?.focus()
                      }}
                    >
                      <span className="truncate">标签 · {tags.length}</span>
                      <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-[26px] text-xs text-muted-foreground"
                    onClick={clearFilters}
                  >
                    清除筛选
                  </Button>
                </div>
              )}
            </div>
            <p className="sr-only" role="status">
              {!loading && visible.length > 0 && "共 " + visible.length + " 个连接器"}
            </p>
            <TabsContent
              key={source}
              value={source}
              tabIndex={visible.length ? -1 : 0}
              className="min-w-0 space-y-3 rounded-xl focus-visible:ring-2 focus-visible:ring-ring"
            >
              {loading && !visible.length ? (
                loadingStatus
              ) : !visible.length ? (
                <Empty role="status" className="min-h-[260px] px-6">
                  <EmptyHeader>
                    <EmptyTitle className="text-sm font-normal text-muted-foreground">{emptyTitle}</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              ) : (
                <ul
                  aria-label="连接器列表"
                  aria-busy={loading}
                  className={
                    layout === "cards"
                      ? "grid grid-cols-1 gap-4 [@container(min-width:641px)]:grid-cols-2"
                      : "grid grid-cols-1 gap-1"
                  }
                >
                  {visible.slice(0, limit).map((row) => (
                    <CatalogItem
                      key={row.service.id}
                      row={row}
                      client={client}
                      list={layout === "list"}
                      hidden={hidden}
                      loading={loading}
                      changeTags={changeTags}
                      openService={openService}
                      sharePolicy={rules?.share}
                      onEdit={canWrite ? openEditor : undefined}
                      onRemove={(button, id) => void openEditor(button, id, true)}
                      test={test}
                      onTest={testConnection}
                      defaults={defaults}
                      changing={changing}
                      changeDefault={changeDefault}
                    />
                  ))}
                </ul>
              )}
              {hasMore &&
                (canObserve ? (
                  <div ref={bottom} aria-hidden="true" className="h-px" />
                ) : (
                  <Button
                    size="sm"
                    className="mx-auto flex"
                    variant="ghost"
                    onClick={() => setLimit((n) => n + batchSize)}
                  >
                    显示更多
                  </Button>
                ))}
            </TabsContent>
          </Tabs>
        </>
      )}
      {detail && selection?.entry === "share" && (
        <ConnectorSharingDialog
          key={detail.service.id}
          service={detail.service}
          title={detail.title}
          user={user}
          hidden={hidden}
          client={client}
          policy={rules?.share}
          checkingPolicy={!rules || !!rules.checking}
          reloadRules={reloadRules}
          onWorkspaceAuthError={authFailed}
          onClose={(changed) => {
            closeService()
            if (changed) refresh()
          }}
        />
      )}
      {detail && selection && selection.entry !== "share" && (
        <ConnectorDetail
          key={detail.service.id}
          service={detail.service}
          icon={<ServiceIcon service={detail.service} client={client} size="lg" />}
          user={user}
          client={client}
          startAt={selection.entry}
          sessionSetup={setup?.id === detail.service.id && selection.entry === "enable"}
          defaultAccount={
            setup?.id === detail.service.id ? setup?.account : defaults?.bindings.get(detail.service.id)
          }
          defaultEnabled={!setup && defaults?.enabled.has(detail.service.id)}
          onEnable={
            setup?.id === detail.service.id && selection.entry === "enable" && !deviceChanged
              ? async (accountId) => {
                  if (changing) return
                  setChanging(true)
                  try {
                    await setup.enable(accountId)
                  } catch (err) {
                    showToast({ status: "error", title: err instanceof Error ? err.message : "未能启用连接器" })
                  } finally {
                    setChanging(false)
                  }
                }
              : defaults && !deviceChanged
                ? (accountId) => changeDefault(detail, true, accountId)
                : undefined
          }
          preferenceError={deviceChanged || setup ? undefined : preferenceError}
          reloadPreferences={() => setReloadPreferences((n) => n + 1)}
          changingDefault={changing}
          requestId={detail.pending ? requests.get(selection.id) : undefined}
          onCredentialSaved={() => dismissCredentialIssue(detail.service.id)}
          onWorkspaceAuthError={authFailed}
          onRequestChange={(id) => {
            authorizationRecord(user, selection.id).write(id)
            setRequests((current) => {
              const next = new Map(current)
              if (id) next.set(selection.id, id)
              else next.delete(selection.id)
              return next
            })
          }}
          loading={loading}
          refresh={refresh}
          onClose={closeService}
        />
      )}
    </section>
  )
}

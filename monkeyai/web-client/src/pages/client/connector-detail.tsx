import { useContext, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ScheduleComposerContext, useResourceTarget } from "./device-skill-context"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Tick02Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from "@hugeicons/core-free-icons"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Item, ItemContent, ItemDescription } from "@/components/ui/item"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { writeClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import {
  accountLabels,
  ConnectorRefreshRequired,
  connectorTestSummary,
  credentialFieldIssue,
  credentialHeaderLimit,
  defaultConnectorAccount,
  filterConnectorTools,
  presentation,
  selectedAccount,
  WorkspaceAuthError,
  type Authorization,
  type Connector,
  type ConnectorAccount,
  type ConnectorClient,
  type ConnectorTool,
} from "@/lib/workspace-connectors"
import { maskEmail, useIdentityPreference } from "./identity-preference"
import "./connector-access.css"

type Props = {
  service: Connector
  icon: ReactNode
  client: ConnectorClient
  user: string
  loading: boolean
  startAt: "detail" | "connect" | "enable"
  defaultAccount?: string
  defaultEnabled?: boolean
  changingDefault: boolean
  sessionSetup?: boolean
  onEnable?: (accountId: string) => void
  preferenceError?: string
  reloadPreferences: () => void
  requestId?: string
  onCredentialSaved: () => void
  onTested: (service: Connector, account?: ConnectorAccount) => void
  onRequestChange: (id?: string) => void
  onWorkspaceAuthError: (reason: WorkspaceAuthError) => void
  refresh: () => void
  onClose: () => void
}

type Edit =
  | { action: "connect"; account?: ConnectorAccount; fromCatalog?: boolean }
  | { action: "disconnect" | "edit"; account: ConnectorAccount }
type PendingAuth = Pick<Authorization, "id"> & { authorization_url?: string; blocked?: boolean }
type CredentialFeedback = { status: "success" | "info"; title: string }

function AuthorizationProgress({
  request,
  client,
  onClose,
  onFinish,
  onFailure,
}: {
  request: PendingAuth
  client: ConnectorClient
  onClose: () => void
  onFinish: (feedback: CredentialFeedback, accountId?: string) => void
  onFailure: (error: Error) => void
}) {
  const [phase, setPhase] = useState<"checking" | "pending" | "processing" | "unavailable">("checking")
  const [manual, setManual] = useState(!!request.blocked)
  const [retry, setRetry] = useState(0)
  const finish = useEffectEvent(onFinish)
  const fail = useEffectEvent(onFailure)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    function checkOnReturn() {
      if (document.hidden || timer === undefined) return
      window.clearTimeout(timer)
      void check()
    }
    async function check() {
      timer = undefined
      try {
        const { status, accountId } = await client.status(request.id, controller.signal)
        if (controller.signal.aborted) return
        if (status === "succeeded") return finish({ status: "success", title: "账号已授权" }, accountId)
        if (status === "expired") return fail(new Error("授权链接已过期。"))
        if (status === "failed") return fail(new Error("授权未完成。"))
        if (status === "processing") setManual(false)
        setPhase(status === "processing" ? "processing" : "pending")
        timer = window.setTimeout(check, document.hidden ? 5000 : 2000)
      } catch (reason) {
        if (controller.signal.aborted) return
        if (reason instanceof WorkspaceAuthError || reason instanceof ConnectorRefreshRequired) return fail(reason)
        setPhase("unavailable")
      }
    }
    document.addEventListener("visibilitychange", checkOnReturn)
    void check()
    return () => {
      document.removeEventListener("visibilitychange", checkOnReturn)
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [client, request.id, retry])
  return (
    <>
      {phase === "unavailable" ? (
        <p role="alert" className="text-destructive">
          暂时无法确认授权结果。
        </p>
      ) : manual ? (
        <p role="status">授权页未自动打开。</p>
      ) : (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Spinner />
          {phase === "checking"
            ? "正在查询授权进度…"
            : phase === "processing"
              ? "正在确认授权结果…"
              : "等待在授权页确认…"}
        </p>
      )}
      <DialogFooter>
        {phase === "pending" && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onFinish({ status: "info", title: "已停止等待，外部授权仍可能生效。" })}
          >
            停止等待
          </Button>
        )}
        {!manual && (
          <Button size="sm" variant="outline" onClick={onClose}>
            稍后查看
          </Button>
        )}
        {(phase === "pending" || manual) && request.authorization_url && (
          <a
            className={buttonVariants({ size: "sm" })}
            href={request.authorization_url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setManual(false)}
          >
            打开授权页
            <HugeiconsIcon icon={ArrowUpRight01Icon} aria-hidden="true" />
          </a>
        )}
        {phase === "unavailable" && (
          <Button
            size="sm"
            variant={manual ? "outline" : "default"}
            onClick={() => {
              setPhase("checking")
              setRetry((n) => n + 1)
            }}
          >
            重新查询
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

function ToolItem({ tool }: { tool: ConnectorTool }) {
  const description = tool.description?.trim()
  const ending = tool.name.split("__").at(-1) || tool.name
  const suffix = Array.from(ending).slice(-16).join("")
  const prefix = tool.name.slice(0, -suffix.length)
  const [feedback, setFeedback] = useState("")
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(""), 2000)
    return () => window.clearTimeout(timer)
  }, [feedback])
  return (
    <Item render={<li />} size="sm" className="tool-catalog-item rounded-none border-0 p-0">
      <ItemContent className="min-w-0">
        <details className="group/tool min-w-0">
          <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span className="flex min-w-0 flex-1 flex-col gap-[5px]">
              <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <code
                  title={tool.name}
                  className="inline-flex min-w-0 max-w-full items-baseline font-mono font-normal group-open/tool:block group-open/tool:select-text"
                >
                  {prefix && (
                    <span
                      className={cn(
                        "truncate group-open/tool:whitespace-normal",
                        Array.from(tool.name).length > 32 &&
                          "max-w-[8ch] text-muted-foreground group-open/tool:text-foreground"
                      )}
                    >
                      {prefix}
                    </span>
                  )}
                  <span className="max-w-full shrink-0 truncate group-open/tool:whitespace-normal">{suffix}</span>
                </code>
                {tool.credits_per_call > 0 && (
                  <Badge variant="secondary">每次调用 {tool.credits_per_call} 积分</Badge>
                )}
              </span>
              {description && (
                <span
                  aria-hidden="true"
                  className="line-clamp-2 text-xs leading-[1.6] text-muted-foreground group-open/tool:hidden"
                >
                  {description}
                </span>
              )}
            </span>
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground opacity-[0.65] transition-transform [transition-duration:140ms] group-open/tool:rotate-90 motion-reduce:transition-none"
            />
          </summary>
          <div className="tool-catalog-body flex min-w-0 items-start justify-end gap-2">
            {description && (
              <ItemDescription className="min-w-0 flex-1 line-clamp-none select-text whitespace-pre-wrap text-xs leading-[1.6]">
                {description}
              </ItemDescription>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              title={feedback || "复制工具名称"}
              aria-label={feedback || "复制工具名称"}
              onClick={async () => {
                try {
                  await writeClipboard(tool.name)
                  setFeedback("已复制")
                } catch {
                  setFeedback("复制失败")
                }
              }}
            >
              <HugeiconsIcon
                icon={feedback === "已复制" ? Tick02Icon : Copy01Icon}
                className="size-3"
                aria-hidden="true"
              />
              <span role="status" className="sr-only">
                {feedback}
              </span>
            </Button>
            {feedback === "复制失败" && <span className="text-xs text-destructive">{feedback}</span>}
          </div>
        </details>
      </ItemContent>
    </Item>
  )
}

type ToolList = ConnectorTool[] | "loading" | "refresh" | { error: string; snapshot?: boolean }

function Tools({
  label,
  list,
  actions,
  emptyLabel,
  result,
  reload,
  disabled,
}: {
  label: string
  list: ToolList
  actions: ReactNode
  emptyLabel: string
  result?: string
  reload: () => void
  disabled: boolean
}) {
  const [query, setQuery] = useState("")
  const heading = useRef<HTMLHeadingElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const ready = Array.isArray(list)
  const failure = !ready && typeof list === "object" ? list.error : undefined
  const items = ready ? filterConnectorTools(list, query) : []
  return (
    <section className="connector-access-tools" aria-label={label + "的工具"}>
      <div className="connector-tools-toolbar">
        <h3
          ref={heading}
          tabIndex={-1}
          className="outline-none"
        >
          工具
          {ready && (
            <span role="status">
              {query.trim() ? items.length + " / " + list.length : list.length}
            </span>
          )}
        </h3>
        {((ready && !!list.length) || !!query) && (
          <InputGroup
            data-tool-search=""
            className="connector-tools-search"
          >
            <InputGroupAddon>
              <HugeiconsIcon icon={Search01Icon} className="size-[15px]" aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              ref={search}
              className="h-full [&::-webkit-search-cancel-button]:appearance-none"
              aria-label="搜索工具名称或说明"
              placeholder="搜索工具名称或说明"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery("")
                    search.current?.focus()
                  }}
                >
                  <HugeiconsIcon icon={Cancel01Icon} className="size-[13px]" aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        )}
        {ready && (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground"
            title="从服务刷新工具"
            aria-label={"刷新工具：" + label}
            disabled={disabled}
            onClick={() => {
              heading.current?.focus()
              reload()
            }}
          >
            <HugeiconsIcon icon={RefreshIcon} className="size-3.5" aria-hidden="true" />
          </Button>
        )}
        {actions}
      </div>
      {ready && result && <p role="status" className="pt-2 text-sm text-muted-foreground">{result}</p>}
      {!items.length ? (
        <div
          role={failure ? "alert" : undefined}
          className="connector-tools-empty"
        >
          {list === "loading" ? (
            <div role="status">
              <Spinner />
              <span className="sr-only">正在读取工具</span>
            </div>
          ) : !ready ? (
            <>
              {failure ? <p>暂时无法加载工具列表，请重试。</p> : result && <span role="status">{result}</span>}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  heading.current?.focus()
                  reload()
                }}
              >
                {failure ? "重新加载" : "刷新工具"}
              </Button>
              {failure && (
                <details className="max-w-full text-xs">
                  <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    查看错误详情
                  </summary>
                  <p className="mt-2 select-text [overflow-wrap:anywhere]">{failure}</p>
                </details>
              )}
            </>
          ) : (
            <span role="status">{query.trim() ? "没有匹配的工具" : emptyLabel}</span>
          )}
        </div>
      ) : (
        <ul className="connector-tools-list">
          {items.map((tool) => (
            <ToolItem key={tool.id} tool={tool} />
          ))}
        </ul>
      )}
    </section>
  )
}

export function ConnectorSecretInput({
  visible,
  onToggle,
  toggleDisabled,
  label,
  ...input
}: Omit<React.ComponentProps<"input">, "type"> & {
  id: string
  visible: boolean
  onToggle(): void
  toggleDisabled: boolean
  label: string
}) {
  const title = visible ? "隐藏内容" : "显示内容"
  return (
    <InputGroup className="bg-background shadow-none">
      <InputGroupInput
        {...input}
        type={visible ? "text" : "password"}
        dir="ltr"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="none"
        autoComplete="new-password"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
          title={title}
          aria-label={title + "：" + label}
          aria-controls={input.id}
          aria-pressed={visible}
          disabled={toggleDisabled}
          onClick={onToggle}
        >
          <HugeiconsIcon icon={visible ? ViewOffSlashIcon : ViewIcon} className="size-[15px]" aria-hidden="true" />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}

// 创建服务与编辑凭证使用同一组字段。只记录行号、键名和显隐状态，值从当前表单读取。
export function useCredentialHeaders(headerNames: string[] = ["Authorization"]) {
  const [issue, setIssue] = useState<ReturnType<typeof credentialFieldIssue>>()
  const issueId = useId()
  const initialFields = () => headerNames.map((key, id) => ({ id, key, visible: false }))
  const [fields, setFields] = useState(initialFields)
  const next = useRef(fields.length)
  const addHeader = useRef<HTMLButtonElement>(null)
  const headerId = useId()

  function reset() {
    setFields(initialFields())
    setIssue(undefined)
  }

  function read(form: HTMLFormElement, data: FormData) {
    const entries = fields.map<[string, string]>(({ id }) => [
      String(data.get("key" + id) ?? "").trim(),
      String(data.get("value" + id) ?? ""),
    ])
    const invalid = credentialFieldIssue(entries)
    setIssue(invalid)
    if (invalid) {
      if (invalid.field === "add") addHeader.current?.focus()
      else {
        const input = form.elements.namedItem(invalid.field + fields[invalid.index].id)
        if (input instanceof HTMLInputElement) input.focus()
      }
      return
    }
    setFields((rows) => rows.map((row) => ({ ...row, visible: false })))
    return Object.fromEntries(entries)
  }

  function render(busy: boolean) {
    return (
      <section aria-label="请求头" className="min-w-0 space-y-2.5">
        <fieldset
          disabled={busy}
          className="connector-headers min-w-0 overflow-hidden rounded-lg border border-border/70"
          onInput={() => setIssue(undefined)}
        >
          <div
            aria-hidden="true"
            className="connector-header-row border-b border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          >
            <span>请求头名称</span>
            <span>凭证值</span>
          </div>
          <div className="space-y-2 p-3">
            {fields.map(({ id, key, visible }, index) => {
              const error = issue?.index === index ? issue : undefined
              const keyError = error?.field === "key"
              const valueError = error?.field === "value"
              const keyId = headerId + "-key-" + id
              const valueId = headerId + "-value-" + id
              return (
                <div key={id} className="connector-header-row">
                  <Field className="min-w-0 gap-1" data-invalid={keyError}>
                    <FieldLabel htmlFor={keyId} className="sr-only">请求头名称 {index + 1}</FieldLabel>
                    <Input
                      id={keyId}
                      name={"key" + id}
                      className="bg-background shadow-none"
                      value={key}
                      onChange={(event) => {
                        const key = event.currentTarget.value
                        setFields((rows) => rows.map((row) => (row.id === id ? { ...row, key } : row)))
                      }}
                      autoFocus={id >= headerNames.length}
                      dir="ltr"
                      spellCheck={false}
                      autoCapitalize="none"
                      autoComplete="off"
                      required
                      maxLength={256}
                      placeholder="X-API-Key"
                      aria-invalid={keyError}
                      aria-describedby={keyError ? issueId : undefined}
                    />
                  </Field>
                  <Field className="min-w-0 gap-1" data-invalid={valueError}>
                    <FieldLabel htmlFor={valueId} className="sr-only">凭证值 {index + 1}</FieldLabel>
                    <ConnectorSecretInput
                      id={valueId}
                      name={"value" + id}
                      required
                      maxLength={16384}
                      placeholder="输入凭证值"
                      aria-invalid={valueError}
                      aria-describedby={valueError ? issueId : undefined}
                      label={"凭证值 " + (index + 1)}
                      visible={visible}
                      toggleDisabled={busy}
                      onToggle={() =>
                        setFields((rows) =>
                          rows.map((row) => (row.id === id ? { ...row, visible: !row.visible } : row))
                        )
                      }
                    />
                  </Field>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    title="移除"
                    aria-label={"删除第 " + (index + 1) + " 个请求头"}
                    disabled={busy}
                    onClick={(event) => {
                      const adjacent = fields[index + 1] ?? fields[index - 1]
                      const input = adjacent && event.currentTarget.form?.elements.namedItem("key" + adjacent.id)
                      if (input instanceof HTMLInputElement) input.focus()
                      else addHeader.current?.focus()
                      setIssue(undefined)
                      setFields((old) => old.filter((item) => item.id !== id))
                    }}
                  >
                    <HugeiconsIcon icon={Delete02Icon} className="size-[15px]" aria-hidden="true" />
                  </Button>
                  {error && (
                    <p id={issueId} role="alert" className="col-span-full text-xs text-destructive">
                      {error.message}
                    </p>
                  )}
                </div>
              )
            })}
            {!fields.length && <p className="py-2 text-center text-xs text-muted-foreground">暂无请求头</p>}
          </div>
          <div className="border-t border-border/60 px-2 py-1.5">
            <Button
              ref={addHeader}
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
              disabled={busy || fields.length >= credentialHeaderLimit}
              aria-describedby={issue?.field === "add" ? issueId : undefined}
              onClick={() => {
                setIssue(undefined)
                setFields([...fields, { id: next.current++, key: "", visible: false }])
              }}
            >
              <HugeiconsIcon icon={PlusSignIcon} className="size-3.5" aria-hidden="true" />
              添加请求头
            </Button>
            {issue?.field === "add" && (
              <p role="alert" id={issueId} className="px-2 text-xs text-destructive">
                {issue.message}
              </p>
            )}
          </div>
        </fieldset>
      </section>
    )
  }
  const hasHeader = (name: string) => fields.some(({ key }) => key.trim().toLowerCase() === name.toLowerCase())
  return { read, reset, render, hasRows: fields.length > 0, hasHeader }
}

function AccountForm({
  id,
  edit,
  service,
  busy,
  submit,
  plan,
}: {
  id: string
  edit: Edit
  service: Connector
  busy: boolean
  submit: (name: string, headers?: Record<string, string>) => void
  plan?: boolean
}) {
  const { t } = useTranslation("schedule")
  const account = edit.account
  const [name, setName] = useState(account?.name ?? "")
  const nameInput = useRef<HTMLInputElement>(null)
  const nameId = id + "-name"
  const nameErrorId = nameId + "-error"
  const [nameInvalid, setNameInvalid] = useState(false)
  const oauth = service.authorization_method === "oauth"
  const connect = edit.action === "connect"
  const canReplace = edit.action === "edit" && service.authorization_method === "http_header"
  const [replace, setReplace] = useState(canReplace && account?.authorization_status !== "authorized")
  const editHeaders = (connect && !oauth) || (canReplace && replace)
  const headers = useCredentialHeaders(
    account?.header_names?.length ? account.header_names : [service.auth_header_name || "Authorization"]
  )
  return (
    <form
      id={id}
      noValidate
      className="grid min-w-0 grid-cols-1 gap-5 empty:hidden"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (busy) return
        if (nameInput.current && !name.trim()) {
          setNameInvalid(true)
          nameInput.current.focus()
          return
        }
        if (!editHeaders) {
          submit(name.trim())
          return
        }
        const values = headers.read(event.currentTarget, new FormData(event.currentTarget))
        if (values) submit(name.trim(), values)
      }}
    >
      {edit.action === "disconnect" ? (
        <p>使用这份凭证的对话需要改用其他凭证才能继续调用工具。已生成的内容和其他账号不受影响。</p>
      ) : (
        <>
          {(!connect || !account) && (
            <Field data-invalid={nameInvalid}>
              <FieldLabel htmlFor={nameId}>
                {plan ? t("translation:resources.credentialName") : "凭证名称"}<span aria-hidden="true">*</span>
              </FieldLabel>
              <Input
                id={nameId}
                ref={nameInput}
                className="shadow-none"
                dir="auto"
                required
                autoFocus
                maxLength={128}
                value={name}
                disabled={busy}
                aria-invalid={nameInvalid}
                aria-describedby={nameInvalid ? nameErrorId : undefined}
                onChange={(event) => {
                  setName(event.target.value)
                  if (event.target.value.trim()) setNameInvalid(false)
                }}
                placeholder={plan ? undefined : "例如：工作账号"}
              />
              {nameInvalid && <FieldError id={nameErrorId}>{plan ? t("translation:resources.credentialNameRequired") : "请填写凭证名称。"}</FieldError>}
            </Field>
          )}
          {canReplace && (
            <div className="flex items-center gap-2">
              <Checkbox
                id={id + "-replace"}
                checked={replace}
                disabled={busy}
                onCheckedChange={(checked) => {
                  setReplace(checked)
                  if (!checked) headers.reset()
                }}
              />
              <Label htmlFor={id + "-replace"} className="cursor-pointer font-normal">
                替换认证请求头
              </Label>
            </div>
          )}
          {editHeaders && (
            <div className="min-w-0 space-y-2.5">
              {headers.render(busy)}
              {account && <p className="text-xs text-muted-foreground">保存将替换这份凭证的全部认证请求头。</p>}
            </div>
          )}
        </>
      )}
    </form>
  )
}

function AccountSummary({ account, label, plan }: { account: ConnectorAccount; label: string; plan?: boolean }) {
  const { t, i18n } = useTranslation("schedule")
  const locale = plan ? i18n.language : "zh-CN"
  function status() {
    if (account.authorization_status === "revoked") return plan ? t("connectorPicker.revoked") : "已撤销"
    if (account.authorization_status !== "authorized") return plan ? t("translation:pages.tools.notAuthorized") : "需要授权"
    if (account.connection_status === "connected") return plan ? t("translation:pages.tools.statuses.connected") : "连接正常"
    const failed = account.connection_status === "error"
    if (!plan) return failed ? "已授权 · 测试失败" : "已授权 · 未测试"
    return t("translation:pages.tools.authorized") + " · " + t(failed ? "translation:pages.tools.statuses.error" : "translation:pages.tools.statuses.unknown")
  }
  const dates = [
    account.created_at && (plan ? t("connectorPicker.added") : "添加于") + " " + new Date(account.created_at).toLocaleDateString(locale),
    account.last_checked_at && (plan ? t("connectorPicker.lastChecked") : "上次测试") + " " + new Date(account.last_checked_at).toLocaleString(locale),
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <>
      <bdi className="min-w-0 leading-5">{label}</bdi>
      <span title={dates || undefined} className={cn("text-xs text-muted-foreground", plan ? "max-w-full whitespace-normal" : "shrink-0")}>
        {status()}
      </span>
    </>
  )
}

export function ConnectorDetail({
  service,
  icon,
  client,
  user,
  loading,
  refresh,
  onClose,
  startAt,
  defaultAccount,
  defaultEnabled,
  changingDefault,
  sessionSetup,
  onEnable,
  preferenceError,
  reloadPreferences,
  requestId,
  onCredentialSaved,
  onTested,
  onRequestChange,
  onWorkspaceAuthError,
}: Props) {
  const targetLabel = useResourceTarget()
  const { t } = useTranslation("schedule")
  const planSetup = useContext(ScheduleComposerContext) && sessionSetup
  const view = presentation(service, user, requestId)
  const { showToast } = useAppToast()
  const [hidden] = useIdentityPreference()
  const accounts = service.credentials ?? []
  const enableFlow = startAt === "enable" && view.personal && !view.draft
  const [selectedId, setSelectedId] = useState<string | undefined>(enableFlow ? defaultAccount : undefined)
  const chosen = selectedAccount(accounts, selectedId)
  const enableAccount = chosen && defaultConnectorAccount(service, chosen.id)
  const alreadyEnabled = !!enableAccount && defaultEnabled && defaultAccount === enableAccount
  const oauth = service.authorization_method === "oauth"
  const [edit, setEdit] = useState<Edit | undefined>(
    view.canAddAccount && (startAt === "connect" || (sessionSetup && enableFlow && !accounts.length))
      ? { action: "connect", fromCatalog: startAt === "connect" }
      : undefined
  )
  const [launch, setLaunch] = useState<PendingAuth>()
  const [busy, setBusy] = useState("")
  const [target, setTarget] = useState<ConnectorAccount>()
  const [error, setError] = useState<Error>()
  const [testWarning, setTestWarning] = useState("")
  const [tools, setTools] = useState<ToolList>()
  const [recheck, setRecheck] = useState(false)
  const formId = useId()
  const active = useRef<AbortController | null>(null)
  const first = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const repairButton = useRef<HTMLButtonElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const revokeButton = useRef<HTMLButtonElement>(null)
  const disabled = loading || !!busy || changingDefault
  const stale = error instanceof ConnectorRefreshRequired
  const labels = accountLabels(accounts, hidden ? maskEmail : (name) => name)
  const accountLabel = (a: ConnectorAccount) => labels.get(a.id) ?? (planSetup ? t("connectorPicker.credential") : "所选账号")
  useEffect(
    () => () => {
      active.current?.abort()
      active.current = null
    },
    []
  )
  useEffect(() => {
    if ((edit?.account && edit.action !== "edit") || requestId || error) {
      if (body.current) body.current.scrollTop = 0
      first.current?.focus()
    }
  }, [edit, requestId, error])

  function reset() {
    if (requestId) onRequestChange(undefined)
    active.current?.abort()
    active.current = null
    setBusy("")
    setTarget(undefined)
    setTestWarning("")
    setError(undefined)
    setEdit(undefined)
    setLaunch(undefined)
    setRecheck(false)
    setTools(undefined)
  }
  function cancelEdit() {
    if (!edit || busy) return
    if (edit.action === "connect" && edit.fromCatalog) return onClose()
    const trigger = !edit.account
      ? addButton
      : edit.action === "connect"
        ? repairButton
        : edit.action === "edit"
          ? editButton
          : revokeButton
    reset()
    requestAnimationFrame(() => (trigger.current ?? first.current)?.focus())
  }
  function finish(feedback: CredentialFeedback, accountId?: string) {
    reset()
    setSelectedId(accountId ?? (enableFlow ? defaultAccount : undefined))
    showToast(feedback)
    requestAnimationFrame(() => {
      if (body.current) body.current.scrollTop = 0
      first.current?.focus()
    })
    refresh()
  }
  async function run(
    label: string,
    work: (signal: AbortSignal) => Promise<void>,
    account?: ConnectorAccount,
    recovery?: "tools" | "catalog"
  ) {
    if (active.current || loading) return
    function fail(failure: Error) {
      // 只读失败留在工具区；账号或服务已变更时，必须先刷新目录。
      if (recovery === "tools" && !(failure instanceof ConnectorRefreshRequired)) {
        setTools({ error: failure.message })
      } else setError(failure)
    }
    const controller = new AbortController()
    active.current = controller
    const timer = window.setTimeout(() => {
      if (active.current !== controller) return
      controller.abort()
      fail(
        edit
          ? new ConnectorRefreshRequired("等待超时，操作结果未确认，请勿重复提交。")
          : new Error("服务响应超时，请稍后再试。")
      )
    }, 90000)
    setBusy(label)
    setTarget(account)
    setTestWarning("")
    setError(undefined)
    try {
      await work(controller.signal)
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (reason instanceof WorkspaceAuthError) return onWorkspaceAuthError(reason)
        fail(reason instanceof Error && !(reason instanceof SyntaxError) ? reason : new Error("无法读取服务响应。"))
        if (recovery === "catalog" && !(reason instanceof ConnectorRefreshRequired)) refresh()
      }
    } finally {
      window.clearTimeout(timer)
      if (active.current === controller) {
        active.current = null
        setBusy("")
      }
    }
  }
  function submit(name: string, headers?: Record<string, string>) {
    if (!edit || disabled || active.current) return
    const account = edit.account
    if (edit.action === "connect" && oauth) {
      let popup: Window | null = null
      try {
        popup = window.open("about:blank", "_blank")
        if (popup) popup.opener = null
      } catch {
        popup?.close()
        popup = null
      }
      void run("正在获取授权地址", async (signal) => {
        try {
          const request = await client.authorize(service, signal, name, account)
          signal.throwIfAborted()
          let blocked = true
          try {
            if (popup && !popup.closed) {
              popup.location.replace(request.authorization_url)
              blocked = false
            }
          } catch {
            // 跳转受阻时仍可用原请求的链接，不再申请授权。
            popup?.close()
          }
          setLaunch({ id: request.id, authorization_url: request.authorization_url, blocked })
          onRequestChange(request.id)
          setEdit(undefined)
        } catch (reason) {
          popup?.close()
          throw reason
        }
      })
      return
    }
    void run(edit.action === "disconnect" ? "正在撤销凭证" : "正在保存", async (signal) => {
      if (edit.action === "disconnect") {
        await client.disconnect(service, signal, edit.account)
        signal.throwIfAborted()
        return finish({ status: "success", title: "凭证已撤销" })
      }
      const accountId = await client.save(service, signal, name, account, headers)
      signal.throwIfAborted()
      if (headers && !account) onCredentialSaved()
      finish({ status: "success", title: headers ? "凭证已保存" : "凭证名称已更新" }, accountId)
    })
  }

  function readTools(account?: ConnectorAccount) {
    setRecheck(false)
    void run(
      "正在读取工具",
      async (signal) => {
        setTools("loading")
        const items = await client.inspect(service, signal, account)
        signal.throwIfAborted()
        setTools(items)
      },
      account,
      "tools"
    )
  }
  // 浏览只读当前账号的快照，不占用写操作锁，也不因切换凭证而抢走单选框焦点。
  const snapshotAccount = view.personal ? chosen : undefined
  const needsSnapshot =
    !disabled &&
    !edit &&
    !requestId &&
    !stale &&
    !view.draft &&
    !view.teamAuth &&
    (!view.personal || snapshotAccount?.authorization_status === "authorized") &&
    (recheck || tools === undefined || target?.id !== snapshotAccount?.id)
  useEffect(() => {
    if (!needsSnapshot) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(() => controller.abort(), 15000)
    let disposed = false
    async function load() {
      try {
        const items = await client.toolSnapshot(service, signal, snapshotAccount)
        signal.throwIfAborted()
        if (disposed || active.current) return
        setTarget(snapshotAccount)
        // 未同步和上游确实为空在快照里都是 []，不能据此报告零个工具。
        if (!items.length && recheck && Array.isArray(tools) && tools.length)
          setTestWarning("暂未获取到新工具列表，当前显示上次的列表。")
        else setTools(items.length ? items : "refresh")
      } catch (reason) {
        if (disposed || active.current) return
        if (reason instanceof WorkspaceAuthError) return onWorkspaceAuthError(reason)
        setTarget(snapshotAccount)
        if (reason instanceof ConnectorRefreshRequired) return setError(reason)
        const error = signal.aborted
          ? "读取工具超时。"
          : reason instanceof Error && !(reason instanceof SyntaxError)
            ? reason.message
            : "无法读取工具列表。"
        if (recheck && Array.isArray(tools) && tools.length) setTestWarning("工具更新失败，当前显示上次的列表。")
        else setTools({ error, snapshot: true })
      } finally {
        window.clearTimeout(timer)
        if (!disposed && !active.current) setRecheck(false)
      }
    }
    const start = window.setTimeout(load, 0)
    return () => {
      disposed = true
      window.clearTimeout(start)
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [needsSnapshot, client, service, snapshotAccount, onWorkspaceAuthError, recheck, tools])

  function controls(account?: ConnectorAccount) {
    const authorized = !account || account.authorization_status === "authorized"
    const label = account ? accountLabel(account) : view.title
    const testLabel = planSetup ? t("translation:pages.tools.testConnection") : "测试连接"
    const reauthorize = planSetup ? t("translation:pages.tools.reauthorize") : "重新授权"
    const revokeLabel = planSetup ? t("translation:resources.revokeCredential") : "撤销凭证"
    const current = target?.id === account?.id
    const isDefault = defaultEnabled && defaultAccount === account?.id
    const defaultAction = isDefault ? "默认" : defaultEnabled ? "设为默认" : "默认启用"
    const test = (
      <Button
        size="xs"
        variant="outline"
        aria-label={testLabel + (planSetup ? " · " : "：") + label}
        loading={current && busy === "正在测试连接"}
        disabled={disabled}
        onClick={() =>
          void run(
            "正在测试连接",
            async (signal) => {
              const response = await client.check(service, signal, account)
              signal.throwIfAborted()
              const message = connectorTestSummary(service, response.toolCount)
              onTested(service, account)
              // 测试已在服务端更新快照。保留现有工具和搜索词，仅读取本账号的新快照。
              if (response.toolCount === 0) {
                setRecheck(false)
                setTools([])
                setTestWarning(message)
              } else {
                showToast({ status: "success", title: message })
                setRecheck(true)
              }
            },
            account,
            "catalog"
          )
        }
      >
        {testLabel}
      </Button>
    )
    return (
      <div role="group" aria-label={planSetup ? label : label + "的操作"} className="flex min-w-0 flex-col gap-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
          {!enableFlow &&
            account &&
            onEnable &&
            !preferenceError &&
            defaultConnectorAccount(service, account.id) && (
              <Button
                size="xs"
                variant="outline"
                loading={changingDefault}
                disabled={disabled || isDefault}
                title="此设备的新会话默认使用这份凭证"
                aria-label={defaultAction + "：" + label + "（此设备的新会话）"}
                onClick={() => onEnable(account.id)}
              >
                {defaultAction}
              </Button>
            )}
          {account && oauth && view.canAddAccount && (
            <Button
              ref={repairButton}
              size="xs"
              variant={authorized ? "outline" : "default"}
              aria-label={reauthorize + (planSetup ? " · " : "：") + label}
              disabled={disabled}
              onClick={() => {
                reset()
                setEdit({ action: "connect", account })
              }}
            >
              {reauthorize}
            </Button>
          )}
          {account && (
            <>
              <Button
                ref={editButton}
                size="xs"
                variant={!authorized && !oauth && view.canAddAccount ? "default" : "outline"}
                disabled={disabled}
                aria-label={planSetup ? t("edit") + " · " + label : "编辑凭证：" + label}
                onClick={() => {
                  reset()
                  setEdit({ action: "edit", account })
                }}
              >
                {planSetup ? t("edit") : !authorized && !oauth ? "编辑凭证" : "编辑"}
              </Button>
              <Button
                ref={revokeButton}
                size="xs"
                variant="ghost"
                disabled={disabled}
                aria-label={revokeLabel + (planSetup ? " · " : "：") + label}
                onClick={() => {
                  reset()
                  setEdit({ action: "disconnect", account })
                }}
              >
                {revokeLabel}
              </Button>
            </>
          )}
        </div>
        {authorized && (
          <Tools
            label={label}
            list={current && tools ? tools : "loading"}
            actions={test}
            result={current ? testWarning : undefined}
            emptyLabel={
              service.authorization_mode === "centralized" ? "暂无可用工具，请联系管理员检查工具配置。" : "暂无工具"
            }
            reload={() => {
              if (tools && typeof tools === "object" && "snapshot" in tools && tools.snapshot) setTools(undefined)
              else readTools(account)
            }}
            disabled={disabled}
          />
        )}
      </div>
    )
  }

  // 全局默认设置由设备连接在后台确认，关闭详情不取消写入。
  const submitting = (!!edit && !!busy) || (sessionSetup && changingDefault)
  const formEdit = !requestId && !stale ? edit : undefined
  const authorize = formEdit?.action === "connect" && oauth
  const revoke = formEdit?.action === "disconnect"
  const submitLabel = planSetup ? t(revoke ? "translation:resources.revokeCredential" : authorize ? "translation:pages.tools.connectAndAuthorize" : "save")
    : revoke ? "撤销凭证" : authorize ? "前往授权" : "保存"
  function dialogTitle() {
    if (!edit) return view.title
    if (planSetup) {
      if (edit.action === "disconnect") return t("translation:resources.revokeCredential")
      if (edit.action === "edit") return t("edit") + " · " + t("connectorPicker.credential")
      return t(edit.account ? "translation:pages.tools.reauthorize" : "connectorPicker.addCredential")
    }
    if (edit.action === "disconnect") return "撤销凭证？"
    if (edit.action === "edit") return "编辑凭证"
    return edit.account ? "重新授权" : "添加凭证"
  }
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (submitting || (edit && details.reason === "outside-press")) return details.cancel()
        if (!open && edit && !stale && details.reason === "escape-key") {
          details.cancel()
          return cancelEdit()
        }
        if (!open) onClose()
      }}
    >
      <DialogContent
        data-workspace-settings=""
        closeLabel={planSetup ? t("close") : edit ? "关闭凭证弹窗" : "关闭连接器详情"}
        showCloseButton={!submitting}
        className={cn("connector-access-dialog min-w-0 [overflow-wrap:anywhere]", edit && "connector-credential-dialog")}
      >
        <DialogHeader
          className={
            edit
              ? "shrink-0 pb-4 pl-6 pr-12 pt-6"
              : "connector-access-header"
          }
        >
          {edit ? (
            <DialogTitle ref={first} tabIndex={-1} title={dialogTitle()} className="outline-none">
              {dialogTitle()}
            </DialogTitle>
          ) : (
            <div className="connector-access-heading">
              <span className="connector-access-icon" aria-hidden="true">
                {icon}
              </span>
              <DialogTitle
                ref={first}
                tabIndex={-1}
                title={dialogTitle()}
                className="min-w-0 font-semibold outline-none"
              >
                {dialogTitle()}
              </DialogTitle>
            </div>
          )}
        </DialogHeader>
        <div
          ref={body}
          className={cn(
            edit
              ? "min-h-0 min-w-0 overflow-y-auto overscroll-contain px-6"
              : "connector-access-body min-w-0",
            edit && "space-y-4 pb-5 pt-1"
          )}
        >
          <DialogDescription className={edit ? "select-text" : "sr-only"}>
            {edit ? (
              <>
                <bdi>{view.title}</bdi>
                {edit.account && (
                  <>
                    {" "}
                    · <bdi>{accountLabel(edit.account)}</bdi>
                  </>
                )}
              </>
            ) : (
              <>
                {view.source} ·{" "}
                {view.personal
                  ? "个人授权"
                  : service.authorization_mode === "centralized"
                    ? "团队统一授权"
                    : view.label}
              </>
            )}
          </DialogDescription>
          {error && (
            <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-2">
              <AlertDescription className="min-w-0 text-destructive">
                {target && accountLabel(target) + "："}
                {error.message}
              </AlertDescription>
              {stale && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-foreground"
                  onClick={() => {
                    reset()
                    refresh()
                  }}
                >
                  刷新目录
                </Button>
              )}
            </Alert>
          )}
          {busy && (
            <p role="status" className="sr-only">
              {busy}
              {target && "：" + accountLabel(target)}…
            </p>
          )}
          {!requestId && !edit && view.description && (
            <p className="connector-access-description">
              {view.description}
            </p>
          )}
          {!stale &&
            (requestId ? (
              <AuthorizationProgress
                key={requestId}
                request={launch?.id === requestId ? launch : { id: requestId }}
                client={client}
                onClose={onClose}
                onFinish={finish}
                onFailure={(reason) => {
                  if (reason instanceof WorkspaceAuthError) return onWorkspaceAuthError(reason)
                  reset()
                  setError(reason)
                }}
              />
            ) : formEdit ? (
              <AccountForm id={formId} service={service} edit={formEdit} busy={disabled} submit={submit} plan={planSetup} />
            ) : (
              <>
                {(view.updateLabel || view.draft) && (
                  <p role="status">
                    {view.updateLabel || view.label}
                    {!view.draft && "，当前仍使用已发布版本。"}
                    {view.authorReview?.reason && (
                      <span className="mt-1 block text-muted-foreground">审核说明：{view.authorReview.reason}</span>
                    )}
                  </p>
                )}
                {!view.draft &&
                  (view.personal ? (
                    <section className="grid min-w-0 grid-cols-1 gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-medium">{planSetup ? t("translation:resources.selectCredential") : "我的凭证"}</h3>
                        {view.canAddAccount && (
                          <Button
                            ref={addButton}
                            size="sm"
                            variant={
                              enableFlow && onEnable && !chosen && !view.availableCount ? "default" : "outline"
                            }
                            disabled={disabled}
                            onClick={() => {
                              reset()
                              setEdit({ action: "connect" })
                            }}
                          >
                            {planSetup ? t("connectorPicker.addCredential") : "添加凭证"}
                          </Button>
                        )}
                      </div>
                      {!view.canAddAccount && <p>当前认证方式暂不支持在线配置，请联系管理员。</p>}
                      {!!accounts.length && (
                        <RadioGroup
                          aria-label={planSetup ? t("translation:resources.selectCredential") : "使用的凭证"}
                          value={chosen?.id ?? ""}
                          disabled={disabled}
                          onValueChange={(id) => {
                            if (disabled || typeof id !== "string" || id === chosen?.id) return
                            reset()
                            setSelectedId(id)
                          }}
                          className="min-w-0 grid-cols-1 gap-1"
                        >
                          {accounts.map((account) => (
                            <Label
                              key={account.id}
                              className="relative min-w-0 cursor-pointer justify-between gap-3 rounded-md border border-transparent px-3 py-2 font-normal hover:bg-accent/50 has-[[data-checked]]:border-primary has-[[data-checked]]:bg-accent has-[[data-disabled]]:cursor-not-allowed has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2"
                            >
                              <RadioGroupItem value={account.id} className="sr-only absolute after:hidden" />
                              <AccountSummary account={account} label={accountLabel(account)} plan={planSetup} />
                            </Label>
                          ))}
                        </RadioGroup>
                      )}
                      {chosen && (
                        <div key={chosen.id} className="grid min-w-0 gap-2">
                          {!enableFlow && preferenceError && (
                            <Alert className="flex flex-wrap items-center justify-between gap-2">
                              <AlertDescription>{preferenceError}</AlertDescription>
                              <Button size="xs" variant="outline" onClick={reloadPreferences}>
                                刷新默认设置
                              </Button>
                            </Alert>
                          )}
                          {controls(chosen)}
                        </div>
                      )}
                    </section>
                  ) : view.teamAuth ? (
                    <p>团队授权不可用，请联系管理员检查服务配置。</p>
                  ) : (
                    <>
                      {service.connection_status === "connected" ? (
                        <Badge variant="successOutline">连接正常</Badge>
                      ) : service.connection_status === "error" ? (
                        <Badge variant="amber">检查失败</Badge>
                      ) : (
                        <Badge variant="secondary">未检查</Badge>
                      )}
                      {controls()}
                    </>
                  ))}
              </>
            ))}
        </div>
        {enableFlow && !edit && !requestId && !stale && (
          <DialogFooter className="connector-access-footer sm:items-center">
            {!onEnable && (
              <span role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">
                {preferenceError ?? (planSetup ? t("connectorPicker.unavailable") : "原设备已不可用。")}
              </span>
            )}
            <Button type="button" variant="outline" disabled={changingDefault} onClick={onClose}>
              {planSetup ? t(!onEnable || alreadyEnabled ? "close" : "cancel") : !onEnable || alreadyEnabled ? "关闭" : "取消"}
            </Button>
            {preferenceError ? (
              <Button type="button" variant="outline" disabled={disabled} onClick={reloadPreferences}>
                刷新默认设置
              </Button>
            ) : (
              onEnable && (
                <Button
                  type="button"
                  disabled={disabled || !enableAccount || alreadyEnabled}
                  loading={changingDefault}
                  className={planSetup ? "h-auto min-h-9 max-w-full shrink whitespace-normal" : undefined}
                  title={planSetup ? t("connectorPicker.enableRemember") : sessionSetup ? "验证工具并在" + targetLabel + "启用" : "在此设备的新会话中默认启用"}
                  aria-description={
                    chosen
                      ? (planSetup ? "" : sessionSetup ? targetLabel + "将使用：" : "此设备的新会话将使用：") + accountLabel(chosen)
                      : undefined
                  }
                  onClick={() => {
                    if (!disabled && enableAccount && !alreadyEnabled) onEnable(enableAccount)
                  }}
                >
                  {planSetup ? t("connectorPicker.enableRemember") : alreadyEnabled ? "已启用" : sessionSetup ? "验证并启用" : "启用连接器"}
                </Button>
              )
            )}
          </DialogFooter>
        )}
        {formEdit && (
          <DialogFooter className="connector-access-footer">
            <Button type="button" variant="outline" disabled={disabled} onClick={cancelEdit}>
              {planSetup ? t("cancel") : "取消"}
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={disabled}
              loading={!!busy}
              variant={revoke ? "destructive" : "default"}
            >
              {busy ? planSetup ? t("loading") : busy + "…" : submitLabel}
              {authorize && !disabled && (
                <>
                  <HugeiconsIcon icon={ArrowUpRight01Icon} aria-hidden="true" />
                  <span className="sr-only">（在新标签页打开）</span>
                </>
              )}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

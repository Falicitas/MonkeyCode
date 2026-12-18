import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RotateCcw, Trash2, Undo2 } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  RefreshIcon,
  Settings02Icon,
} from "@hugeicons/core-free-icons"
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { deviceToolAction } from "@/lib/device-workspace"
import { Spinner } from "@/components/ui/spinner"
import {
  changeKey,
  connectorMenuRows,
  connectorTools,
  matchesConnector as match,
  type Connection,
  type ConnectorChange,
  type ToolDefinition,
} from "@/lib/device-connectors"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import type { DeviceConfigPreview } from "@/lib/device-config-cache"
import { ComposerResourcePreview } from "./composer-resource-preview"
import type { scheduleConnectorActions } from "@/lib/schedule-resources"
import type { ConnectorClient } from "@/lib/workspace-connectors"
import { accountLabels } from "@/lib/workspace-connectors"
import { maskEmail, useIdentityPreference } from "./identity-preference"
import { ComposerResourceIcon } from "./composer-resource-icon"
import "./composer-connectors.css"
import { ScheduleComposerContext } from "./device-skill-context"
import { scheduleService } from "@/lib/schedule-connector"
export type Library = ReturnType<typeof deviceSkillLibrary>
export type View = ReturnType<Library["connectors"]>
export type ChangeConnector = (
  change: ConnectorChange,
  requiredTool?: string,
  current?: () => boolean
) => Promise<void>
type Result = { tools?: ToolDefinition[]; error?: boolean }
function useTools(items: Connection[], detail: string, search: boolean, api: ConnectorClient, paused: boolean) {
  const [catalog, setCatalog] = useState(new Map<string, Result>())
  const pending = useRef(new Map<string, AbortController>())
  useEffect(
    () => () => {
      for (const controller of pending.current.values()) controller.abort()
      pending.current.clear()
    },
    [api]
  )
  useEffect(() => {
    if (paused) return
    const first = items.find((c) => c.key === detail)
    for (const item of first ? [first, ...items] : items) {
      if (pending.current.size >= 4) break
      const key = item.lookup
      if (!key || (!search && item !== first && !item.selected) || pending.current.has(key) || catalog.has(key))
        continue
      const controller = new AbortController()
      pending.current.set(key, controller)
      const timer = setTimeout(() => controller.abort(), 15000)
      const finish = (result: Result) => {
        clearTimeout(timer)
        if (pending.current.get(key) !== controller) return
        pending.current.delete(key)
        setCatalog((old) => new Map(old).set(key, result))
      }
      void connectorTools(api, item, controller.signal).then(
        (tools) => finish({ tools }),
        () => finish({ error: true })
      )
    }
  }, [items, detail, search, api, catalog, paused])
  const retry = (key: string) =>
    setCatalog((old) => {
      const next = new Map(old)
      next.delete(key)
      return next
    })
  return {
    retry,
    rows: items.map((item) => {
      const data = item.lookup ? catalog.get(item.lookup) : undefined
      return {
        ...item,
        tools: data?.tools ? item.project(data.tools, true) : item.tools,
        failed: data?.error,
        waiting: !!item.lookup && !data && (search || item.selected || item.key === detail),
      }
    }),
  }
}
export function ComposerConnectors({
  view,
  cached,
  library,
  session,
  hint,
  updating,
  api,
  onChange,
  onManage,
  onClear,
  plan,
  onAuthorize,
  onConfigure,
}: {
  view?: View
  cached?: DeviceConfigPreview
  library?: Library
  session: string
  hint?: string
  updating: boolean
  api: ConnectorClient
  onChange: ChangeConnector
  onManage: () => void
  onClear?: () => void
  plan?: { frozen: boolean; actions: ReturnType<typeof scheduleConnectorActions>; apply: (resources: string) => void }
  onAuthorize: () => void
  onConfigure: (c: Connection) => void
}) {
  const planEditor = useContext(ScheduleComposerContext)
  const { t: text, i18n } = useTranslation("schedule")
  const rtl = i18n.dir() === "rtl"
  const compareNames = useMemo(() => new Intl.Collator(i18n.language, { numeric: true, sensitivity: "base" }).compare, [i18n.language])
  const builtinLabel = text("connectorPicker.builtin")
  const pickCredential = text(plan ? "connectorPicker.remember" : "translation:resources.selectCredential")
  const toolCount = (count: number) => text("translation:pages.tools.toolCount", { count })
  const [query, search] = useState(""),
    [toolQuery, filter] = useState(""),
    [detail, inspect] = useState("")
  const [problem, fail] = useState(""),
    [hidden] = useIdentityPreference()
  const list = useRef<HTMLDivElement>(null),
    searchInput = useRef<HTMLInputElement>(null),
    back = useRef<HTMLDivElement>(null),
    position = useRef({ key: "", top: 0 })
  useEffect(() => library?.openConnectors(session), [session, library])
  const pending = updating || !!view?.loading || !!view?.writing
  const target = view?.scheduleTarget
  useEffect(() => {
    if (target && !view?.loading) return library?.loadScheduleConnector(target)
  }, [library, target, view?.loading])
  const checkingSchedule = !!(view?.schedulePending || view?.scheduleFailed)
  const scheduleFeedback = checkingSchedule && (view?.scheduleFailed ? (
    <DropdownMenuItem closeOnClick={false} disabled={pending} onClick={() => {
      fail("")
      library?.openConnectors(session)
    }}>
      <span className="truncate" dir="auto">{text("title")}</span>
      <span className="ms-auto">{text("retry")}</span>
    </DropdownMenuItem>
  ) : (
    <div className="dc-list-progress" role="status" aria-busy="true" aria-label={text("title")}><Spinner /></div>
  ))
  const unconfirmed = !!plan && !view?.catalogReady && !view?.loading
  const { rows: services, retry } = useTools(view?.connections ?? [], detail, !!query.trim(), api, pending || unconfirmed)
  const rows = connectorMenuRows(services, text("title"))
  const item = rows.find((c) => c.key === detail),
    builtin = detail === "/builtin"
  const scheduleDetail = detail === scheduleService && checkingSchedule
  const active = !!item || builtin || scheduleDetail,
    blocked = !!hint || !!view?.error || pending || unconfirmed
  const repair = plan && !active && !query.trim() && rows.find(c => c.selected && c.personal && !c.restricted && !c.choices.length)
  const choosing = !!item?.server && view?.writing === "account/" + item.server
  const edits = plan?.actions
  const actions = edits?.actions(detail || undefined)
  const missing = edits?.missing.filter(key => match(query, key)) ?? []
  const removed = edits?.removed.filter(key => match(query, key)) ?? []
  function apply(resources?: string) {
    if (!plan || blocked || resources === undefined) return
    fail("")
    plan.apply(resources)
    if (active) back.current?.focus({ preventScroll: true })
    else searchInput.current?.focus({ preventScroll: true })
  }
  function authIssue(c: Connection) {
    if (!c.authIssue) return ""
    if (c.personal && c.choices.length) return pickCredential
    return text(c.mode ? "translation:resources.authorizationEmpty" : "connectorPicker.refresh")
  }
  function checkFeedback(c: Connection) {
    if (edits?.conflicts.has(c.key)) return <small>{text("connectorPicker.conflict")}</small>
    if (c.failure) return <small>{text("connectorPicker.failedCall")}</small>
    const result = view?.checks.get(c.key)
    if (result === false) return <small>{text("translation:resources.credentialConnectionFailed")}</small>
    if (result !== undefined) return <small>{text("translation:pages.tools.statuses.connected")} · {toolCount(result)}</small>
  }
  const [initial, remember] = useState(new Map<string, boolean>())
  const order = rows
    .flatMap((c) => [
      [c.key, c.selected] as const,
      ...c.tools.map((t) => [changeKey(t.change), t.selected] as const),
    ])
    .concat((view?.builtin ?? []).map((t) => [changeKey(t.change), t.selected] as const))
  const extra = order.filter(([key]) => !initial.has(key))
  if (extra.length) remember(new Map([...initial, ...extra]))
  const compare = (a: string, b: string) => Number(initial.get(b) ?? false) - Number(initial.get(a) ?? false)
  const visible = rows
    .filter(
      (c) =>
        match(query, c.name, c.description, c.search) ||
        c.tools.some((t) => match(query, t.name, t.description)) ||
        c.failed
    )
    .sort((a, b) => compare(a.key, b.key) || compareNames(a.name, b.name) || a.key.localeCompare(b.key))
  const builtins = (view?.builtin ?? []).map((t) => {
    const label = deviceToolAction(t.name, undefined, i18n.language)
    return label ? { ...t, name: label, description: t.name } : t
  })
  const showBuiltin =
    !!builtins.length && (match(query, builtinLabel) || builtins.some((t) => match(query, t.name, t.description)))
  const tools = (builtin ? builtins : (item?.tools ?? []))
    .filter((t) => match(toolQuery, t.name, t.description))
    .sort((a, b) => compare(changeKey(a.change), changeKey(b.change)) || compareNames(a.name, b.name))
  const open = (key: string, q: string) => {
    position.current = { key, top: list.current?.scrollTop ?? 0 }
    filter(q)
    inspect(key)
    fail("")
  }
  useLayoutEffect(() => {
    if (detail && !active && !view?.loading) {
      inspect("")
    }
  }, [detail, active, view?.loading])
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const frame = requestAnimationFrame(() => {
      if (detail) {
        el.scrollTop = 0
        back.current?.focus({ preventScroll: true })
      } else if (position.current.key) {
        el.scrollTop = position.current.top
        Array.from(el.querySelectorAll<HTMLElement>("[data-service]"))
          .find((n) => n.dataset.service === position.current.key)
          ?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [detail])
  function save(c: ConnectorChange) {
    if (blocked) return
    fail("")
    void onChange(c).then(
      () => {
        if (c.kind === "connector_credential") filter("")
      },
      (e) => {
        // 计划凭据检查由编辑器跨菜单反馈；失败时保留原凭据和工具筛选。
        if (plan && c.kind === "connector_credential") return
        fail(!plan && e instanceof Error ? e.message : text("connectorPicker.saveFailed"))
      }
    )
  }
  function toggle(c: Connection) {
    const disabled = blocked || c.restricted || (c.required && c.selected) || (c.deviceSchedule && checkingSchedule)
    return (
      <Switch
        size="sm"
        aria-busy={view?.writing === c.change.id || (c.deviceSchedule && view?.schedulePending)}
        data-pending={pending && !c.restricted && !(c.required && c.selected)}
        aria-label={text(planEditor ? "connectorPicker.togglePlan" : "connectorPicker.toggleChat", { name: c.name })}
        className="cursor-pointer data-disabled:cursor-not-allowed"
        disabled={disabled}
        checked={c.selected}
        onCheckedChange={(enabled) => {
          if (disabled) return
          if (enabled && c.authIssue) {
            if (c.personal && c.choices.length) open(c.key, "")
            else onConfigure(c)
            return
          }
          save({ ...c.change, enabled })
        }}
      />
    )
  }
  const input = (sub: boolean) => {
    const title = text(sub ? "connectorPicker.searchTools" : "connectorPicker.search")
    return (
      <div className="dc-connector-search">
        <Input
          ref={sub ? undefined : searchInput}
          type="search"
          className="h-full min-h-0 min-w-0 border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:border-transparent focus-visible:ring-0"
          aria-label={title}
          placeholder={title}
          value={sub ? toolQuery : query}
          onChange={(e) => {
            ;(sub ? filter : search)(e.currentTarget.value)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={(e) => {
            if (plan && e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault()
            if (!e.nativeEvent.isComposing && e.key === "ArrowDown") {
              e.preventDefault()
              const target = list.current?.querySelector<HTMLElement>(sub
                ? '[role="menuitemcheckbox"]:not([aria-disabled="true"])'
                : '[data-service]:not([aria-disabled="true"])')
                ?? list.current?.nextElementSibling?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
              target?.focus()
            }
            if (e.nativeEvent.isComposing || !["Tab", "Escape"].includes(e.key)) e.stopPropagation()
          }}
        />
      </div>
    )
  }
  const message = problem || (plan && (view?.error || unconfirmed) ? text("connectorPicker.failed") : view?.error)
  function chooseCredential(value: string | null) {
    if (!blocked && item?.server && !item.restricted && value && value !== item.account?.id)
      save({ kind: "connector_credential", connectorId: item.server, credentialId: value })
  }
  const labels = accountLabels(
    (item?.choices ?? []).map((a) => ({ ...a, authorization_status: "authorized", connection_status: "" })),
    name => (hidden ? maskEmail(name) : name) || text("connectorPicker.credential")
  )
  return (
    <>
      {active ? (
        <div className="flex min-h-8 shrink-0 items-center gap-2 pe-2">
          <DropdownMenuItem
            ref={back}
            className="dc-connector-back"
            aria-label={text("connectorPicker.back")}
            closeOnClick={false}
            onClick={() => {
              inspect("")
              fail("")
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                const next = list.current?.querySelector<HTMLElement>('[role="combobox"]:not(:disabled), input, [role="menuitemradio"]:not([aria-disabled="true"]), [role="menuitemcheckbox"]:not([aria-disabled="true"])')
                if (next) { e.preventDefault(); e.stopPropagation(); next.focus() }
              }
              if (e.key === (rtl ? "ArrowRight" : "ArrowLeft")) {
                e.stopPropagation()
                e.preventDefault()
                inspect("")
              }
            }}
          >
            <HugeiconsIcon icon={rtl ? ArrowRight01Icon : ArrowLeft01Icon} size={16} />
          </DropdownMenuItem>
          <span className="min-w-0 flex-1 truncate text-sm font-normal leading-5" dir="auto">{item?.name ?? (scheduleDetail ? text("title") : builtinLabel)}</span>
          {choosing && <span role="status" aria-label={text("connectorPicker.connecting")}><Spinner small /></span>}
          {item && toggle(item)}
        </div>
      ) : (
        input(false)
      )}
      {message && (
        <p className="dc-expert-label dc-connector-error" role="alert">
          {message}
        </p>
      )}
      <div
        className="dc-expert-list"
        ref={list}
        data-composer-connector-detail={active && !item?.authIssue ? true : undefined}
        data-composer-connector-auth={active && item?.authIssue && item.authIssue !== "请选择凭证" ? true : undefined}
        aria-busy={pending}
        aria-description={hint}
      >
        {active ? (
          <>
            {edits?.conflicts.has(detail) && <p className="dc-expert-label text-destructive" role="status">{text("connectorPicker.conflict")}</p>}
            {plan && item?.account && item.choices.length === 1 && <p className="dc-expert-label truncate" dir="auto">{labels.get(item.account.id)}</p>}
            {item?.personal && item.account && item.choices.length > 1 && (
              <div className="mb-2 space-y-2 border-b px-2 pb-3 pt-1">
                <p className="whitespace-normal text-xs font-normal leading-snug text-muted-foreground">{pickCredential}</p>
                <Select items={Object.fromEntries(labels)} value={item.account.id} disabled={blocked || item.restricted} onValueChange={chooseCredential}>
                  <SelectTrigger size="sm" className="w-full min-w-0 text-xs" aria-label={pickCredential} aria-busy={choosing} data-pending={pending}>
                    <SelectValue dir="auto" className="truncate" placeholder={pickCredential} />
                  </SelectTrigger>
                  <SelectContent align="start" alignItemWithTrigger={false}>
                    {item.choices.map(a => <SelectItem key={a.id} value={a.id} className="text-xs"><bdi>{labels.get(a.id)}</bdi></SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {item?.personal && !item.account && item.choices.length > 0 && (
              <>
                <p className="dc-credential-hint">
                  {plan ? pickCredential : <>这个连接器有 {item.choices.length} 份可用凭证。请选择本次对话要使用的凭证。</>}
                </p>
                <DropdownMenuRadioGroup
                  aria-label={pickCredential}
                  aria-busy={choosing}
                  value=""
                  onValueChange={chooseCredential}
                >
                  {item.choices.map((a) => (
                    <DropdownMenuRadioItem key={a.id} value={a.id} disabled={blocked || item.restricted} data-pending={pending} closeOnClick={false} className="cursor-pointer">
                      <span className="dc-expert-icon bg-muted text-xs text-muted-foreground" aria-hidden="true">
                        {Array.from(labels.get(a.id) ?? "")[0]?.toLocaleUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{labels.get(a.id) || "个人凭证"}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            )}
            {item && (item.authIssue || item.issue) && !(item.personal && !item.account && item.choices.length > 0) && <p className="dc-expert-issue">
              {authIssue(item) || text("connectorPicker." + item.issue)}
            </p>}
            {item?.personal && (
              <DropdownMenuItem closeOnClick={false} disabled={blocked} data-pending={pending} onClick={() => onConfigure(item)}>
                <HugeiconsIcon icon={Settings02Icon} size={14} />
                {text(item.choices.length ? "translation:resources.credentials" : "connectorPicker.setup")}
              </DropdownMenuItem>
            )}
            {!item?.authIssue && (
              <>
                <p className="px-2 pb-2 pt-1 text-xs text-muted-foreground">{text("connectorPicker.available")}</p>
                <div className="mb-2">{input(true)}</div>
                {tools.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={changeKey(t.change)}
                    className="cursor-pointer"
                    label={t.name}
                    closeOnClick={false}
                    checked={t.selected}
                    aria-busy={view?.writing === changeKey(t.change)}
                    data-pending={pending && !t.locked && (!item || item.selected)}
                    disabled={blocked || scheduleDetail || t.locked || (!!item && !item.selected)}
                    onCheckedChange={(enabled) => {
                      if (!scheduleDetail && !t.locked && (!item || item.selected) && "enabled" in t.change)
                        save({ ...t.change, enabled })
                    }}
                  >
                    <span className="dc-expert-icon bg-muted text-xs text-muted-foreground" aria-hidden="true">
                      {Array.from(t.name)[0]?.toLocaleUpperCase()}
                      {view?.writing === changeKey(t.change) && <span className="dc-item-progress"><Spinner small /></span>}
                    </span>
                    <span className="dc-expert-copy">
                      <span dir="auto">{t.name}</span>
                      {t.description && <small>{t.description}</small>}
                      {t.issue && <small>{text("connectorPicker." + t.issue)}</small>}
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
                {scheduleDetail ? scheduleFeedback : item?.failed ? (
                  <DropdownMenuItem closeOnClick={false} disabled={pending} data-pending={pending} onClick={() => retry(item.lookup!)}>
                    {text("connectorPicker.reloadTools")}
                  </DropdownMenuItem>
                ) : item?.waiting && !tools.length ? (
                  <div className="dc-list-progress" aria-busy="true"><Spinner /></div>
                ) : (
                  !tools.length && (
                    <p role="status" className="dc-expert-empty">
                      {text(toolQuery ? "connectorPicker.noMatch" : "connectorPicker.empty")}
                    </p>
                  )
                )}
              </>
            )}
          </>
        ) : (
          <>
            {repair && <DropdownMenuItem disabled={blocked} closeOnClick={false} className="mb-1 cursor-pointer gap-2 border"
              onClick={() => onConfigure(repair)}>
              <HugeiconsIcon icon={Settings02Icon} size={16} />
              <span className="min-w-0 flex-1 whitespace-normal">{text("connectorPicker.setup")}
                <bdi className="block truncate text-xs text-muted-foreground" title={repair.name}>{repair.name}</bdi>
              </span>
            </DropdownMenuItem>}
            {showBuiltin && (
              <DropdownMenuItem
                data-service="/builtin"
                className="dc-expert-group cursor-pointer"
                closeOnClick={false}
                onClick={() => open("/builtin", match(query, builtinLabel) ? "" : query)}
              >
                <span className="dc-expert-copy"><span>{builtinLabel}</span><small>{toolCount(builtins.length)}</small></span>
                <HugeiconsIcon icon={rtl ? ArrowLeft01Icon : ArrowRight01Icon} className="size-3 text-muted-foreground" aria-hidden="true" />
              </DropdownMenuItem>
            )}
            {visible.map((c) => (
              <div key={c.key} className="dc-connector-row">
                <DropdownMenuItem
                  data-service={c.key}
                  label={c.name}
                  className="dc-expert-group cursor-pointer"
                  closeOnClick={false}
                  onClick={() => open(c.key, match(query, c.name, c.description, c.search) ? "" : query)}
                >
                  <span className="dc-expert-icon bg-muted text-xs text-muted-foreground" aria-hidden="true">
                    {c.icon && c.server ? (
                      <ComposerResourceIcon client={api} id={c.server} path={c.icon} className="size-full object-cover">
                        {Array.from(c.name)[0]?.toLocaleUpperCase()}
                      </ComposerResourceIcon>
                    ) : Array.from(c.name)[0]?.toLocaleUpperCase()}
                    {(view?.writing === c.change.id || (c.server && view?.writing === "account/" + c.server)) &&
                      <span className="dc-item-progress"><Spinner small /></span>}
                  </span>
                  <span className="dc-expert-copy">
                    <span dir="auto">{c.name}</span>
                    <small>
                      {c.required && text("rulePicker.required") + " · "}
                      {c.deviceSchedule && checkingSchedule ? text(view?.scheduleFailed ? "connectorPicker.unavailable" : "connectorPicker.connecting") :
                        authIssue(c) || (c.issue && text("connectorPicker." + c.issue)) ||
                        (c.failed && text("connectorPicker.failedTools")) ||
                        (c.lookup && !c.tools.length && !c.count
                          ? text("connectorPicker.available")
                          : c.tools.length || c.count ? toolCount(c.tools.length || c.count || 0) : text("connectorPicker.empty"))}
                    </small>
                    {checkFeedback(c)}
                  </span>
                  <HugeiconsIcon icon={rtl ? ArrowLeft01Icon : ArrowRight01Icon} className="size-3 text-muted-foreground" aria-hidden="true" />
                </DropdownMenuItem>
                {toggle(c)}
              </div>
            ))}
            {edits && [...missing, ...removed].map(key => {
              const undo = removed.includes(key)
              return <DropdownMenuItem key={key} closeOnClick={false} disabled={blocked}
                className="cursor-pointer" onClick={() => apply(edits.actions(key)?.[undo ? "undo" : "reset"])}>
                {undo ? <Undo2 aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
                <span className="min-w-0 flex-1 whitespace-normal">{text(undo ? "connectorPicker.undoOne" : "connectorPicker.missing")}
                  <bdi className="block truncate text-xs text-muted-foreground" title={key}>{key}</bdi>
                </span>
              </DropdownMenuItem>
            })}
            {(!visible.some(c => c.deviceSchedule) || view?.scheduleFailed) && scheduleFeedback}
            {cached?.connectorRows?.length && !rows.length ? (
              <ComposerResourcePreview rows={cached.connectorRows} enabled={cached.connectors} query={query} loading={!!view?.loading} />
            ) : view && !view.error && !unconfirmed && !checkingSchedule && !visible.length && !showBuiltin && !missing.length && !removed.length && (
              view.loading || rows.some((c) => c.waiting)
                ? <div className="dc-list-progress" aria-busy="true"><Spinner /></div>
                : <p role="status" className="dc-expert-empty">{text(query ? "connectorPicker.noMatch" : "connectorPicker.noConnectors")}</p>
            )}
          </>
        )}
      </div>
      <div className="dc-expert-footer">
        {actions?.undo !== undefined && (active || !query.trim()) && <DropdownMenuItem closeOnClick={false} disabled={blocked}
          className="cursor-pointer whitespace-normal" onClick={() => apply(actions.undo)}>
          <Undo2 aria-hidden="true" />{text(active ? "connectorPicker.undoOne" : "connectorPicker.undoAll")}
        </DropdownMenuItem>}
        {actions?.reset !== undefined && (active || !query.trim()) && <DropdownMenuItem closeOnClick={false} disabled={blocked}
          className="cursor-pointer whitespace-normal" onClick={() => apply(actions.reset)}>
          <RotateCcw aria-hidden="true" />{text(plan?.frozen ? (active ? "connectorPicker.clearOne" : "connectorPicker.clearAll") :
            (active ? "connectorPicker.defaultOne" : "connectorPicker.defaultAll"))}
        </DropdownMenuItem>}
        {!view && <DropdownMenuItem onClick={onAuthorize}>{text("connectorPicker.grant")}</DropdownMenuItem>}
        <DropdownMenuItem onClick={onManage}>
          {plan ? text("connectorPicker.manage") : item?.authIssue === "需要授权" ? "打开连接器设置" : "管理连接器"}
        </DropdownMenuItem>
        {onClear && (
          <DropdownMenuItem closeOnClick={false} disabled={!!hint || pending} data-pending={pending}
            onClick={onClear} aria-label={text("connectorPicker.defaultAll")}>{text("rulePicker.reset")}</DropdownMenuItem>
        )}
        {view && (
          <DropdownMenuItem
            closeOnClick={false}
            className="dc-refresh"
            aria-label={text("connectorPicker.refresh")}
            disabled={pending}
            data-pending={pending}
            aria-busy={view.loading && !view.writing}
            onClick={() => {
              fail("")
              for (const c of rows) if (c.lookup) retry(c.lookup)
              void library?.refreshConnectors(session).catch(() => {})
            }}
          >
            <HugeiconsIcon icon={RefreshIcon} size={15} />
            {view.error || unconfirmed ? text("retry") : text("connectorPicker.refresh")}
          </DropdownMenuItem>
        )}
      </div>
    </>
  )
}

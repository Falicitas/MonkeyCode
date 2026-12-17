import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  McpServerIcon,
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
import { Switch } from "@/components/ui/switch"
import { deviceToolAction } from "@/lib/device-workspace"
import { Spinner } from "@/components/ui/spinner"
import {
  changeKey,
  connectorTools,
  type Connection,
  type ConnectorChange,
  type ToolDefinition,
} from "@/lib/device-connectors"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import type { ConnectorClient } from "@/lib/workspace-connectors"
import { accountLabels } from "@/lib/workspace-connectors"
import { maskEmail, useIdentityPreference } from "./identity-preference"
import { ServiceIcon } from "./workspace-connector-settings"
export type Library = ReturnType<typeof deviceSkillLibrary>
export type View = ReturnType<Library["connectors"]>
export type ChangeConnector = (
  change: ConnectorChange,
  requiredTool?: string,
  current?: () => boolean
) => Promise<void>
const normalize = (q: string) => q.normalize("NFKC").trim().toLowerCase()
const match = (q: string, ...texts: string[]) =>
  normalize(q)
    .split(/\s+/)
    .every((w) => normalize(texts.join(" ")).includes(w))
type Result = { tools?: ToolDefinition[]; error?: string }
function useTools(items: Connection[], detail: string, search: boolean, api: ConnectorClient) {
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
        () => finish({ error: "读取工具失败" })
      )
    }
  }, [items, detail, search, api, catalog])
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
  library,
  session,
  hint,
  api,
  onChange,
  onManage,
  onClear,
  onAuthorize,
  onConfigure,
}: {
  view?: View
  library?: Library
  session: string
  hint?: string
  api: ConnectorClient
  onChange: ChangeConnector
  onManage: () => void
  onClear?: () => void
  onAuthorize: () => void
  onConfigure: (c: Connection) => void
}) {
  const [query, search] = useState(""),
    [toolQuery, filter] = useState(""),
    [detail, inspect] = useState("")
  const [problem, fail] = useState(""),
    [hidden] = useIdentityPreference()
  const list = useRef<HTMLDivElement>(null),
    back = useRef<HTMLDivElement>(null),
    position = useRef({ key: "", top: 0 })
  useEffect(() => library?.openConnectors(session), [session, library])
  const { rows, retry } = useTools(view?.connections ?? [], detail, !!query.trim(), api)
  const item = rows.find((c) => c.key === detail),
    builtin = detail === "/builtin"
  const active = !!item || builtin,
    blocked = !!hint || !!view?.error || !!view?.loading || !!view?.writing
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
    .sort((a, b) => compare(a.key, b.key))
  const builtins = (view?.builtin ?? []).map((t) => {
    const label = deviceToolAction(t.name)
    return label ? { ...t, name: label, description: t.name } : t
  })
  const showBuiltin =
    !!builtins.length && (match(query, "内置工具") || builtins.some((t) => match(query, t.name, t.description)))
  const tools = (builtin ? builtins : (item?.tools ?? []))
    .filter((t) => match(toolQuery, t.name, t.description))
    .sort((a, b) => compare(changeKey(a.change), changeKey(b.change)))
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
      (e) => fail(e instanceof Error ? e.message : "未能更新连接器")
    )
  }
  function toggle(c: Connection) {
    return (
      <Switch
        size="sm"
        aria-busy={view?.writing === c.change.id}
        aria-label={c.name + " · 本次对话启用"}
        title={c.required ? "专家必需" : "本次对话启用"}
        className="mx-2 cursor-pointer after:-inset-x-1.5"
        disabled={blocked || c.restricted || (c.required && c.selected)}
        checked={c.selected}
        onCheckedChange={(enabled) => {
          if (blocked || c.restricted || (c.required && c.selected)) return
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
    const title = sub ? "搜索工具" : "搜索连接器或工具"
    return (
      <Input
        type="search"
        className="dc-expert-search"
        aria-label={title}
        placeholder={title}
        value={sub ? toolQuery : query}
        onChange={(e) => {
          ;(sub ? filter : search)(e.currentTarget.value)
          if (list.current) list.current.scrollTop = 0
        }}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.key === "ArrowDown") {
            e.preventDefault()
            list.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')?.focus()
          }
          if (e.nativeEvent.isComposing || !["Tab", "Escape"].includes(e.key)) e.stopPropagation()
        }}
      />
    )
  }
  const message = problem || view?.error || hint
  const labels = accountLabels(
    (item?.choices ?? []).map((a) => ({ ...a, authorization_status: "authorized", connection_status: "" })),
    hidden ? maskEmail : (n) => n
  )
  return (
    <>
      {active ? (
        <div className="flex items-center gap-1">
          <DropdownMenuItem
            ref={back}
            aria-label="返回连接器列表"
            closeOnClick={false}
            onClick={() => {
              inspect("")
              fail("")
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") {
                e.stopPropagation()
                e.preventDefault()
                inspect("")
              }
            }}
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} size={16} />
          </DropdownMenuItem>
          <span className="flex-1 truncate text-sm font-medium">{item?.name ?? "内置工具"}</span>
          {item && toggle(item)}
        </div>
      ) : (
        input(false)
      )}
      {message && (
        <p className="dc-expert-label" role={problem || view?.error ? "alert" : "status"}>
          {message}
        </p>
      )}
      <div className="dc-expert-list" ref={list}>
        {active ? (
          <>
            {item?.personal && item.choices.length > 0 && (!item.account || item.choices.length > 1) && (
              <>
                <p className="dc-expert-label">选择本次对话使用的凭证</p>
                <DropdownMenuRadioGroup
                  aria-label="选择凭证"
                  value={item.account?.id ?? ""}
                  onValueChange={(v) => {
                    if (item.server && v && v !== item.account?.id)
                      save({ kind: "connector_credential", connectorId: item.server, credentialId: String(v) })
                  }}
                >
                  {item.choices.map((a) => (
                    <DropdownMenuRadioItem key={a.id} value={a.id} disabled={blocked} closeOnClick={false}>
                      <span className="truncate">{labels.get(a.id) || "个人凭证"}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            )}
            {item?.issue && <p className="dc-expert-label">{item.issue}</p>}
            {item?.personal && (
              <DropdownMenuItem closeOnClick={false} disabled={blocked} onClick={() => onConfigure(item)}>
                <HugeiconsIcon icon={Settings02Icon} size={14} />
                {item.choices.length ? "管理凭证" : "配置凭证"}
              </DropdownMenuItem>
            )}
            {!item?.authIssue && (
              <>
                <div className="px-1 py-2">{input(true)}</div>
                {tools.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={changeKey(t.change)}
                    className="cursor-pointer py-2"
                    label={t.name}
                    title={t.description}
                    closeOnClick={false}
                    checked={t.selected}
                    disabled={blocked || t.locked || (!!item && !item.selected)}
                    onCheckedChange={(enabled) => {
                      if (!t.locked && (!item || item.selected) && "enabled" in t.change)
                        save({ ...t.change, enabled })
                    }}
                  >
                    <span className="dc-expert-copy">
                      <span>{t.name}</span>
                      {t.description && <small>{t.description}</small>}
                      {t.issue && <small>{t.issue}</small>}
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
                {item?.failed ? (
                  <DropdownMenuItem closeOnClick={false} onClick={() => retry(item.lookup!)}>
                    读取工具失败，点击重试
                  </DropdownMenuItem>
                ) : (
                  !tools.length && (
                    <p role="status" className="dc-expert-empty">
                      {item?.waiting ? "正在读取工具…" : toolQuery ? "没有匹配的工具" : "暂无可用工具"}
                    </p>
                  )
                )}
              </>
            )}
          </>
        ) : (
          <>
            {showBuiltin && (
              <DropdownMenuItem
                data-service="/builtin"
                closeOnClick={false}
                onClick={() => open("/builtin", match(query, "内置工具") ? "" : query)}
              >
                内置工具<span className="ms-auto text-xs text-muted-foreground">{view?.builtin.length} 个工具</span>
                <HugeiconsIcon icon={ArrowRight01Icon} size={14} />
              </DropdownMenuItem>
            )}
            {visible.map((c) => (
              <div key={c.key} className="flex min-w-0 items-center gap-1">
                <DropdownMenuItem
                  data-service={c.key}
                  label={c.name}
                  title={c.description}
                  className="min-w-0 flex-1 cursor-pointer py-2"
                  closeOnClick={false}
                  onClick={() => open(c.key, match(query, c.name, c.description, c.search) ? "" : query)}
                >
                  {c.icon && c.server ? (
                    <ServiceIcon
                      service={{ id: c.server, icon_path: c.icon, name: c.name, ownership_type: "" }}
                      client={api}
                      className="size-7"
                    />
                  ) : (
                    <span className="dc-expert-icon bg-muted text-muted-foreground">
                      <HugeiconsIcon icon={McpServerIcon} size={17} />
                    </span>
                  )}
                  <span className="dc-expert-copy">
                    <span>{c.name}</span>
                    <small>
                      {c.required && "专家必需 · "}
                      {c.issue ||
                        c.failed ||
                        (c.waiting
                          ? "加载中…"
                          : c.lookup && !c.tools.length && !c.count
                            ? "查看可用工具"
                            : (c.tools.length || c.count || 0) + " 个工具")}
                    </small>
                    {(c.failure || view?.checks.get(c.key)) && (
                      <small>{c.failure ? "最近调用失败" : view?.checks.get(c.key)}</small>
                    )}
                  </span>
                  <HugeiconsIcon icon={ArrowRight01Icon} size={14} />
                </DropdownMenuItem>
                {toggle(c)}
              </div>
            ))}
            {view && !view.error && !visible.length && !showBuiltin && (
              <p role="status" className="dc-expert-empty">
                {view.loading || rows.some((c) => c.waiting)
                  ? "正在读取…"
                  : query
                    ? "没有匹配的连接器或工具"
                    : "暂无连接器"}
              </p>
            )}
          </>
        )}
      </div>
      <div className="dc-expert-footer">
        {!view && <DropdownMenuItem onClick={onAuthorize}>授权读取设备资源</DropdownMenuItem>}
        {onClear && (
          <DropdownMenuItem closeOnClick={false} disabled={!!hint || !!view?.writing} onClick={onClear}>
            清除草稿连接器选择
          </DropdownMenuItem>
        )}
        <div className="flex items-center gap-1">
          <DropdownMenuItem className="flex-1" onClick={onManage}>
            <HugeiconsIcon icon={Settings02Icon} size={15} />
            管理连接器
          </DropdownMenuItem>
          {view && (
            <DropdownMenuItem
              closeOnClick={false}
              title="刷新连接器"
              aria-label="刷新连接器"
              disabled={view.loading || !!view.writing}
              onClick={() => {
                fail("")
                for (const c of rows) if (c.lookup) retry(c.lookup)
                void library?.refreshConnectors(session).catch(() => {})
              }}
            >
              {view.loading ? <Spinner /> : <HugeiconsIcon icon={RefreshIcon} size={15} />}
              {view.error && "重试"}
            </DropdownMenuItem>
          )}
        </div>
      </div>
    </>
  )
}

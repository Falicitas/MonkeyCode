import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Trash2, Undo2 } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import { RefreshIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { DropdownMenuCheckboxItem, DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { orderRules, type ComposerRule } from "@/lib/device-rules"
import type { scheduleRuleActions } from "@/lib/schedule-resources"
import { maskName, useIdentityPreference } from "./identity-preference"

type View = ReturnType<ReturnType<typeof deviceSkillLibrary>["rules"]>
export function ComposerRules({
  view,
  library,
  session,
  hint,
  updating,
  onManage,
  onRefresh,
  onAuthorize,
  onChange,
  onClear,
  plan,
}: {
  view?: View
  library?: ReturnType<typeof deviceSkillLibrary>
  session: string
  hint?: string
  updating: boolean
  onManage: () => void
  onRefresh: () => void
  onAuthorize: () => void
  onChange: (id: string, enabled: boolean) => void
  onClear?: () => void
  plan?: { inheritExpert: boolean; actions: ReturnType<typeof scheduleRuleActions>; apply: (resources: string) => void }
}) {
  const { t, i18n } = useTranslation("schedule")
  const searchLabel = plan ? t("rulePicker.search") : "搜索规则名称或内容"
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  useEffect(() => library?.openRules(session), [library, session])
  const [hidden] = useIdentityPreference()
  const list = useRef<HTMLDivElement>(null)
  const footer = useRef<HTMLDivElement>(null)
  // 面板打开时固定排序，不冻结开关。异步到达的目录也只记录一次初始位置。
  const items = view?.items ?? []
  const [initial, remember] = useState(() => new Map(items.map((item) => [item.id, item.selected])))
  const added = items.filter((item) => !initial.has(item.id))
  if (added.length) remember(new Map([...initial, ...added.map((item) => [item.id, item.selected] as const)]))
  const rows = orderRules(items, query, initial, plan ? i18n.language : undefined)
  const pending = updating || !!view?.loading || !!view?.writing
  const blocked = !!hint || !!view?.error || pending
  const actions = plan?.actions
  const names = new Map(rows.map(item => [item.id, item.name]))
  const unavailable = actions?.unavailable.filter(id => names.has(id) || id.toLowerCase().includes(query.trim().toLowerCase())) ?? []
  function apply(resources?: string) {
    if (!plan || blocked || resources === undefined) return
    plan.apply(resources)
    // 当前菜单项随后会消失，保留键盘用户在当前面板内的操作位置。
    search.current?.focus({ preventScroll: true })
  }
  function content(item: ComposerRule) {
    return (
      <>
        <span className="dc-expert-icon bg-muted text-xs text-muted-foreground" aria-hidden="true">
          {Array.from(item.name)[0]?.toLocaleUpperCase()}
          {view?.writing === item.id && <span className="dc-item-progress"><Spinner small /></span>}
        </span>
        <span className="dc-expert-copy">
          <span>{item.name}</span>
          {item.content && <small>{item.content}</small>}
          {!item.required && (item.local || item.owner) && (
            <small>{item.local ? (plan ? t("skillPicker.local") : "设备本地") : plan
              ? t("skillPicker.shared", { name: hidden ? maskName(item.owner) : item.owner })
              : "来自 " + (hidden ? maskName(item.owner) : item.owner)}</small>
          )}
          {item.issue && <small className="dc-rule-issue">{item.issue}</small>}
        </span>
      </>
    )
  }
  return (
    <>
      {view?.error && (
        <div className="flex shrink-0 items-center gap-2 text-xs text-destructive" role="alert">
          <span className="min-w-0 flex-1 whitespace-normal">{plan ? t("rulePicker.failed") : view.error}</span>
          <Button type="button" size="xs" variant="ghost" disabled={view.loading || !!view.writing} onClick={onRefresh}>
            {plan ? t("retry") : "重试"}
          </Button>
        </div>
      )}
      <div className="dc-expert-search flex items-center">
        <Input
          ref={search}
          type="search"
          className="h-full min-h-0 min-w-0 rounded-none border-0 bg-transparent p-0 text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
          placeholder={searchLabel}
          aria-label={searchLabel}
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) {
              e.stopPropagation()
              return
            }
            if (plan && e.key === "Enter") e.preventDefault()
            if (e.key === "ArrowDown") {
              e.preventDefault()
              ;(
                list.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ??
                footer.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
              )?.focus()
            }
            if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation()
          }}
        />
      </div>
      <div className="dc-expert-list" ref={list} aria-busy={pending} aria-description={hint}>
        {rows.map((item) =>
          item.required ? (
            <div key={item.id} className="flex items-center gap-2 px-[9px] py-2 text-sm" title={item.content}>
              {content(item)}
              <span className="shrink-0 text-xs text-muted-foreground">{plan ? t("rulePicker.required") : "必选"}</span>
            </div>
          ) : (
            <DropdownMenuCheckboxItem
              key={item.id}
              className="cursor-pointer items-start rounded-[5px] py-2 pe-[30px]"
              label={item.name}
              title={item.content || item.name}
              checked={item.selected}
              disabled={blocked}
              data-pending={pending}
              aria-busy={view?.writing === item.id}
              closeOnClick={false}
              onCheckedChange={(enabled) => {
                if (!blocked) onChange(item.id, enabled)
              }}
            >
              {content(item)}
            </DropdownMenuCheckboxItem>
          )
        )}
        {actions && unavailable.map(id => <DropdownMenuItem key={"invalid:" + id} closeOnClick={false}
          className="cursor-pointer" disabled={blocked} onClick={() => apply(actions.remove(id))}>
          <Trash2 aria-hidden="true" />
          <span className="min-w-0 flex-1 whitespace-normal">{t("rulePicker.remove")}
            <bdi className="block truncate text-xs text-muted-foreground" title={id}>{names.get(id) ?? id}</bdi>
          </span>
        </DropdownMenuItem>)}
        {view?.loading && !items.length && <div className="dc-list-progress"><Spinner /></div>}
        {view && (!view.loading || items.length > 0) && !view.error && !rows.length && !unavailable.length && (
          <p role="status" className="dc-expert-empty">
            {plan ? t(query.trim() ? "skillPicker.noMatch" : "rulePicker.empty") : query.trim() ? "没有找到匹配项" : "暂无规则"}
          </p>
        )}
      </div>
      <div className="dc-expert-footer" ref={footer}>
        {!view && <DropdownMenuItem onClick={onAuthorize}>授权读取设备资源</DropdownMenuItem>}
        {actions?.undo !== undefined && <DropdownMenuItem closeOnClick={false} disabled={blocked}
          className="cursor-pointer whitespace-normal" onClick={() => apply(actions.undo)}>
          <Undo2 aria-hidden="true" />{t("rulePicker.undo")}
        </DropdownMenuItem>}
        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenuItem className="flex-1 whitespace-normal" onClick={onManage}>
            {plan ? t("rulePicker.manage") : "管理规则"}
          </DropdownMenuItem>
          {actions?.reset !== undefined && <DropdownMenuItem closeOnClick={false} disabled={blocked}
            className="cursor-pointer whitespace-normal" onClick={() => apply(actions.reset)}>
            {t(plan?.inheritExpert ? "rulePicker.inherit" : "rulePicker.reset")}
          </DropdownMenuItem>}
          {onClear && (
            <DropdownMenuItem disabled={!!hint || pending} data-pending={pending} closeOnClick={false} onClick={onClear} aria-label="清除草稿规则选择">
              恢复默认
            </DropdownMenuItem>
          )}
          {view && !view.error && (
            <DropdownMenuItem
              className="dc-refresh"
              aria-label={plan ? t("rulePicker.refresh") : "刷新规则"}
              closeOnClick={false}
              disabled={pending}
              data-pending={pending}
              aria-busy={view.loading && !view.writing}
              onClick={onRefresh}
            >
              <HugeiconsIcon icon={RefreshIcon} size={15} />
            </DropdownMenuItem>
          )}
        </div>
      </div>
    </>
  )
}

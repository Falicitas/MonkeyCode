import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { useTranslation } from "react-i18next"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { HugeiconsIcon } from "@hugeicons/react"
import { GraduationCapIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import assistant from "@/assets/composer-assistant.png"
import design from "@/assets/sidebar-design-expert.png"
import { designId, orderedExperts, expertView, type ExpertOrder, type ExpertView } from "@/lib/device-experts"
import { expertAvatarColors } from "@/lib/device-expert-color"
import { ComposerResourceIcon } from "./composer-resource-icon"
import { expertClient, type ExpertClient } from "@/lib/workspace-experts"

type Library = ReturnType<typeof deviceSkillLibrary>
// 任务草稿也用设备目录和头像，但不触发聊天的资源预检与专家切换。
export function useExpertDirectory(library: Library | undefined, id: string, session = "", revision?: number) {
  const { user } = useAuth()
  const account = user?.id
  const client = useMemo(
    () => (account ? expertClient(() => restoreDeviceGrant(account)?.token, account) : undefined),
    [account]
  )
  const version = library?.snapshot()
  const view = useMemo(() => library?.experts(session, id, revision) ?? { ...expertView(undefined, id), loading: false, refreshing: false },
    [library, session, id, revision, version])
  const refresh = useCallback(async () => {
    if (!library || view.loading) return
    await library.refreshExperts().catch(() => {}) // 错误随目录通知所有入口。
  }, [library, view.loading])
  return { account, client, refresh, refreshing: view.refreshing, loading: view.loading, view, error: view.error }
}

export function useComposerExperts(
  library: Library | undefined,
  session: string,
  id: string,
  revision?: number,
  connectors?: ReturnType<Library["connectors"]>
) {
  const { account, client, view, error, loading, refreshing, refresh: refreshDirectory } = useExpertDirectory(library, id, session, revision)
  const role = view.listed
  const [check, setCheck] = useState<{ key: object; error?: string; repair?: boolean; missing?: string[]; mismatch?: boolean; model?: string }>()
  // 同一个账号切换到另一台设备，即使专家 ID 和版本相同，也不能沿用之前的校验。
  const scope = useMemo(() => ({}), [account, library, session, id])
  const key = useMemo(() => ({}), [scope, role])
  const inspect = !session && role?.inspect && !role.issue && !role.disabled
  useEffect(() => {
    setCheck(undefined)
    if (!inspect || !client) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      setCheck({ key, error: "专家资源核对超时" })
    }, 20000)
    void client
      .manifest(id, controller.signal)
      .then(
        (data) => {
          if (controller.signal.aborted) return
          if (!role?.version || role.version !== data.version) setCheck({ key, mismatch: true, error: "专家已更新，请刷新设备目录" })
          else {
            const missing =
              data.blockers.length &&
              data.blockers.every((i) => i.code === "credential_selection_required" && i.connectorId)
                ? data.blockers.map((i) => i.connectorId)
                : undefined
            if ((!data.blocked || missing) && role?.version)
              library?.previewExpert(id, role.version, data.skills, data.rules, data.connectors, data.kb)
            setCheck({
              key,
              missing,
              model: data.model,
              error: data.blocked ? data.issues.join("，") || "专家关联资源不可用" : undefined,
              repair: data.repair,
            })
          }
        },
        () => {
          if (!controller.signal.aborted) setCheck({ key, error: "未能核对专家资源" })
        }
      )
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [key, inspect, client, id, role?.version, library])
  const checked = inspect && check?.key === key ? check : undefined
  const retried = useRef<object | null>(null)
  // 只自动重读一次目录；仍不一致时由用户决定，不循环请求或重放任何写入。
  const reconcile = !session && !!id && !view.loading && !view.error &&
    (view.deleted || !!checked?.mismatch) && retried.current !== scope
  useEffect(() => {
    if (!reconcile || !library || refreshing) return
    retried.current = scope
    void refreshDirectory()
  }, [reconcile, library, refreshing, scope, refreshDirectory])
  async function refresh() {
    if (!library || refreshing) return
    retried.current = scope
    await refreshDirectory()
  }
  const pending = !!(inspect && client && !checked) || !!(library && reconcile)
  const problem = view.deleted
    ? "当前选择的专家已被删除"
    : !session && id
      ? role?.issue ||
        error ||
        (!role && !loading ? "当前设备无法使用这位专家" : undefined) ||
        (inspect && !client ? "请先登录，再核对专家资源" : undefined) ||
        (checked &&
        !(
          checked.missing &&
          !connectors?.error &&
          checked.missing.every((id) =>
            connectors?.connections.some(
              (c) => c.server === id && c.required && c.selected && !!c.bound && c.account?.id === c.bound
            )
          )
        )
          ? checked.error
          : undefined)
      : undefined
  return {
    client,
    view: { ...view, error },
    model: checked?.model ?? role?.model,
    refresh,
    loading,
    problem,
    checking: !!pending,
    repair: role?.repair || checked?.repair,
    blocked: !!role?.disabled || (!session && !!id && (!!problem || !role || pending || loading)),
  }
}

export type PickerProps = {
  id?: string
  view: ExpertView
  order?: ExpertOrder & { inherit?: string; originExpert?: string }
  client?: ExpertClient
  loading: boolean
  disabled: boolean
  updating: boolean
  onRecover?: () => void
  watchOpen?: () => (() => void) | undefined
  onRefresh?: () => void
  onManage: () => void
  onSelect: (id: string) => void
  onAuthorize?: () => void
}
function Face({ id, image, client }: { id?: string; image?: string; client?: ExpertClient }) {
  if (id === undefined) return <HugeiconsIcon icon={GraduationCapIcon} size={17} aria-hidden="true" />
  if (!id || id === designId)
    return <img src={id ? design : assistant} alt="" draggable={false} width={20} height={20} />
  const fallback = (
    <span
      aria-hidden="true"
      style={expertAvatarColors(id) as CSSProperties}
      className="grid size-full place-items-center text-[var(--dw-avatar-light)] dark:text-[var(--dw-avatar-dark)]"
    >
      <HugeiconsIcon icon={GraduationCapIcon} size={17} strokeWidth={1.6} />
    </span>
  )
  return image && client ? (
    <ComposerResourceIcon client={client} id={id} path={image} className="size-full rounded-[4px] object-cover">
      {fallback}
    </ComposerResourceIcon>
  ) : fallback
}
export function ComposerExpertPanel({
  view,
  id,
  order,
  disabled,
  loading,
  updating,
  onSelect,
  onManage,
  onAuthorize,
  onRefresh,
  client,
  close,
}: PickerProps & { close: () => void }) {
  const [query, set] = useState("")
  const list = useRef<HTMLDivElement>(null)
  const { t } = useTranslation("schedule")
  const search = order ? t("expertPicker.search") : "搜索专家名称或擅长领域"
  const { items, label } = orderedExperts(view.roles, id ?? "", query, order)
  const failure = view.error
  const blocked = (value: string) => !!(order && failure && value && value !== order.inherit)
  return (
    <>
      <Input
        type="search"
        className="dc-expert-search"
        aria-label={search}
        placeholder={search}
        value={query}
        onChange={(e) => {
          if (list.current) list.current.scrollTop = 0
          set(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) {
            e.stopPropagation()
            return
          }
          if (e.key === "ArrowDown") {
            e.preventDefault()
            const target = list.current?.querySelector<HTMLElement>('[role="menuitemradio"]:not([aria-disabled="true"])')
              ?? list.current?.nextElementSibling?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
            target?.focus()
          }
          if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation()
        }}
      />
      <div className="dc-expert-list" ref={list} aria-busy={loading || updating}>
        {label && <p className="dc-expert-label">{order ? t("expertPicker.pinned") : "置顶"}</p>}
        <DropdownMenuRadioGroup
          value={id}
          aria-label={order ? t("expertPicker.title") : "选择处理这次任务的角色"}
          onValueChange={(next) => {
            if (disabled || loading || updating || blocked(next) || !items.some((r) => r.id === next && !r.issue && !r.disabled)) return
            close()
            if (next !== id) onSelect(next)
          }}
        >
          {items.map((role) => (
            <DropdownMenuRadioItem
              key={role.id}
              label={role.name}
              title={role.issue || role.description || role.name}
              value={role.id}
              closeOnClick={false}
              disabled={disabled || loading || updating || blocked(role.id) || !!role.issue || role.disabled}
              data-pending={!blocked(role.id) && !role.issue && !role.disabled && (updating || (loading && !disabled))}
            >
              <span className="dc-expert-icon">
                <Face client={client} image={role.image} id={role.id === order?.inherit ? order.originExpert : role.id} />
              </span>
              <span className="dc-expert-copy">
                <span dir="auto">{role.name}</span>
                {role.missingKnowledge && <small>{order ? t("expertPicker.missingKnowledge") : "部分知识库无访问权限"}</small>}
                {(role.issue || role.description) && <small>{role.issue || role.description}</small>}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {failure ? (
          <p role="alert" className="dc-expert-label">
            {failure}
          </p>
        ) : loading ? (
          !items.length && <div className="dc-list-progress" role="status" aria-label={t("loading")}><Spinner /></div>
        ) : (
          !items.length && (
            <p role="status" className="dc-expert-empty">
              {order ? t("connectorPicker.noMatch") : "没有找到匹配项"}
            </p>
          )
        )}
      </div>
      <div className="dc-expert-footer">
        {onAuthorize && (
          <DropdownMenuItem
            onClick={() => {
              close()
              onAuthorize()
            }}
          >
            授权读取设备资源
          </DropdownMenuItem>
        )}
        <div className="flex items-center gap-1">
          <DropdownMenuItem
            className="flex-1"
            onClick={() => {
              close()
              onManage()
            }}
          >
            {order ? t("expertPicker.manage") : "管理专家"}
          </DropdownMenuItem>
          {onRefresh && (order || failure) && (
            <DropdownMenuItem
              className={order ? "dc-refresh shrink-0" : "shrink-0"}
              aria-label={order ? t("expertPicker.refresh") : undefined}
              closeOnClick={false}
              disabled={loading}
              data-pending={loading}
              aria-busy={loading}
              onClick={onRefresh}
            >
              {order && (loading ? <Spinner small /> : <HugeiconsIcon icon={RefreshIcon} size={15} />)}
              {failure && t("retry")}
            </DropdownMenuItem>
          )}
        </div>
      </div>
    </>
  )
}
export function ExpertChip(props: PickerProps) {
  const { id, view, disabled, client, order } = props
  const { t } = useTranslation("schedule")
  const [open, set] = useState(false)
  const warning = order ? t("expertPicker.missingKnowledge") : "部分知识库无访问权限"
  const name = (id === undefined ? "角色未确认" : view.name) + (view.missingKnowledge ? " · " + warning : "")
  const label = order ? t("expertPicker.current", { name }) : "当前角色：" + name
  const handoff = useRef(false)
  useEffect(() => {
    if (disabled) set(false)
  }, [disabled])
  // 独立专家菜单不经过“更多操作”，打开期间也要订阅目录变化；关闭或切换会话时释放。
  useEffect(() => {
    if (open && !disabled && !props.onRecover) return props.watchOpen?.()
  }, [open, disabled, props.onRecover, props.watchOpen])
  if (props.onRecover) return (
    <Button type="button" size="xs" variant="outline" className="dc-chip dc-role" onClick={props.onRecover}>
      <HugeiconsIcon icon={RefreshIcon} size={14} aria-hidden="true" />重新确认专家
    </Button>
  )
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(v) => {
        if (v) handoff.current = false
        set(v)
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={label}
              disabled={disabled}
              render={<Button type="button" size="xs" variant="ghost" className="dc-chip dc-role" data-pending={props.updating} />}
            />
          }
        >
          <span className="dc-avatar">
            <Face id={order && id === order.inherit ? order.originExpert : id ?? ""} image={view.image} client={client} />
          </span>
          <span className="dc-role-name">
            {name}
          </span>
        </TooltipTrigger>
        <TooltipContent align="start" side="top" sideOffset={8} className="max-w-72 break-words">
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        aria-label={order ? t("expertPicker.switch") : "切换专家"}
        align="start"
        side="top"
        sideOffset={8}
        finalFocus={() => !handoff.current}
        className="dc-menu dc-expert-menu"
      >
        <ComposerExpertPanel
          {...props}
          onSelect={(next) => {
            handoff.current = true
            props.onSelect(next)
          }}
          onManage={() => {
            handoff.current = true
            props.onManage()
          }}
          close={() => set(false)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

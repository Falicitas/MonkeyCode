import { useContext, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  AiBrain01Icon,
  BookOpen01Icon,
  LibraryIcon,
  Coins01Icon,
  Globe02Icon,
  GraduationCapIcon,
  PaintBoardIcon,
  McpServerIcon,
  RefreshIcon,
  Settings02Icon,
  Shield01Icon,
  Target01Icon,
  UserIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useBranding } from "@/hooks/use-branding"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import {
  maskEmail,
  maskName,
  useIdentityPreference,
} from "./identity-preference"
import "./workspace-settings.css"
import { BalanceCard } from "./balance-card"
import { CreditHistory } from "./credit-history"
import { useCreditHistory } from "./use-credit-history"
import { AppearancePanel } from "./workspace-appearance"
import { DeviceSettingsPanel } from "./workspace-device-settings"
import { ChangePasswordDialog } from "./change-password-dialog"
import { SkillSettingsPanel } from "./workspace-skill-settings"
import { RuleSettingsPanel } from "./workspace-rule-settings"
import { ExpertSettingsPanel } from "./workspace-expert-settings"
import { ConnectorSettingsPanel } from "./workspace-connector-settings"
import { KnowledgeSettingsPanel } from "../knowledge/catalog"
import { GoalSettingsPanel } from "./workspace-goal-settings"
import { DeviceSkillContext } from "./device-skill-context"
import { ModelSettingsPanel } from "./workspace-model-settings"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import { skillFirstPages } from "@/lib/skill-first-pages"
import { knowledgeFirstPages } from "@/lib/knowledge-first-pages"
import { useSettingPages } from "./use-setting-pages"
import {
  lastBalance,
  readBalance,
  rememberBalance,
} from "@/lib/workspace-balance"

function Credits({ user }: { user: string }) {
  const [account, setAccount] = useState(() => lastBalance(user))
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  const [loading, setLoading] = useState(false)
  const [accessIssue, setAccessIssue] = useState<"unauthorized" | "forbidden" | null>(null)
  const history = useCreditHistory(user, accessIssue)
  const { invalidate } = history
  const previousAccount = useRef(account)
  useEffect(() => {
    const controller = new AbortController()
    let pending = false
    let paused = false
    async function load() {
      if (document.hidden || pending || paused) return
      pending = true
      setLoading(true)
      try {
        const grant = restoreDeviceGrant(user)
        if (!grant) {
          paused = true
          setAccessIssue("unauthorized")
          rememberBalance(null)
          setAccount(null)
          throw new Error("请先完成工作台授权，再查看积分。")
        }
        const response = await fetch("/api/v1/billing/account", {
          headers: { Authorization: "Bearer " + grant.token },
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: controller.signal,
        })
        paused = [401, 403, 404].includes(response.status)
        if (
          !controller.signal.aborted &&
          [401, 403].includes(response.status)
        ) {
          setAccessIssue(response.status === 401 ? "unauthorized" : "forbidden")
          rememberBalance(null)
          setAccount(null)
        }
        if (!response.ok)
          throw new Error(
            response.status === 401
              ? "工作台授权已失效，请重新授权。"
              : "无法获取积分，请重试。"
          )
        const data = readBalance(await response.json(), user)
        if (!data) throw new Error("积分数据格式无效，请重试。")
        if (!controller.signal.aborted) {
          setAccessIssue(null)
          const prev = previousAccount.current
          if (prev && (prev.id !== data.id || prev.version !== data.version || prev.balance !== data.balance)) invalidate()
          previousAccount.current = data
          rememberBalance(data)
          setAccount(data)
          setError("")
        }
      } catch (err) {
        if (!controller.signal.aborted)
          setError(
            err instanceof Error && !(err instanceof TypeError)
              ? err.message
              : "无法获取积分，请重试。"
          )
      } finally {
        pending = false
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    const timer = window.setInterval(load, 15000)
    document.addEventListener("visibilitychange", load)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", load)
    }
  }, [user, retry, invalidate])
  return (
    <section className="grid min-w-0 grid-cols-1 content-start gap-3">
      <header className="flex items-center justify-between">
        <h2 className="text-2xl font-semibold leading-8">我的积分</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="刷新积分"
          title="刷新积分"
          loading={loading || history.loading}
          onClick={() => { setRetry((n) => n + 1); history.refresh() }}
        >
          {!loading && !history.loading && (
            <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" />
          )}
        </Button>
      </header>
      <BalanceCard
        balance={account?.balance}
        quota={account?.quota}
        periodEnd={account?.period_end_at}
        stale={!!account && !!error}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
          {account && " 以下为上次获取的数据。"}
        </p>
      )}
      {!account && !error && (
        <p className="sr-only" role="status">
          正在获取积分…
        </p>
      )}
      <CreditHistory history={history} user={user} onRetry={() => {
        if (accessIssue) setRetry(n => n + 1)
        else history.reload()
      }} />
    </section>
  )
}

function AccountPanel({ onLogout }: { onLogout: () => void }) {
  const { user } = useAuth()
  const { branding } = useBranding()
  const [hidden, setHidden] = useIdentityPreference()
  return (
    <section className="flex min-w-0 flex-col gap-6">
      <h2 className="text-2xl font-semibold">账号</h2>
      <div className="flex min-w-0 flex-col gap-8">
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-8 gap-y-3 text-sm">
            <dt className="text-muted-foreground">当前账号</dt>
            <dd className="select-text break-words">
              {user?.name || user?.email}
            </dd>
            <dt className="text-muted-foreground">团队名称</dt>
            <dd className="select-text break-words">
              {branding.workspace_name || "—"}
            </dd>
            <dt className="text-muted-foreground">服务器</dt>
            <dd>
              私有化部署
              <span className="ml-2 select-text break-all text-muted-foreground">
                {window.location.origin}
              </span>
            </dd>
          </dl>
          <label className="flex cursor-pointer select-none items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={hidden}
              onCheckedChange={setHidden}
            />
            <span>
              隐藏名字和邮箱
              <span className="mt-1 block text-xs text-muted-foreground">
                工作台中的名字、邮箱会打码。这一页仍显示完整身份，方便核对。
              </span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            {user && <ChangePasswordDialog key={user.id} userId={user.id} />}
            <Button variant="outline" size="sm" onClick={onLogout}>
              退出登录
            </Button>
          </div>
        </div>
        <section
          aria-label="此浏览器的账号"
          className="flex min-w-0 flex-col gap-3"
        >
          <h3 className="text-sm font-medium">此浏览器的账号</h3>
          <p className="text-xs text-muted-foreground">
            要换账号，请先退出登录，再用另一个账号登录。
          </p>
          {user && (
            <ul className="divide-y rounded-md border">
              <li className="flex items-center gap-1 px-1.5 py-1">
                <div className="flex min-w-0 flex-1 flex-col px-1.5 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm">
                      {user.name
                        ? hidden
                          ? maskName(user.name)
                          : user.name
                        : hidden
                          ? maskEmail(user.email)
                          : user.email}
                    </span>
                    <Badge variant="secondary">当前</Badge>
                  </div>
                  <span className="truncate text-xs text-muted-foreground">
                    私有化部署 ·{" "}
                    {window.location.host}
                  </span>
                </div>
              </li>
            </ul>
          )}
          <details className="text-xs leading-relaxed text-muted-foreground">
            <summary className="w-fit cursor-pointer rounded-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              如何保留多个账号？
            </summary>
            <p className="mt-1.5">在桌面客户端打开「设置 → 账号 → 添加账号」。添加后，可在同一页切换账号。</p>
          </details>
        </section>
      </div>
    </section>
  )
}

function BillingPanel() {
  const { user } = useAuth()
  return user && <Credits key={user.id} user={user.id} />
}

const sectionGroups = [
  {
    label: "常规",
    items: [
      { id: "account", label: "账号", icon: UserIcon, Panel: AccountPanel },
      { id: "devices", label: "设备", icon: Globe02Icon, Panel: DeviceSettingsPanel },
      { id: "billing", label: "积分", icon: Coins01Icon, Panel: BillingPanel },
      { id: "appearance", label: "外观", icon: PaintBoardIcon, Panel: AppearancePanel },
    ],
  },
  {
    label: "助手配置",
    items: [
      { id: "goals", icon: Target01Icon, Panel: GoalSettingsPanel },
      { id: "models", icon: AiBrain01Icon, Panel: ModelSettingsPanel },
      { id: "experts", label: "专家", icon: GraduationCapIcon, Panel: ExpertSettingsPanel },
      { id: "rules", label: "规则", icon: Shield01Icon, Panel: RuleSettingsPanel },
      { id: "skills", label: "技能", icon: BookOpen01Icon, Panel: SkillSettingsPanel },
      { id: "knowledge", label: "知识库", icon: LibraryIcon, Panel: KnowledgeSettingsPanel },
      { id: "connectors", label: "连接器", icon: McpServerIcon, Panel: ConnectorSettingsPanel },
    ],
  },
] as const
type Section = (typeof sectionGroups)[number]["items"][number]
const sections = sectionGroups.flatMap<Section>((group) => group.items)

function revealCurrent(nav: HTMLElement | null) {
  if (!nav) return
  const observer = new ResizeObserver(() => {
    nav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" })
  })
  observer.observe(nav)
  return () => observer.disconnect()
}

export function WorkspaceSettings({ iconOnly = false, startAt, onClose, triggerClassName }: {
  iconOnly?: boolean; startAt?: "skills" | "devices" | "connectors" | "experts" | "rules" | "knowledge" | "models"; onClose?: () => void; triggerClassName?: string
}) {
  const { user, logout } = useAuth()
  const { t } = useTranslation("goal")
  const channel = useContext(DeviceSkillContext)
  const canManageModels = channel?.schedules?.modelSettings && channel.schedules.scope[1] === user?.id && !channel.connectionSignal?.aborted
  const grant = user && restoreDeviceGrant(user.id)
  const overview = user && grant ? skillFirstPages(user.id, grant) : null
  const pages = useSettingPages(user?.id)
  useEffect(() => {
    if (pages) for (const kind of ["connector", "expert", "rule"] as const) void pages[kind].preload().catch(() => {})
  }, [pages])
  const knowledge = knowledgeFirstPages(user?.id ?? "", grant ?? null)
  useEffect(() => {
    knowledge?.preloadSettings()
  }, [knowledge])
  useEffect(() => {
    // 设置入口挂载后先准备三类目录首页，直接从输入框打开技能设置也复用同一请求。
    if (overview) for (const source of ["team", "mine", "shared"] as const) void overview.read(source).catch(() => {})
  }, [overview])
  const initial = sections.find(s => s.id === startAt) ?? sections[0]
  const [open, setOpen] = useState(Boolean(startAt))
  const [section, setSection] = useState<Section>(initial)
  const currentButton = useRef<HTMLButtonElement>(null)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  const lock = useRef(false)
  const [error, setError] = useState("")
  async function signOut() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      await logout()
    } catch {
      setError("退出失败，请重试。")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value, details) => {
        if (lock.current) return
        // 揭开时全页快照可能把弹窗内部的连续点击报告成外部点击。
        if (!value && details.reason === "outside-press" && document.documentElement.hasAttribute("data-theme-reveal") && details.event instanceof MouseEvent) {
          const bounds = popup.current?.getBoundingClientRect()
          const { clientX, clientY } = details.event
          if (bounds && clientX >= bounds.left && clientX < bounds.right && clientY >= bounds.top && clientY < bounds.bottom) {
            details.cancel()
            return
          }
        }
        setOpen(value)
        if (!value) { onClose?.(); return }
        // 工作台长时间停留后再次打开设置，提前核实已过期的首页；热缓存和在途请求仍复用。
        knowledge?.preloadSettings()
        setConfirm(false)
        setSection(initial)
        setError("")
      }}
    >
      {!startAt && <DialogTrigger render={<Button variant="ghost" size={iconOnly ? "icon-sm" : "sm"} className={triggerClassName} aria-label="设置" title={iconOnly ? "设置" : undefined} />}>
        <HugeiconsIcon
          icon={Settings02Icon}
          size={16}
          strokeWidth={1.6}
          aria-hidden="true"
        />
        {!iconOnly && "设置"}
      </DialogTrigger>}
      <DialogContent
        ref={popup}
        initialFocus={confirm ? undefined : currentButton}
        closeLabel="关闭设置"
        showCloseButton={!busy}
        data-workspace-settings=""
        className={
          confirm
            ? "h-fit"
            : "workspace-settings-panel flex w-[calc(100%-2rem)] max-w-none flex-col gap-0 overflow-hidden bg-background p-0 sm:max-w-6xl"
        }
      >
        <DialogHeader
          className={confirm ? undefined : "h-12 shrink-0 justify-center px-5"}
        >
          <DialogTitle className="leading-tight">
            {busy ? "正在退出登录…" : confirm ? "确认退出登录？" : "设置"}
          </DialogTitle>
          <DialogDescription
            aria-live="polite"
            className={confirm ? undefined : "sr-only"}
          >
            {confirm
              ? busy
                ? "请稍候，正在结束当前网页登录会话。"
                : "退出后，需要重新登录才能使用当前网页工作台。"
              : "管理当前账号、设备、目标预算、专家、技能、规则、连接器和知识库，查看积分余额与周期额度，调整工作台外观。"}
          </DialogDescription>
        </DialogHeader>
        {confirm ? (
          <>
            {error && <p role="alert">{error}</p>}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setConfirm(false)
                  setError("")
                }}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                loading={busy}
                onClick={() => void signOut()}
              >
                {busy ? "正在退出…" : "确认退出"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <nav
              ref={revealCurrent}
              aria-label="设置分区"
              className="flex shrink-0 gap-4 overflow-auto overscroll-contain border-b p-2 sm:w-52 sm:flex-col sm:border-b-0 sm:border-r sm:p-3"
            >
              {sectionGroups.map(({ label, items }) => (
                <div key={label} className="shrink-0">
                  <p aria-hidden="true" className="mb-2 hidden px-2 text-xs font-medium text-muted-foreground sm:block">
                    {label}
                  </p>
                  <ul aria-label={label} className="flex w-max gap-1 sm:w-full sm:flex-col">
                    {items.map((s) => (s.id !== "models" || canManageModels) && (
                      <li key={s.id} className="w-32 shrink-0 sm:w-full">
                        <Button
                          ref={s === section ? currentButton : undefined}
                          variant={s === section ? "secondary" : "ghost"}
                          className="w-full justify-start gap-2.5 font-normal shadow-none aria-[current=page]:font-medium"
                          aria-current={s === section ? "page" : undefined}
                          onClick={() => setSection(s)}
                        >
                          <HugeiconsIcon icon={s.icon} size={16} aria-hidden="true" />
                          <span className="truncate">{s.id === "goals" ? t("section") : s.id === "models" ? t("schedule:modelSettings.title") : s.label}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
            <div
              key={section.id}
              data-settings-section={section.id}
              className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-5 [scrollbar-gutter:stable] sm:p-8"
            >
              <section.Panel onLogout={() => setConfirm(true)} onClose={() => { setOpen(false); onClose?.() }} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

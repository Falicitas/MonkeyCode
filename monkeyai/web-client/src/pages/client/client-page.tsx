import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import { ScrollArea } from "@base-ui/react/scroll-area"
import { useMatch, useNavigate } from "react-router-dom"
import { DeviceConnectionPage } from "./device-connection-page"
import { WorkspaceSettings } from "./workspace-settings"
import { WorkspaceIdentity } from "./workspace-identity"
import { WorkspacePreferenceMenus } from "./workspace-preference-menus"
import { useCloudPower } from "./use-cloud-power"
import { useCloudApplicationEntry } from "./use-cloud-application-entry"
import { CloudApplication } from "./cloud-application"
import { CloudSetupTip, DesktopClientLink, directoryActionClassName } from "./device-directory-help"
import {
  environments,
  isDeviceTransitioning,
  workspaceDeviceList,
  CloudError,
  type Environment,
} from "@/lib/workspace-cloud"
import { CloudIcon, LaptopIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useAppToast } from "@/components/animated-toast-provider"
import { BrandLogo } from "@/components/brand-logo"
import { DevicePlatformIcon } from "@/components/device-platform-icon"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Card, CardContent } from "@/components/ui/card"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { useAuth } from "@/hooks/use-auth"
import { useBranding } from "@/hooks/use-branding"
import {
  beginDeviceAuthorization,
  CALLBACK_PATH,
  clearDeviceGrant,
  CodeExchangeError,
  completeDeviceAuthorization,
  restoreDeviceGrant,
  usableDeviceGrant,
  saveDeviceGrant,
  type DeviceGrant,
  type DeviceTarget,
  validMachineId,
} from "@/lib/workspace-oauth"
import {
  DirectoryError,
  deviceStatus,
  isDeviceOnline,
  lastDeviceDirectory,
  listWorkspaceDevices,
  rememberDeviceDirectory,
  type WorkspaceDevice,
} from "@/lib/workspace-devices"

const platforms: Record<string, string> = {
  darwin: "macOS",
  macos: "macOS",
  windows: "Windows",
  win32: "Windows",
  linux: "Linux",
}

function ScrollableDeviceList({ children }: { children: ReactNode }) {
  return (
    <ScrollArea.Root className="isolate -mx-3 -my-1 flex min-h-0 min-w-0 max-h-[min(22rem,45dvh)] flex-col">
      <ScrollArea.Viewport role="region" aria-label="设备列表" style={{ overflowX: "hidden" }} className="peer min-h-0 min-w-0 overscroll-y-contain rounded-md outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring">
        <ScrollArea.Content style={{ minWidth: 0, width: "100%" }} className="px-3 py-1">
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">{children}</div>
        </ScrollArea.Content>
      </ScrollArea.Viewport>
      <ScrollArea.Scrollbar orientation="vertical" className="w-3 bg-transparent px-[3px] py-1 opacity-0 peer-data-[scroll-active]:opacity-100 forced-colors:opacity-100">
        <ScrollArea.Thumb className="w-full rounded-full bg-[color-mix(in_oklab,var(--foreground)_22%,transparent)] forced-colors:bg-[CanvasText]" />
      </ScrollArea.Scrollbar>
    </ScrollArea.Root>
  )
}

function DeviceListSection({ title, icon, action, description, footer, children }: {
  title: string; icon: ReactNode; action?: ReactNode; description: ReactNode; footer?: ReactNode; children: ReactElement[]
}) {
  return <section aria-label={title} className="min-w-0 space-y-2">
    <div className="flex min-h-8 items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <span aria-hidden="true" className="text-muted-foreground">{icon}</span>{title}
      </h2>
      {action}
    </div>
    {children.length ? <ItemGroup aria-label={title + "列表"} className="gap-2">{children}</ItemGroup>
      : <div className="min-w-0 text-xs leading-relaxed text-muted-foreground">{description}</div>}
    {footer}
  </section>
}

export function ClientPage() {
  const { user } = useAuth()
  const device = useMatch("/client/devices/:machineId")
  if (user && device?.params.machineId)
    return (
      <DeviceConnectionPage
        key={user.id + device.params.machineId}
        user={user.id}
        machine={device.params.machineId}
      />
    )
  return user ? <Workspace key={user.id} user={user.id} /> : null
}

function Workspace({ user }: { user: string }) {
  const navigate = useNavigate()
  const { showToast, dismissToast } = useAppToast()
  const { branding } = useBranding()
  const [grant, setGrant] = useState<DeviceGrant | null>(() =>
    location.pathname === CALLBACK_PATH ? null : restoreDeviceGrant(user)
  )
  const [busy, setBusy] = useState(() => location.pathname === CALLBACK_PATH)
  const [error, setError] = useState(() =>
    !grant &&
    location.pathname !== CALLBACK_PATH &&
    new URLSearchParams(location.search).get("authorization") === "cancelled"
      ? "未完成设备授权，可重新授权。"
      : ""
  )
  const [initialDirectory] = useState(() => grant ? lastDeviceDirectory(user) : null)
  const [rows, setRows] = useState<WorkspaceDevice[] | null>(initialDirectory?.devices ?? null)
  const [confirmed, setConfirmed] = useState(false)
  const [manualRefresh, setManualRefresh] = useState(false)
  const [revision, setRevision] = useState(0)
  const [clouds, setClouds] = useState<Environment[] | null>(initialDirectory?.clouds ?? null)
  const [cloudIssue, setCloudIssue] = useState<
    "unsupported" | "auth" | "error" | null
  >(null)
  const [form, setForm] = useState(false)
  const seenKey = "monkeyai.web.cloud-failures:" + user
  const [dismissed, setDismissed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(seenKey) || "[]"))
    } catch {
      return new Set()
    }
  })
  const failedCreates = useRef(new Set<string>())
  const activePoll = useRef<AbortController | null>(null)
  const list = workspaceDeviceList(rows ?? [], clouds ?? [])
  const cloudRows = list.rows.filter(device => device.cloud)
  const otherRows = list.rows.filter(device => !device.cloud)
  const hasCloud = cloudRows.length > 0
  const canConnect = (device: (typeof list.rows)[number]) =>
    isDeviceOnline(device) && validMachineId(device.machine_id) && (!device.cloud || (!cloudIssue && !error))
  const directoryReady =
    confirmed &&
    rows !== null &&
    clouds !== null &&
    !error &&
    !cloudIssue
  const entry = useCloudApplicationEntry(user, rows !== null && !error ? grant?.token : undefined,
    directoryReady && !hasCloud, revision)
  const canOpenApplication = directoryReady && entry.action !== null
  const offerCloudAuth = cloudIssue === "auth" && (entry.hasPending || !!clouds?.length || (entry.status !== "not-enabled" && entry.status !== "checking"))
  const failures =
    clouds?.filter((c) => c.creationFailed && !dismissed.has(c.id)) ?? []
  const power = useCloudPower({
    user, clouds, enabled: directoryReady && !busy && !!grant && grant.canManageEnvironments !== false,
    beforeSend: () => activePoll.current?.abort(),
    onUpdated: updated => setClouds(previous => previous?.map(env => env.id === updated.id && env.generation <= updated.generation ? updated : env) ?? null),
    refresh: () => setRevision(n => n + 1),
  })
  const cloudHint = error || cloudIssue === "error" ? "暂时无法更新，请刷新。"
    : offerCloudAuth ? "请重新授权后查看。"
    : directoryReady && entry.hasPending ? "上次申请的结果待确认。"
    : !hasCloud && (entry.status === "not-enabled" || entry.status === "no-visible-hosts" || cloudIssue === "unsupported") ? "请联系管理员开通云电脑权限。"
    : !hasCloud && entry.status === "hosts-unavailable" ? "资源暂不可用，请联系管理员。"
    : clouds === null ? "正在读取云电脑…"
    : entry.hint ?? "申请后，可在这里连接。"
  function dismissFailures() {
    const next = new Set([...dismissed, ...failures.map((c) => c.id)])
    setDismissed(next)
    try {
      sessionStorage.setItem(seenKey, JSON.stringify([...next]))
    } catch {
      /* 同一页面仍只提示一次。 */
    }
  }
  const resumeForm = useRef(false)
  useEffect(() => {
    if (!resumeForm.current || !directoryReady || entry.status === "checking") return
    resumeForm.current = false
    if (canOpenApplication) setForm(true)
  }, [directoryReady, entry.status, canOpenApplication])
  const exchange = useRef<ReturnType<
    typeof completeDeviceAuthorization
  > | null>(null)
  const initialAuthorization = useRef<Promise<string> | null>(null)

  useEffect(() => {
    if (!exchange.current && location.pathname === CALLBACK_PATH) {
      const query = new URLSearchParams(location.search)
      history.replaceState(history.state, "", "/client")
      exchange.current = completeDeviceAuthorization(user, query)
    }
    if (!exchange.current) return
    let active = true
    let toastId: string | undefined
    exchange.current
      .then((value) => {
        if (active) {
          saveDeviceGrant(user, value)
          resumeForm.current = !!value.cloud
          setGrant(value)
          if (value.target)
            navigate(
              "/client/devices/" +
                value.target.machineId +
                (value.target.sessionId
                  ? "?" +
                    new URLSearchParams({ session: value.target.sessionId })
                  : ""),
              {
                replace: true,
                state: {
                  name: value.target.name,
                  projectId: value.target.projectId,
                },
              }
            )
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setGrant(restoreDeviceGrant(user))
          if (reason instanceof CodeExchangeError) {
            toastId = showToast({
              status: "error",
              title: reason.message,
              description: <span className="select-text whitespace-pre-line [overflow-wrap:anywhere]">{reason.details}</span>,
              duration: 0,
              dismissible: true,
              reduceMotion: true,
            })
          }
          setError(
            reason instanceof Error
              ? reason.message
              : "未能完成当前账号的授权，请重新授权。"
          )
        }
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
      if (toastId) dismissToast(toastId)
    }
  }, [user, navigate, showToast, dismissToast])

  useEffect(() => {
    if (grant || busy || error || exchange.current) return
    let active = true
    // React 重跑 effect 时复用同一请求，避免覆盖待回调的 PKCE 状态。
    usableDeviceGrant(user)
      .then(async (existing) => {
        if (!active) return
        if (existing) { setGrant(existing); return }
        initialAuthorization.current ??= beginDeviceAuthorization(user)
        const url = await initialAuthorization.current
        if (active) location.replace(url)
      })
      .catch((reason: unknown) => {
        if (active)
          setError(
            reason instanceof Error ? reason.message : "暂时无法发起授权。"
          )
      })
    return () => {
      active = false
    }
  }, [user, grant, busy, error])

  useEffect(() => {
    if (!grant) return
    const controller = new AbortController()
    activePoll.current = controller
    let timer: ReturnType<typeof setTimeout>
    async function poll(current: DeviceGrant) {
      if (controller.signal.aborted) return
      setBusy(true)
      let delay = 30_000
      try {
        const next = await usableDeviceGrant(user)
        if (controller.signal.aborted) return
        if (!next)
          throw new DirectoryError(401, "授权已到期，请重新授权。")
        if (next.token !== current.token) { setGrant(next); return }
        const devices = await listWorkspaceDevices(
          current.token,
          controller.signal
        )
        if (controller.signal.aborted) return
        try {
          const result = await environments(
            current.token,
            controller.signal,
            failedCreates.current
          )
          if (controller.signal.aborted) return
          setClouds(result)
          rememberDeviceDirectory({ user, devices, clouds: result })
          setConfirmed(true)
          setRows(devices)
          setCloudIssue(null)
          const directory = workspaceDeviceList(devices, result)
          if (directory.rows.some(d => d.cloud && isDeviceTransitioning(d.status))) delay = 3000
        } catch (e) {
          if (controller.signal.aborted) return
          if (e instanceof CloudError && (e.status === 404 || e.authorization)) {
            setClouds(null)
            rememberDeviceDirectory(null)
          }
          const issue = e instanceof CloudError && e.status === 404
              ? "unsupported"
              : e instanceof CloudError && e.authorization
                ? "auth"
                : "error"
          setCloudIssue(issue)
          // 云电脑目录未读到时，不把新出现、归属未知的设备误列为其他设备。
          setRows(previous => {
            if (issue === "unsupported") return devices
            const known = new Set(previous?.map(device => device.machine_id))
            return devices.filter(device => device.deployment_mode === "desktop_managed" || known.has(device.machine_id))
          })
        }
        setError("")
      } catch (e) {
        if (controller.signal.aborted) return
        setError(e instanceof Error ? e.message : "无法获取设备列表。")
        if (
          e instanceof DirectoryError &&
          (e.status === 401 || e.status === 403)
        ) {
          setRows(null)
          setClouds(null)
          setConfirmed(false)
          rememberDeviceDirectory(null)
          clearDeviceGrant()
          setGrant(null)
          return
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false)
          setManualRefresh(false)
        }
      }
      if (!controller.signal.aborted)
        timer = setTimeout(() => void poll(current), delay)
    }
    void poll(grant)
    return () => {
      controller.abort()
      clearTimeout(timer)
      activePoll.current = null
    }
  }, [grant, revision, user])

  async function authorize(target?: DeviceTarget, cloud = false) {
    setBusy(true)
    setError("")
    try {
      location.assign(await beginDeviceAuthorization(user, target, cloud))
    } catch (e) {
      setBusy(false)
      setError(e instanceof Error ? e.message : "暂时无法发起授权。")
    }
  }
  function renderDevice(d: (typeof list.rows)[number]) {
    const name = d.display_name || d.machine_id
    const startTarget = d.startTarget
    return <Item key={d.key} role="listitem" variant="outline" className="flex-nowrap">
      <ItemMedia variant="icon" aria-hidden="true"><DevicePlatformIcon platform={d.platform} size={16} /></ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="max-w-full"><span className="truncate" title={name}>{name}</span></ItemTitle>
        {!d.cloud && <ItemDescription>{[platforms[d.platform] || d.platform, d.arch].filter(Boolean).join(" · ") || "系统未知"}</ItemDescription>}
      </ItemContent>
      <span className={"flex shrink-0 items-center gap-1.5 text-xs " + (d.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
        <span aria-hidden="true" className={"size-1.5 rounded-full " + (d.status === "online" ? "bg-emerald-600" : d.status === "applying" ? "bg-amber-500" : "bg-current")} />
        {deviceStatus(d.status)}
      </span>
      {startTarget && <Button size="sm" variant="outline" disabled={!power.canChange} aria-label={"启动 " + name}
        onClick={event => power.ask(startTarget, "start", event.currentTarget)}>启动</Button>}
      {canConnect(d) && <Button size="sm" variant="outline" aria-label={"连接 " + name} onClick={() => {
        if (grant?.canReadSessions) {
          navigate("/client/devices/" + d.machine_id, { state: { name, platform: d.platform } })
        } else void authorize({ machineId: d.machine_id, name })
      }}>连接</Button>}
    </Item>
  }
  if (!grant && !error)
    return (
      <main
        role="status"
        className="workspace-device-shell fixed inset-0 grid place-items-center bg-muted text-sm text-muted-foreground"
      >
        正在处理设备授权…
      </main>
    )
  return (
    <main className="workspace-device-shell fixed inset-0 grid grid-cols-[minmax(0,27rem)] grid-rows-[minmax(max-content,1fr)_minmax(0,auto)_minmax(0,1fr)] justify-center overflow-hidden bg-muted p-4">
      <WorkspacePreferenceMenus />
      <Card className="min-h-0 w-full min-w-0 py-5 sm:py-6 [@media(max-height:36rem)]:py-3">
        <CardContent className="min-h-0 min-w-0 gap-4 px-5 sm:px-6 [@media(max-height:36rem)]:gap-3">
          <header className="flex shrink-0 flex-col items-center gap-2 text-center">
            <BrandLogo
              alt={branding.product_name}
              className="mb-2 size-14 rounded-2xl object-contain shadow-sm [@media(max-height:36rem)]:mb-0 [@media(max-height:36rem)]:size-8"
            />
            <div className="grid min-h-8 w-full grid-cols-[1fr_auto_1fr] items-center gap-x-1">
              <h1 className="col-start-2 text-xl font-semibold tracking-tight">我的设备</h1>
              {grant && (rows !== null || error) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="justify-self-start text-muted-foreground"
                  title="刷新设备列表"
                  aria-label="刷新设备列表"
                  aria-busy={manualRefresh}
                  disabled={busy || manualRefresh}
                  onClick={() => {
                    setManualRefresh(true)
                    setRevision((n) => n + 1)
                  }}
                >
                  <HugeiconsIcon
                    icon={RefreshIcon}
                    aria-hidden="true"
                    className={manualRefresh ? "motion-safe:animate-spin" : undefined}
                  />
                </Button>
              )}
            </div>
          </header>
          {grant && error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          {!grant ? (
            <Item variant="outline" className="flex-nowrap">
              <ItemMedia variant="icon" aria-hidden="true">
                <HugeiconsIcon icon={LaptopIcon} />
              </ItemMedia>
              <ItemContent className="min-w-0" role="alert">
                <ItemTitle>设备授权未完成</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {error}
                </ItemDescription>
              </ItemContent>
              <Button
                size="sm"
                className="shrink-0"
                disabled={busy}
                onClick={() => void authorize()}
              >
                {busy ? "正在授权…" : "重新授权"}
              </Button>
            </Item>
          ) : (
            <>
              {rows === null && !error && (
                <p role="status" className="p-5 text-sm text-muted-foreground">
                  正在获取设备列表…
                </p>
              )}
              {error && !list.rows.length && <p>未能确认设备列表，请重试。</p>}
              {failures.length > 0 && (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open) dismissFailures()
                  }}
                >
                  <DialogContent closeLabel="关闭">
                    <DialogHeader>
                      <DialogTitle>云电脑申请失败</DialogTitle>
                      <DialogDescription>
                        {failures.map((c) => "「" + c.name + "」").join("、")}
                        未能创建。
                        {canOpenApplication && entry.hasPending ? "还有一笔申请待确认，请先恢复原申请。"
                          : canOpenApplication ? "可以重新申请；只有确认配置后才会提交。"
                          : "如需帮助，请联系管理员。"}
                      </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                      <Button variant="outline" onClick={dismissFailures}>
                        关闭
                      </Button>
                      {canOpenApplication && (
                        <Button
                          onClick={() => {
                            dismissFailures()
                            setForm(true)
                          }}
                        >
                          {entry.hasPending ? entry.action : "重新申请"}
                        </Button>
                      )}
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              )}
              {form && directoryReady && failures.length === 0 && (
                <CloudApplication
                  user={user}
                  token={grant.token}
                  creationNotice={entry.notice}
                  close={() => setForm(false)}
                  authorize={() => void authorize(undefined, true)}
                  accepted={(env) => {
                    setClouds((previous) => [...(previous ?? []).filter((c) => c.id !== env.id), env])
                    setForm(false)
                    setRevision((n) => n + 1)
                  }}
                />
              )}
              {rows !== null && (!error || list.rows.length > 0) && (
                <ScrollableDeviceList>
                  <DeviceListSection title="云电脑" icon={<HugeiconsIcon icon={CloudIcon} size={16} />}
                    description={<span className="inline-flex items-center gap-1"><span role="status">{cloudHint}</span><CloudSetupTip /></span>}
                    footer={(offerCloudAuth || canOpenApplication) && <Item variant="outline" className="flex-nowrap border-dashed">
                      <ItemMedia variant="icon" aria-hidden="true"><HugeiconsIcon icon={CloudIcon} /></ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle>云电脑</ItemTitle>
                        <ItemDescription className="line-clamp-none">在浏览器中使用一台新的云电脑。</ItemDescription>
                      </ItemContent>
                      {offerCloudAuth ? (
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void authorize(undefined, true)}>重新授权</Button>
                      ) : (
                        <Button size="sm" onClick={() => setForm(true)}>
                          {entry.action}
                        </Button>
                      )}
                    </Item>}>
                    {cloudRows.map(renderDevice)}
                  </DeviceListSection>
                  <DeviceListSection title="其他设备" icon={<HugeiconsIcon icon={LaptopIcon} size={16} />}
                    description={<p>用同一账号登录客户端，并开启「远程访问」。</p>}
                    action={<DesktopClientLink />}>
                    {otherRows.map(renderDevice)}
                  </DeviceListSection>
                </ScrollableDeviceList>
              )}
              {power.dialog}
            </>
          )}
          <footer className="flex min-w-0 shrink-0 items-center justify-between gap-3 border-t pt-3">
            <WorkspaceIdentity />
            <WorkspaceSettings triggerClassName={directoryActionClassName} />
          </footer>
        </CardContent>
      </Card>
    </main>
  )
}

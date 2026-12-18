import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { useLocation } from "react-router-dom"
import { RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { reminderCard, scheduleReader, type ReadReminders, type SessionReminders } from "@/lib/device-schedules"
import { ScheduleCard } from "./schedule-card"

type Snapshot = { read: ReadReminders; data?: SessionReminders; failed?: boolean; loading: boolean }

export function ScheduleReminders({ read, embedded = false, navigation }: {
  read: ReadReminders; embedded?: boolean; navigation?: ReactNode
}) {
  const { t, i18n } = useTranslation("schedule")
  const heading = useId()
  const location = useLocation()
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const refresh = useRef<() => void>(undefined)
  useEffect(() => {
    // 提醒读取需要遍历会话。仅在进入、主动刷新和重新可见时读取，不随任务列表轮询。
    const reader = scheduleReader(signal => {
      setSnapshot(prev => prev?.read === read ? { ...prev, loading: true } : { read, loading: true })
      return read(signal)
    }, data => setSnapshot(prev => ({ read, loading: false, failed: !data,
      data: data ?? (prev?.read === read ? prev.data : undefined),
    })))
    const load = () => { void reader.run() }
    const onVisible = () => { if (!document.hidden) load() }
    refresh.current = load
    load()
    window.addEventListener("focus", onVisible)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      refresh.current = undefined
      reader.stop()
      window.removeEventListener("focus", onVisible)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [read])
  const { data, failed, loading } = snapshot?.read === read ? snapshot : { loading: true }
  // 父页已订阅当前连接的会话变更。已展示或刷新失败后保留的旧列表也要撤下失效入口。
  const items = data?.items.filter(item => read.available(item.sessionId))
  if (embedded && !failed && !items?.length && !data?.unreadable) return null
  const state = { name: location.state?.name, platform: location.state?.platform, from: location.pathname + location.search }
  return <section aria-labelledby={heading} className={embedded ? "mt-6" : "min-h-0 flex-1 overflow-y-auto p-4 lg:px-[clamp(18px,3vw,48px)] lg:py-6 [container-type:inline-size]"}>
    <header className="mb-4 flex flex-wrap items-center gap-3">
      {navigation}
      <h2 id={heading} className="text-lg font-semibold">{t("legacyReminders")}</h2>
      <Button size="sm" variant="outline" className="ms-auto" loading={loading} onClick={() => refresh.current?.()}>
        {!loading && <RefreshCw aria-hidden="true" />}{t("refresh")}
      </Button>
    </header>
    {failed && <p role="alert" className="mb-3 text-sm text-destructive">{t("failedRead")}</p>}
    {!!data?.unreadable && <p role="alert" className="mb-3 text-sm text-destructive">{t("sessionRemindersPartial", { count: data.unreadable })}</p>}
    {!data && !failed && <p role="status" className="py-16 text-center text-sm text-muted-foreground">{t("loading")}</p>}
    {data && !items?.length && !failed && !data.unreadable && <p role="status" className="py-16 text-center text-sm text-muted-foreground">{t("empty")}</p>}
    <div className="grid grid-cols-1 gap-4 [@container(min-width:700px)]:grid-cols-2">
      {items?.map(item => <ScheduleCard key={JSON.stringify([item.sessionId, item.id])}
        {...reminderCard(item, i18n.language)} state={state} canOpen={() => read.available(item.sessionId)} />)}
    </div>
  </section>
}

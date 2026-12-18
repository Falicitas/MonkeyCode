import { useEffect, useMemo, useRef, useState } from "react"
import { scheduleAttachmentImage, scheduleReader, type DeviceSchedules, type SchedulePlan } from "@/lib/device-schedules"

// 从详情打开编辑器时共用同一批缩略图。不轮询附件，也不把旧连接或旧修订的图片交给新任务。
export function useScheduleImages(source?: DeviceSchedules, plan?: SchedulePlan) {
  const [snapshot, setSnapshot] = useState<{ source: DeviceSchedules; id: string; revision: number; images: Map<string, string> }>()
  const id = plan?.id, revision = plan?.revision
  const needed = plan?.attachments?.some(file => /\.(png|jpe?g|gif|webp)$/i.test(file.name) && !scheduleAttachmentImage(file))
  useEffect(() => {
    setSnapshot(undefined)
    if (!source || !id || !revision || !needed) return
    const controller = new AbortController()
    void source.attachmentPreviews(id, controller.signal).then(images => {
      if (!controller.signal.aborted) setSnapshot({ source, id, revision, images })
    }).catch(() => { /* 旧设备不提供缩略图，保留文件类型与原名。 */ })
    return () => controller.abort()
  }, [source, id, revision, needed])
  return (target?: SchedulePlan) => snapshot && snapshot.source === source && snapshot.id === target?.id && snapshot.revision === target.revision
    ? snapshot.images : undefined
}

// 每个视图串行刷新，切换设备或查询时不复用旧结果。read 仅在查询参数变化时更换。
export function useScheduleRead<T>(source: DeviceSchedules | undefined, read: (source: DeviceSchedules, signal: AbortSignal) => Promise<T>,
  listMode?: "paused" | "visible") {
  const view = useMemo(() => ({ source, read, listMode }), [source, read, listMode])
  const [snapshot, setSnapshot] = useState<{ view: typeof view; value?: T }>()
  const retry = useRef<{ view: typeof view; refresh: () => Promise<T | undefined> }>(undefined)
  useEffect(() => {
    const { source, read, listMode } = view
    if (!source || listMode === "paused") return
    const reader = scheduleReader(signal => read(source, signal), value => setSnapshot({ view, value }))
    // 本窗口写入由回执触发刷新，避免通知与回执重复读取。
    const off = source.onChange((_, fromWriter) => { if (!fromWriter) void reader.refresh() })
    const refresh = () => { if (!document.hidden) void reader.run() }
    retry.current = { view, refresh: reader.refresh }
    refresh()
    const timer = window.setInterval(refresh, 4000)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      retry.current = undefined
      off()
      reader.stop()
      window.clearInterval(timer)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [view])
  const current = snapshot?.view === view
  // 只给明确支持暂停的列表保留原画面；恢复后核对完新快照才能重新开放操作。
  const retained = !!listMode && snapshot?.view.source === source && snapshot?.view.read === read
  return { data: current || retained ? snapshot?.value : undefined, failed: current && snapshot.value === undefined,
    resuming: listMode === "visible" && !current && retained,
    retry: () => retry.current?.view === view ? retry.current.refresh() : undefined }
}

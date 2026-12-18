import { useEffect, useRef, useState } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
import type { CanvasSnapshot } from "@/lib/device-canvas"
import type { ImageRequest } from "@/lib/canvas-image"
import type { VideoRequest } from "@/lib/canvas-video"
import { canvasPick, type CanvasPick } from "@/lib/canvas-selection"

type Job = { phase: "sending" | "running" | "check" | "failed" | "complete"; output?: { ids: string[]; revision: number } }
export function useCanvasGeneration(channel: DeviceChannel, session: string, canvas: string, snapshot: CanvasSnapshot | undefined,
  picks: CanvasPick[], select: ((next: CanvasPick[]) => void) | undefined, refresh: () => void) {
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const active = useRef(new Set<string>())
  const owner = useRef<object | null>(null)
  const writer = channel.styleWriter
  useEffect(() => {
    owner.current = {}
    setJobs({})
    active.current.clear()
    return () => { owner.current = null }
  }, [channel, session, canvas])

  async function run(id: string, input?: ImageRequest | VideoRequest) {
    const scope = owner.current
    if (!scope || !writer || !snapshot || active.current.has(id)) return
    active.current.add(id)
    const update = (job: Job) => setJobs(prev => ({ ...prev, [id]: job }))
    update({ phase: input ? "sending" : "running" })
    try {
      const receipt = await writer.generation(session, canvas, id, input ? { request: input, snapshot } : undefined)
      if (scope !== owner.current) return
      if (receipt.status === "pending") update({ phase: receipt.unknown ? "check" : "running" })
      else {
        update(receipt.status === "completed" ? { phase: "complete", output: receipt.output } : { phase: "failed" })
        refresh()
      }
    } catch {
      if (scope !== owner.current) return
      update({ phase: "check" })
      refresh()
    } finally {
      if (scope === owner.current) active.current.delete(id)
    }
  }

  // 断线恢复和在途刷新只核对原编号。查询失败停在手动核对，不自动重试生成。
  useEffect(() => {
    if (!snapshot || !writer) return
    for (const node of snapshot.items) {
      if ((node.type !== "image" && node.type !== "video") || jobs[node.id] || active.current.has(node.id)) continue
      try { if (writer.hasGeneration(session, canvas, node.id)) void run(node.id) }
      catch { /* 写入前仍须成功保存操作编号。 */ }
    }
    const running = Object.keys(jobs).filter(id => jobs[id].phase === "running")
    if (!running.length) return
    const timer = window.setInterval(() => { for (const id of running) void run(id) }, 3000)
    return () => clearInterval(timer)
  }, [channel, session, canvas, snapshot, jobs, writer])

  useEffect(() => {
    if (!snapshot) return
    for (const [id, job] of Object.entries(jobs)) {
      if (!job.output || snapshot.revision < job.output.revision) continue
      const item = snapshot.items.find(node => node.id === job.output?.ids[0] && (node.type === "image" || node.type === "video") && !node.empty)
      const pick = item && canvasPick(item)
      if (pick && picks.length === 1 && picks[0].id === id) select?.([pick])
      setJobs(prev => ({ ...prev, [id]: { phase: "complete" } }))
    }
  }, [snapshot, jobs, picks, select])

  return { jobs, run }
}

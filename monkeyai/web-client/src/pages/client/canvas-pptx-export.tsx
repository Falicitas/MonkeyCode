import { useEffect, useRef, useState } from "react"
import { Download, FileCheck2, Presentation, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { saveDeviceBlob } from "@/lib/device-chat-files"
import { presentationFile, readPresentation, slideDeck, type DeckReport } from "@/lib/canvas-pptx"
import type { CanvasSnapshot } from "@/lib/device-canvas"
import type { DeviceChannel } from "@/lib/device-connection"

const labels = { passed: "校验通过", warning: "排版警告", failed: "校验未通过", unavailable: "校验不可用" }
type Phase = "loading" | "ready" | "exporting" | "waiting" | "unknown" | "failed"

export function CanvasPptxExport({ channel, session, canvas, snapshot, disabled }: {
  channel: DeviceChannel; session: string; canvas: string; snapshot: CanvasSnapshot; disabled: boolean
}) {
  const writer = channel.styleWriter
  const canExport = !!writer && !!channel.design?.supports("canvas_export_pptx")
  const deck = slideDeck(snapshot)
  const [phase, setPhase] = useState<Phase>("loading")
  const [validated, setValidated] = useState<{ revision: number; report: DeckReport }>()
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState("")
  const scope = useRef<AbortController | null>(null)
  const lock = useRef(false)
  const report = validated?.revision === deck.revision ? validated.report : undefined
  const busy = phase === "exporting" || phase === "waiting" || phase === "loading"

  async function run(start?: CanvasSnapshot) {
    const current = scope.current
    if (!current || !writer || lock.current || (start && (!canExport || !deck.ready || disabled || phase === "unknown" || busy))) return
    lock.current = true
    setError("")
    if (start) { setValidated(undefined); setPhase("exporting") }
    try {
      const result = await writer.exportDeck(session, canvas, start)
      if (current.signal.aborted) return
      if (result.status === "completed" && result.report) {
        setValidated({ revision: result.revision, report: result.report })
        setPhase("ready")
      } else if (result.status === "pending") setPhase(result.unknown ? "unknown" : "waiting")
      else setPhase(result.status === "idle" ? "ready" : "failed")
    } catch {
      if (!current.signal.aborted) setPhase("unknown")
    } finally { if (!current.signal.aborted) lock.current = false }
  }

  useEffect(() => {
    const current = new AbortController()
    scope.current = current
    lock.current = false
    setValidated(undefined)
    setDownloading(false)
    setError("")
    setPhase(canExport ? "loading" : "ready")
    if (canExport) void run()
    return () => { current.abort(); scope.current = null }
  }, [channel, session, canvas, canExport])

  useEffect(() => {
    if (phase !== "waiting") return
    const timer = window.setInterval(() => void run(), 3000)
    return () => window.clearInterval(timer)
  }, [phase, channel, session, canvas])

  async function download() {
    const current = scope.current
    if (!current || lock.current || busy || phase === "unknown") return
    lock.current = true
    setError("")
    setDownloading(true)
    try {
      const blob = await readPresentation(channel, session, current.signal, report)
      current.signal.throwIfAborted()
      saveDeviceBlob(blob, presentationFile)
    } catch (reason) {
      if (!current.signal.aborted) setError(reason instanceof Error ? reason.message : "下载失败")
    } finally {
      if (!current.signal.aborted) { lock.current = false; setDownloading(false) }
    }
  }
  if (!canExport && !channel.download) return null
  return <Popover>
    <PopoverTrigger aria-label="演示文稿导出" render={<Button type="button" size="sm" variant="ghost" className="gap-1 px-2" />}>
      {busy ? <Spinner small /> : <Presentation />}<span className="hidden sm:inline">PPTX</span>
    </PopoverTrigger>
    <PopoverContent side="bottom" align="end" className="w-[min(320px,calc(100vw-24px))] gap-3 p-3" aria-label="演示文稿导出">
      <header className="flex items-center justify-between gap-2">
        <strong className="font-medium">可编辑 PPTX</strong><span className="text-xs text-muted-foreground">{deck.count} 页</span>
      </header>
      {report && <div role="status" className="grid gap-1 text-xs">
        <span>{labels[report.status]} · {report.checked}/{report.count} 页</span>
        {!!report.issues.length && <ul className="max-h-[28dvh] space-y-1 overflow-y-auto break-words text-muted-foreground">
          {report.issues.map((issue, index) => <li key={index}>{issue.slide > 0 && "第 " + issue.slide + " 页 · "}{issue.message}</li>)}
        </ul>}
      </div>}
      {phase === "failed" && <span className="text-xs text-destructive" role="alert">导出失败</span>}
      {error && <span className="break-words text-xs text-destructive" role="alert">{error}</span>}
      {canExport && (phase === "unknown" ?
        <Button size="sm" variant="outline" onClick={() => void run()}><RefreshCw />核对导出结果</Button>
        : <Button size="sm" variant={report ? "outline" : "default"} disabled={!deck.ready || disabled || downloading}
          loading={busy} onClick={() => void run(snapshot)}><FileCheck2 />{busy ? "正在核对" : "生成并校验 PPTX"}</Button>)}
      {channel.download && phase !== "unknown" && (!report || report.status === "passed" || report.status === "warning") &&
        <Button size="sm" variant={report?.status === "passed" ? "default" : "outline"} loading={downloading}
          disabled={busy} onClick={() => void download()}><Download />{report?.status === "warning" ? "接受警告并下载" : report ? "下载 PPTX" : "下载已有 PPTX"}</Button>}
    </PopoverContent>
  </Popover>
}

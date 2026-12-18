import { useEffect, useRef, useState } from "react"
import { ChevronDown, Download, Expand, FileImage, Play, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { canvasMedia, loadCanvasMedia, type CanvasMedia } from "@/lib/canvas-media"
import { exportArtwork, renderArtwork, type ImageFormat } from "@/lib/canvas-image-export"
import { saveDeviceBlob } from "@/lib/device-chat-files"
import type { DeviceChannel } from "@/lib/device-connection"
import type { CanvasItem } from "@/lib/device-canvas"

type Props = { channel: DeviceChannel; session: string; item: CanvasItem }

function MediaViewer({ channel, session, item, media }: Props & { media: CanvasMedia }) {
  const [file, setFile] = useState<{ blob: Blob; url: string }>()
  const [error, setError] = useState("")
  const [attempt, retry] = useState(0)
  const [saving, setSaving] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [ready, setReady] = useState(false)
  const [showEffects, setShowEffects] = useState(false)
  const [exportError, setExportError] = useState("")
  const original = useRef<HTMLImageElement>(null)
  const rendered = useRef<HTMLCanvasElement>(null)
  const hasEffects = !!(item.effects || item.rotation || item.flipX || item.flipY || item.opacity !== 1)
  const download = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    setFile(undefined)
    setError("")
    setReady(false)
    setShowEffects(false)
    setExportError("")
    void loadCanvasMedia(channel, session, media, controller.signal).then(blob => {
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setFile({ blob, url })
    }, reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "无法读取作品")
    })
    return () => {
      controller.abort()
      download.current?.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [channel, session, media.path, media.mime, attempt])

  useEffect(() => {
    const canvas = rendered.current
    if (!showEffects || !ready || !canvas || !original.current) return
    try {
      renderArtwork(canvas, original.current, item, "png")
    } catch (reason) {
      setShowEffects(false)
      setExportError(reason instanceof Error ? reason.message : "画布效果不可用")
    }
    return () => { canvas.width = canvas.height = 0 }
  }, [item, ready, showEffects])

  async function save(format?: ImageFormat) {
    if (!channel.download || download.current) return
    const controller = new AbortController()
    download.current = controller
    setSaving(true)
    setExportError("")
    try {
      if (format) {
        if (!original.current || !ready) return
        const image = await exportArtwork(original.current, item, format, controller.signal)
        channel.connectionSignal?.throwIfAborted()
        saveDeviceBlob(image, media.filename.replace(/\.[^.]+$/, "." + format))
        return
      }
      // 已加载的媒体直接保存，不重新获取；超出预览上限时仅显式下载才读取原件。
      const blob = file?.blob ?? await channel.download(session, media.path, undefined, controller.signal)
      controller.signal.throwIfAborted()
      channel.connectionSignal?.throwIfAborted()
      saveDeviceBlob(blob, media.filename)
    } catch (reason) {
      if (!controller.signal.aborted) setExportError(reason instanceof Error ? reason.message : "下载失败")
    } finally {
      download.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }
  const onError = () => { setReady(false); setError("浏览器无法预览此文件") }
  const imageClass = zoom ? "block max-w-none" : "mx-auto block max-h-[70dvh] max-w-full object-contain"
  return <DialogContent className="gap-4 p-4 sm:max-w-[min(92vw,1080px)]" onPointerDown={event => event.stopPropagation()}>
    <DialogTitle className="truncate py-1 pr-10">{item.title}</DialogTitle>
    {error ? <div role="alert" className="flex flex-wrap items-center justify-center gap-3 py-8 text-muted-foreground">
      {error}
      <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => retry(n => n + 1)}>
        <RotateCw />重新加载
      </Button>
    </div> : !file ? <div className="flex justify-center py-12" role="status" aria-label="正在读取作品"><Spinner /></div>
      : media.kind === "audio" ? <audio controls className="mx-auto w-full max-w-xl" src={file.url} onError={onError} />
      : media.kind === "video" ? <video controls playsInline className="mx-auto max-h-[70dvh] w-full rounded-lg bg-black" src={file.url} onError={onError} />
      : <div className="min-w-0 overflow-auto overscroll-contain rounded-lg bg-muted/40 max-h-[70dvh]">
        <button type="button" aria-label={zoom ? "适应窗口" : "查看原始尺寸"} aria-pressed={zoom}
          className={zoom ? "mx-auto block w-max cursor-zoom-out" : "block w-full cursor-zoom-in"} onClick={() => setZoom(value => !value)}>
          <img ref={original} draggable={false} src={file.url} alt={item.title} onError={onError}
            onLoad={() => setReady(true)} className={showEffects ? "hidden" : imageClass} />
          {showEffects && <canvas ref={rendered} aria-label={item.title} className={imageClass} />}
        </button>
      </div>}
    {exportError && <span role="alert" className="text-sm text-destructive">{exportError}</span>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {ready && hasEffects && <Button type="button" size="sm" variant="ghost" aria-pressed={showEffects}
        className="mr-auto aria-pressed:bg-muted" onClick={() => setShowEffects(v => !v)}>画布效果</Button>}
      <Button type="button" size="sm" variant="outline" disabled={!file && !error} loading={saving} onClick={() => void save()}>
        <Download />{media.previewOnly ? "下载预览图" : "下载原文件"}
      </Button>
      {media.kind === "image" && <DropdownMenu>
        <DropdownMenuTrigger disabled={!ready || saving || item.effects === null} render={<Button type="button" size="sm" />}>
          导出图片<ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" aria-label="图片格式">
          {(["png", "jpg", "webp"] as const).map(format => <DropdownMenuItem key={format} onClick={() => void save(format)}>
            {format === "webp" ? "WebP" : format.toUpperCase()}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  </DialogContent>
}

export function CanvasMediaPreview({ item, scale, channel, session, snapshotButton }: Props & { scale: number; snapshotButton?: boolean }) {
  const [open, setOpen] = useState(false)
  const media = canvasMedia(item)
  if (!media || !channel.download) return null
  const image = media.kind === "image"
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger aria-label={(snapshotButton ? "查看预览图：" : image ? "预览：" : "播放：") + item.title} onPointerDown={event => event.stopPropagation()}
      style={snapshotButton ? undefined : { transform: "scale(" + 1 / scale + ") translate(-6px, 6px)" }}
      render={<Button type="button" variant="ghost" size="icon-sm" className={snapshotButton ? undefined : "dc-artwork-preview"} />}>
      {snapshotButton ? <FileImage /> : image ? <Expand /> : <Play />}
    </DialogTrigger>
    {open && <MediaViewer key={media.path} channel={channel} session={session} item={item} media={media} />}
  </Dialog>
}

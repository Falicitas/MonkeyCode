import { useEffect, useState } from "react"
import { ArrowUp, ChevronDown, Maximize2, Minimize2, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { canGenerateImage, imageOptions, imagePromptLimit, imageRequest, resizeMediaRatio } from "@/lib/canvas-image"
import type { DeviceChannel } from "@/lib/device-connection"
import type { CanvasEdit, CanvasItem, CanvasSnapshot } from "@/lib/device-canvas"
import type { useCanvasGeneration } from "./use-canvas-generation"
import { useDeviceModelCatalog } from "./use-device-model-catalog"

type Draft = { text?: string; ratio?: string; quality?: string }
export function CanvasImageComposer({ channel, snapshot, node, modelId, generation, disabled, onEdit }: {
  channel: DeviceChannel; snapshot: CanvasSnapshot; node?: CanvasItem; modelId?: string
  generation: ReturnType<typeof useCanvasGeneration>; disabled: boolean; onEdit?: (edit: CanvasEdit) => void
}) {
  const catalog = useDeviceModelCatalog(node ? channel : undefined)
  const [chosen, setChosen] = useState<string>()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    const completed = Object.entries(generation.jobs).filter(([, job]) => job.output)
    if (completed.length) setDrafts(prev => {
      const next = { ...prev }
      for (const [key] of completed) delete next[key]
      return next
    })
  }, [generation.jobs])
  if (!node || node.type !== "image" || node.layerGroupId || /\.gif$/i.test(node.source ?? "")) return null
  const id = node.id, draft = drafts[id] ?? {}, prompt = draft.text ?? ""
  const update = (change: Draft) => setDrafts(prev => ({ ...prev, [id]: { ...prev[id], ...change } }))
  const models = catalog.models.filter(model => imageOptions(node, model))
  const model = models.find(item => item.id === (chosen || modelId)) ?? (!chosen && !modelId ? models[0] : undefined)
  const options = model && imageOptions(node, model, draft.quality, draft.ratio)
  const job = generation.jobs[id]
  const busy = job?.phase === "sending" || job?.phase === "running" || !!job?.output || node.busy
  const blocked = disabled || busy || job?.phase === "check" || !canGenerateImage(snapshot, node)
  const label = node.empty ? "生成图片" : "编辑图片"
  const resize = (ratio: string) => {
    const edit = resizeMediaRatio(snapshot, node, ratio)
    if (edit) onEdit?.(edit)
  }
  return <form aria-label={label} className="mx-3 mb-3 shrink-0 rounded-2xl border bg-background p-2 shadow-sm"
    onSubmit={event => {
      event.preventDefault()
      if (!model || !options || blocked) return
      const request = imageRequest(snapshot, node, model, prompt, options.quality, options.aspectRatio)
      if (request) void generation.run(id, request)
    }}>
    <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{label} · {node.title}</span>
      <span className="tabular-nums">{prompt.length} / {imagePromptLimit}</span>
      <Button variant="ghost" type="button" size="icon-xs" aria-label={expanded ? "收起输入框" : "展开输入框"}
        onClick={() => setExpanded(v => !v)}>{expanded ? <Minimize2 /> : <Maximize2 />}</Button>
    </div>
    <Textarea aria-label="图片描述" maxLength={imagePromptLimit} rows={expanded ? 8 : 2} value={prompt}
      className="my-1 max-h-[30dvh] min-h-12 resize-none border-none bg-transparent px-1 py-1 shadow-none dark:bg-transparent"
      disabled={busy || job?.phase === "check"} onChange={e => update({ text: e.target.value })}
      onKeyDown={event => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || matchMedia("(pointer: coarse)").matches) return
        event.preventDefault()
        if (!event.repeat) event.currentTarget.form?.requestSubmit()
      }} />
    <div className="flex flex-wrap items-center gap-1">
      {models.length ? <DropdownMenu modal={false}>
        <DropdownMenuTrigger disabled={blocked} aria-label="图片模型" render={<Button type="button" size="sm" variant="ghost" className="max-w-[50%]" />}>
          <span className="truncate">{model?.name || "图片模型"}</span><ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" className="w-60">
          <DropdownMenuRadioGroup value={model?.id} onValueChange={value => {
            setChosen(value)
            setDrafts(prev => Object.fromEntries(Object.entries(prev).map(([key, entry]) => [key, { text: entry.text }])))
          }}>
            {models.map(m => <DropdownMenuRadioItem key={m.id} value={m.id}>{m.name}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu> : <Button type="button" variant="ghost" size="sm" loading={catalog.loading} onClick={catalog.reload}>
        <RefreshCw />刷新图片模型
      </Button>}
      {model && options && <Popover>
        <PopoverTrigger disabled={blocked} aria-label="图片比例与画质" render={<Button type="button" variant="ghost" size="sm" />}>
          {options.approximate && "≈ "}{options.aspectRatio} · {options.quality}
        </PopoverTrigger>
        <PopoverContent side="top" className="w-[min(320px,calc(100vw-24px))] gap-2 p-3">
          <span className="text-xs text-muted-foreground">比例</span>
          <div className="flex flex-wrap gap-1">{options.ratios.map(ratio => {
            const [w, h] = ratio.split(":").map(Number), unit = 16 / Math.max(w, h)
            return <Button type="button" key={ratio} size="sm" variant="ghost" className="aria-pressed:bg-muted" disabled={blocked}
              aria-pressed={ratio === options.aspectRatio} onClick={() => { update({ ratio }); resize(ratio) }}>
              <span aria-hidden="true" className="rounded-sm border border-current" style={{ width: Math.max(5, w * unit), height: Math.max(5, h * unit) }} />{ratio}
            </Button>
          })}</div>
          <span className="text-xs text-muted-foreground">画质</span>
          <div className="flex gap-1">{options.qualities.map(quality => <Button key={quality} type="button" size="sm" variant="ghost"
            disabled={blocked} aria-pressed={quality === options.quality} className="aria-pressed:bg-muted" onClick={() => {
              const next = imageOptions(node, model, quality, options.aspectRatio)
              if (next) {
                update({ quality, ratio: next.aspectRatio })
                if (next.aspectRatio !== options.aspectRatio) resize(next.aspectRatio)
              }
            }}>{quality}</Button>)}</div>
        </PopoverContent>
      </Popover>}
      {job?.phase === "failed" && <span role="alert" className="text-xs text-destructive">生成未完成</span>}
      {job?.phase === "check" ? <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => void generation.run(id)}>
        <RefreshCw />核对生成结果
      </Button> : <Button type="submit" size="icon-sm" aria-label={label} className="ml-auto rounded-full" loading={busy}
        disabled={blocked || !options || !prompt.trim()}><ArrowUp /></Button>}
    </div>
  </form>
}

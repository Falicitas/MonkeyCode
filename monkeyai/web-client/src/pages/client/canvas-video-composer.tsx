import { useEffect, useState } from "react"
import { ArrowUp, Check, ChevronDown, FileVideo, ImageIcon, Music, Plus, RefreshCw, SlidersHorizontal, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { DeviceChannel } from "@/lib/device-connection"
import type { CanvasEdit, CanvasItem, CanvasSnapshot } from "@/lib/device-canvas"
import { canGenerateVideo, existingVideoDraft, videoModes, videoRequest, videoRoles, videoSettings, videoSource, type VideoDraft } from "@/lib/canvas-video"
import { resizeMediaRatio } from "@/lib/canvas-image"
import { useDeviceModelCatalog } from "./use-device-model-catalog"
import type { useCanvasGeneration } from "./use-canvas-generation"
import type { ChatFileActions } from "./device-chat-files"

type Thumbnail = ChatFileActions["thumbnail"]
function MaterialThumb({ node, thumbnail }: { node: CanvasItem; thumbnail: Thumbnail }) {
  const [image, setImage] = useState<string>()
  const { type, id, title, source } = node
  useEffect(() => {
    if (type !== "image" || !source) return
    let active = true, url: string | undefined
    void thumbnail({ id, title, target: source }).then(blob => {
      if (!blob || !active) return
      url = URL.createObjectURL(blob)
      setImage(url)
    }).catch(() => {})
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [type, id, title, source, thumbnail])
  if (image) return <img className="size-8 rounded object-cover" src={image} alt="" />
  return type === "audio" ? <Music /> : type === "video" ? <FileVideo /> : <ImageIcon />
}

function Options({ label, values, selected, onSelect }: {
  label: string; values: string[]; selected?: string; onSelect(value: string): void
}) {
  if (!values.length) return null
  return <div className="grid gap-1" role="group" aria-label={label}>
    <span className="text-xs text-muted-foreground">{label}</span>
    <div className="flex flex-wrap gap-1">{values.map(value => <Button type="button" key={value} size="sm" variant="ghost"
      aria-pressed={selected === value} className="aria-pressed:bg-muted" onClick={() => onSelect(value)}>
      {value === "adaptive" ? "自适应" : value}
    </Button>)}</div>
  </div>
}

export function CanvasVideoComposer({ channel, node, snapshot, generation, thumbnail, modelId, disabled, onEdit }: {
  channel: DeviceChannel; node?: CanvasItem; snapshot: CanvasSnapshot; generation: ReturnType<typeof useCanvasGeneration>
  thumbnail: Thumbnail; modelId?: string; disabled: boolean; onEdit?: (edit: CanvasEdit) => void
}) {
  const catalog = useDeviceModelCatalog(node ? channel : undefined)
  const [drafts, setDrafts] = useState<Record<string, VideoDraft>>({})
  useEffect(() => {
    const completed = Object.entries(generation.jobs).filter(([, job]) => job.output)
    if (completed.length) setDrafts(prev => {
      const next = { ...prev }
      for (const [id] of completed) delete next[id]
      return next
    })
  }, [generation.jobs])
  if (!node) return null
  const id = node.id, draft = drafts[id] ?? existingVideoDraft(snapshot, id), refs = draft.refs ?? [], prompt = draft.prompt ?? ""
  const replace = (next: VideoDraft) => setDrafts(prev => ({ ...prev, [id]: next }))
  const update = (patch: VideoDraft) => replace({ ...draft, ...patch })
  const models = catalog.models.filter(m => m.ready && m.kind === "video" && m.videoConfig)
  const preferred = draft.model || modelId
  const model = preferred ? models.find(m => m.id === preferred || m.upstream === preferred) : models[0]
  const settings = model && videoSettings(model, draft)
  const request = model && videoRequest(snapshot, node, model, draft)
  const job = generation.jobs[id]
  const busy = job?.phase === "sending" || job?.phase === "running" || !!job?.output || node.busy
  const blocked = disabled || busy || job?.phase === "check" || !canGenerateVideo(snapshot, node)
  const label = node.empty ? "生成视频" : "重新生成视频"
  const params = settings?.params
  function changeParams(change: VideoDraft["params"]) {
    if (!model || !node || blocked) return
    const next = { ...draft, params: { ...params, ...change } }
    const normalized = videoSettings(model, next)
    if (!normalized) return
    update({ params: normalized.params })
    const ratio = normalized.params.aspect_ratio
    if (ratio && ratio !== params?.aspect_ratio && ratio !== "adaptive") {
      const edit = resizeMediaRatio(snapshot, node, ratio)
      if (edit) onEdit?.(edit)
    }
  }
  return <form className="mx-3 mb-3 flex max-h-[46%] shrink-0 flex-col gap-2 overflow-y-auto rounded-2xl border bg-background p-2 shadow-sm"
    aria-label={label} onSubmit={event => {
      event.preventDefault()
      if (request && !blocked) void generation.run(id, request)
    }}>
    <div className="flex shrink-0 flex-wrap items-center gap-1" role="group" aria-label="视频生成模式">
      {settings?.modes.map(mode => <Button key={mode} type="button" variant="ghost" size="xs" className="aria-pressed:bg-muted"
        disabled={blocked} aria-pressed={settings.mode === mode} onClick={() => {
          if (settings.mode !== mode) replace({ mode, prompt, model: model?.id })
        }}>{videoModes[mode]}</Button>)}
    </div>
    {settings && settings.slots.length > 0 && <div className="flex shrink-0 flex-wrap gap-1">
      {settings.slots.map(slot => {
        const selected = refs.filter(ref => ref.role === slot.role)
        const options = snapshot.items.filter(item => videoSource(item, slot.role, id))
        return <Popover key={slot.role}>
          <PopoverTrigger disabled={blocked} aria-label={videoRoles[slot.role]} render={<Button type="button" variant="outline" size="sm" />}>
            <Plus />{videoRoles[slot.role]}{slot.required && !selected.length ? " *" : ""} {selected.length}/{slot.limit}
          </PopoverTrigger>
          <PopoverContent side="top" align="start" aria-label={videoRoles[slot.role]} className="max-h-[min(320px,var(--available-height))] w-[min(300px,calc(100vw-24px))] gap-1 overflow-auto p-2">
            {!options.length && <span role="status" className="p-2 text-sm text-muted-foreground">暂无可用素材</span>}
            {options.map(item => {
              const checked = selected.some(s => s.id === item.id && s.source === item.source)
              const other = refs.filter(s => s.role !== slot.role)
              const base = slot.limit === 1 ? other : refs
              return <Button type="button" key={item.id} variant="ghost" size="sm" className="h-11 min-w-0 justify-start gap-2 aria-pressed:bg-muted"
                aria-pressed={checked} disabled={blocked || (!checked && (base.length >= 30 || (slot.limit > 1 && selected.length >= slot.limit)))}
                onClick={() => update({ refs: checked ? refs.filter(s => s.role !== slot.role || s.id !== item.id)
                  : [...base, { id: item.id, role: slot.role, source: item.source! }] })}>
                <MaterialThumb node={item} thumbnail={thumbnail} /><span className="min-w-0 truncate">{item.title}</span>{checked && <Check className="ml-auto" />}
              </Button>
            })}
          </PopoverContent>
        </Popover>
      })}
      {refs.map(ref => {
        const item = snapshot.items.find(item => item.id === ref.id && item.source === ref.source)
        return <Button key={ref.role + ref.id} type="button" size="sm" variant="secondary" className="min-w-0 max-w-full"
          disabled={busy} onClick={() => update({ refs: refs.filter(entry => entry !== ref) })} aria-label={"移除" + videoRoles[ref.role] + "：" + (item?.title ?? "失效素材")}>
          <span className="truncate">{videoRoles[ref.role]} · {item?.title ?? "失效素材"}</span><X />
        </Button>
      })}
    </div>}
    <Textarea aria-label="视频描述" rows={2} maxLength={settings?.max} value={prompt} disabled={busy || job?.phase === "check"}
      className="max-h-[18dvh] min-h-12 shrink-0 resize-none border-none bg-transparent p-1 shadow-none dark:bg-transparent" onChange={event => update({ prompt: event.target.value })}
      onKeyDown={event => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || matchMedia("(pointer: coarse)").matches) return
        event.preventDefault()
        if (!event.repeat) event.currentTarget.form?.requestSubmit()
      }} />
    <div className="flex shrink-0 flex-wrap items-center gap-1">
      {models.length ? <DropdownMenu modal={false}>
        <DropdownMenuTrigger disabled={blocked} aria-label="视频模型" render={<Button type="button" variant="ghost" size="sm" className="max-w-[48%]" />}>
          <span className="truncate">{model?.name || "视频模型"}</span><ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" className="w-56"><DropdownMenuRadioGroup value={model?.id} onValueChange={value => replace({ model: value, prompt })}>
          {models.map(m => <DropdownMenuRadioItem key={m.id} value={m.id}>{m.name}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup></DropdownMenuContent>
      </DropdownMenu> : <Button variant="ghost" type="button" size="sm" loading={catalog.loading} onClick={catalog.reload}><RefreshCw />刷新视频模型</Button>}
      {settings && params && <Popover>
        <PopoverTrigger disabled={blocked} aria-label="视频参数" render={<Button type="button" variant="ghost" size="sm" />}>
          <SlidersHorizontal />{[params.aspect_ratio === "adaptive" ? "自适应" : params.aspect_ratio, params.resolution,
            params.duration_seconds && params.duration_seconds + "秒"].filter(Boolean).join(" · ")}
        </PopoverTrigger>
        <PopoverContent side="top" className="max-h-[min(440px,var(--available-height))] w-[min(330px,calc(100vw-24px))] gap-3 overflow-y-auto p-3">
          <Options label="比例" values={settings.ratios} selected={params.aspect_ratio} onSelect={aspect_ratio => changeParams({ aspect_ratio })} />
          <Options label="分辨率" values={settings.resolutions} selected={params.resolution} onSelect={resolution => changeParams({ resolution })} />
          <Options label="时长（秒）" values={settings.durations.map(String)} selected={String(params.duration_seconds)} onSelect={value => changeParams({ duration_seconds: Number(value) })} />
          {settings.audio.length > 0 && <label className="flex items-center justify-between">生成音频<Switch checked={params.generate_audio}
            disabled={settings.audio.length === 1 || blocked} onCheckedChange={generate_audio => changeParams({ generate_audio })} /></label>}
          {settings.seed !== undefined && <label>随机种子<Input type="number" step="1" value={settings.seed} disabled={blocked}
            aria-invalid={!settings.valid} onChange={e => update({ seed: e.target.value })} /></label>}
        </PopoverContent>
      </Popover>}
      {job?.phase === "failed" && <span role="alert" className="text-xs text-destructive">生成未完成</span>}
      {job?.phase === "check" ? <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => void generation.run(id)}>
        <RefreshCw />核对生成结果
      </Button> : <Button type="submit" size="icon-sm" aria-label={label} className="ml-auto rounded-full" loading={busy} disabled={blocked || !request}><ArrowUp /></Button>}
    </div>
  </form>
}

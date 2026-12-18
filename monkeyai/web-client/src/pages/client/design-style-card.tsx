import { useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { DeviceChannel } from "@/lib/device-connection"
import { designState } from "@/lib/device-design-style"
import { canvasSnapshot } from "@/lib/device-canvas"
import { showStylePrompt, type StylePrompt } from "@/lib/design-style-prompt"
import { designResource, loadDesignOptions, type DesignOption, type DesignResource } from "@/lib/design-resources"
import { DesignPreview, DesignResourcePicker } from "./design-resource-picker"

type State = ReturnType<typeof designState>
type Phase = "reading" | "ready" | "saving" | "check" | "resume" | "done" | "fallback"

function suggestions(items: DesignOption[], request: string) {
  const words = request.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2).slice(0, 50)
  const tags: [RegExp, string][] = [
    [/极简|简洁|minimal/i, "minimal"], [/商务|专业|企业|business/i, "business"],
    [/创意|活泼|creative/i, "creative"], [/杂志|编辑|editorial/i, "editorial"],
    [/深色|暗色|dark/i, "dark"], [/科技|数据|后台|dashboard/i, "dashboard"],
  ]
  return items.map(item => ({ item, score:
    tags.filter(([pattern, tag]) => pattern.test(request) && item.search.includes(tag)).length * 3 +
    words.filter(word => item.search.includes(word)).length,
  })).sort((a, b) => b.score - a.score).slice(0, 30).map(row => row.item)
}

export function DesignStyleCard({ channel, session, canvasId, request, prompt, onResolved }: {
  channel: DeviceChannel
  session: string
  canvasId?: string
  prompt: StylePrompt
  request: string
  onResolved: (changed: boolean) => void
}) {
  const [state, setState] = useState<State>()
  const [phase, setPhase] = useState<Phase>("reading")
  const [items, setItems] = useState<DesignOption[]>([])
  const [batch, setBatch] = useState(0)
  const [attempt, refresh] = useState(0)
  const saving = useRef(false)
  const initial = useMemo(() => prompt, [prompt.key, channel, session])
  const writer = channel.styleWriter, read = channel.readDesign
  const context = state?.type === "slide_deck" ? "deck" : "prototype"
  const ranked = useMemo(() => suggestions(items, request), [items, request])
  useEffect(() => {
    if (!writer || !read) return
    const controller = new AbortController()
    const { signal } = controller
    setPhase("reading")
    setBatch(0)
    setItems([])
    const load = async () => {
      if (writer.pendingPrompt(session, initial)) { setPhase("resume"); return }
      const receipt = await writer.check(session)
      signal.throwIfAborted()
      if (receipt === "pending") { setPhase("check"); return }
      const current = designState(await read("design_state", { sessionId: session }, signal), session)
      signal.throwIfAborted()
      if (current.decided) { setPhase("fallback"); return }
      const canvas = current.canvasId ?? canvasId
      if (canvasId && current.canvasId && canvasId !== current.canvasId) throw new Error("画布已切换")
      const needsNodes = initial.kind === "selection" || initial.kind === "question" || initial.kind === "text"
      const nodes = needsNodes && canvas
        ? canvasSnapshot(await read("canvas_get", { sessionId: session }, signal), canvas).items : []
      signal.throwIfAborted()
      if (!showStylePrompt(initial, current, nodes)) { setPhase("fallback"); return }
      setState(current)
      setPhase("ready")
      const scope = current.type === "slide_deck" ? "deck" : "prototype"
      const result = await loadDesignOptions(read, "style", signal, scope)
      if (!signal.aborted) setItems(result.items.filter(item => item.context === scope))
    }
    void load().catch(() => {
      if (!signal.aborted) setPhase(initial.kind === "text" || initial.kind === "question" ? "fallback" : "check")
    })
    return () => controller.abort()
  }, [read, session, writer, attempt, initial, canvasId])
  useEffect(() => {
    if (phase === "done" || phase === "fallback") onResolved(phase === "done")
  }, [phase, onResolved])

  async function choose(item?: DesignResource) {
    if (saving.current || !writer || (phase !== "resume" && (!state || phase !== "ready"))) return
    const style = designResource(item, "style")
    if (item && !style) return
    saving.current = true
    setPhase("saving")
    try {
      const result = await writer.answerStyle(session, prompt, phase === "resume" ? undefined : {
        revision: state!.revision, deck: context === "deck", item,
      })
      if (result === "completed") setPhase("done")
      else if (result === "pending") setPhase(writer.pendingPrompt(session, prompt) ? "resume" : "check")
      else refresh(n => n + 1)
    } catch {
      let resume = false
      try { resume = writer.pendingPrompt(session, prompt) } catch { /* 本地记录暂不可读 */ }
      setPhase(resume ? "resume" : "check")
    }
    finally { saving.current = false }
  }

  if (!read || phase === "done" || phase === "fallback") return null
  return (
    <section className="my-2 grid min-w-0 gap-2 rounded-xl border p-3" data-interaction="question" aria-label="选择设计风格">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm font-medium">{context === "deck" ? "演示文稿风格" : "设计风格"}</strong>
        {phase === "ready" && ranked.length > 3 && <Button type="button" variant="ghost" size="xs"
          onClick={() => setBatch(i => (i + 1) % Math.ceil(ranked.length / 3))}>换一组</Button>}
      </div>
      {phase === "resume" ? <Button type="button" variant="outline" size="sm" onClick={() => void choose()}>核对原选择并继续</Button>
        : phase === "check" ? <Button type="button" variant="outline" size="sm" onClick={() => refresh(n => n + 1)}>核对风格选择</Button>
        : phase !== "ready" ? <div role="status" aria-label={phase === "saving" ? "正在保存" : "正在读取"}><Spinner /></div>
        : <>
          {ranked.length > 0 && <div className="flex min-w-0 gap-2 overflow-x-auto p-1">
            {ranked.slice(batch * 3, batch * 3 + 3).map(item => (
              <Button key={item.ref.id} type="button" variant="outline" className="h-auto min-w-32 flex-1 flex-col items-start gap-1 p-1.5"
                onClick={() => void choose(item)}>
                <span className="flex h-[76px] w-full justify-center overflow-hidden rounded bg-muted"><DesignPreview item={item} read={read} /></span>
                <span className="max-w-full truncate">{item.name}</span>
                <span className="line-clamp-2 max-w-full whitespace-normal text-left text-xs font-normal text-muted-foreground">{item.description}</span>
              </Button>
            ))}
          </div>}
          <div className="flex items-center justify-between">
            <DesignResourcePicker read={read} kind="style" context={context} disabled={false}
              onSelect={(_, item) => { if (item) void choose(item) }} />
            <Button type="button" variant="ghost" size="sm" onClick={() => void choose()}>跳过</Button>
          </div>
        </>}
    </section>
  )
}

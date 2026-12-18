import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import type { DeviceChannel } from "@/lib/device-connection"
import type { PendingQuestion, QuestionAnswer } from "@/lib/device-interactions"
import type { ProductionBinding } from "@/lib/canvas-production"
import { DeviceQuestionCard } from "./device-question-card"

function Review({ details }: { details: ProductionBinding["details"] }) {
  if (details.kind === "script_review") return <details open className="min-w-0 rounded-lg border px-3 text-sm">
    <summary dir="auto" className="cursor-pointer break-words py-2.5 font-medium">{details.title}</summary>
    <div dir="auto" tabIndex={0} className="max-h-[36dvh] select-text overflow-auto overscroll-contain whitespace-pre-wrap break-words pb-3 leading-relaxed">{details.content}</div>
  </details>
  return <details className="min-w-0 rounded-lg border px-3 text-sm">
    <summary className="cursor-pointer py-2.5 font-medium tabular-nums">
      内容 {details.contentMs / 1000} 秒 · 建议 {details.recommendedMs / 1000} 秒
    </summary>
    <div tabIndex={0} className="max-h-[36dvh] select-text overflow-auto overscroll-contain break-words pb-3">
      <p dir="auto" className="whitespace-pre-wrap leading-relaxed">{details.notes}</p>
      <ol className="mt-2 grid gap-2">{details.events.map((event, i) => <li key={i} className="border-t pt-2">
        <span className="mr-2 text-xs tabular-nums text-muted-foreground">{event.startMs / 1000}–{event.endMs / 1000} 秒</span>
        <bdi>{event.description}</bdi><p dir="auto" className="mt-1 text-xs leading-relaxed text-muted-foreground">{event.basis}</p>
      </li>)}</ol>
    </div>
  </details>
}

type Prepared = { binding?: ProductionBinding; recovering: boolean; answers?: QuestionAnswer[]; error?: string }
export function DesignQuestionCard({ channel, session, canvas, ask, atBottom, refresh }: {
  channel: DeviceChannel; session: string; canvas?: string; ask: PendingQuestion; atBottom: boolean; refresh: () => void
}) {
  const { i18n } = useTranslation()
  const flow = useMemo(() => channel.styleWriter?.production(session, canvas ?? "", ask), [channel, session, canvas, ask])
  const [attempt, retry] = useState(0)
  const [state, setState] = useState<{ flow: typeof flow; value: Prepared }>()
  const [checking, setChecking] = useState(false)
  const prepared = state?.flow === flow ? state?.value : undefined
  useEffect(() => {
    setState(undefined)
    setChecking(false)
    if (!flow || !canvas) return
    const controller = new AbortController()
    void flow.prepare(controller.signal).then(value => {
      if (!controller.signal.aborted) setState({ flow, value })
    }, error => {
      if (controller.signal.aborted) return
      let recovering = true
      try { recovering = flow.locked() } catch { /* 无法核对原操作时不允许改答。 */ }
      setState({ flow, value: { recovering, error: error instanceof Error ? error.message : "制作确认不可用" } })
    })
    return () => controller.abort()
  }, [flow, canvas, attempt])
  if (!flow || !canvas) return <DeviceQuestionCard atBottom={atBottom} recovering ask={{ ...ask, questions: undefined,
    error: "画布暂不可用", load: refresh }} />
  const reply: PendingQuestion["answer"] = async response => {
    try { await flow.reply(prepared?.binding, response, i18n.language) }
    catch (e) {
      if (flow.locked()) setState({ flow, value: { recovering: true, answers: flow.answers(),
        error: e instanceof Error ? e.message : "制作回答尚未核实" } })
      else if (prepared?.recovering) retry(n => n + 1)
      throw e
    }
  }
  const saved = prepared?.answers
  if (prepared?.recovering && saved) return <div data-interaction="question" className="question-card">
    <div className="question-card-content">
      {saved.map((answer, index) => <div key={index} className="min-w-0 break-words text-sm">
        <p className="text-xs text-muted-foreground">{answer.header}</p>
        <p dir="auto" className="whitespace-pre-wrap">{answer.selected.join("、")}</p>
      </div>)}
      {prepared.error && <span role="alert" className="text-sm text-destructive">{prepared.error}</span>}
      <Button type="button" size="sm" className="self-end" loading={checking} onClick={() => {
        setChecking(true)
        void reply({ answers: saved }).catch(() => {}).finally(() => setChecking(false))
      }}>核对原回答</Button>
    </div>
  </div>
  if (!prepared || (prepared.error && (!prepared.recovering || !prepared.answers))) return <DeviceQuestionCard atBottom={atBottom}
    recovering={prepared?.recovering}
    ask={{ ...ask, answer: reply, questions: undefined, error: prepared?.error, load: () => retry(n => n + 1) }} />
  const binding = prepared.binding
  return <DeviceQuestionCard atBottom={atBottom} recovering={prepared.recovering}
    details={binding && <Review details={binding.details} />}
    ask={{ ...ask, questions: binding?.questions ?? ask.questions, answer: reply }} />
}

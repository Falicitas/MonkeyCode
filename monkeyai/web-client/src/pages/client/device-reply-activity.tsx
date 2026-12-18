import { useEffect, useMemo, useReducer } from "react"
import { useTranslation } from "react-i18next"
import type { Message } from "@/lib/device-workspace"
import type { InputStage } from "@/lib/device-composer-state"
import { activityText, replyClock, replyDuration } from "@/lib/device-reply-activity"

type Timing = { id?: string; at?: number; startedAt?: number; busy: boolean; stage?: InputStage; awaiting?: "permission" | "question" }

// 聊天和结果菜单共用活动计时。只更新这行；状态文字变化才让读屏器播报。
export function useReplyClock({ at, id, startedAt, busy, stage, awaiting }: Timing, label: string, visible = true) {
  const { i18n } = useTranslation("schedule")
  const text = activityText(i18n.language)
  const seen = useMemo(() => ({ at, id, local: performance.now() }), [at, id])
  const quiet = useMemo(() => performance.now(), [seen, busy, awaiting, stage, visible])
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const ticking = visible && !stage && ((!busy && !awaiting) || (at !== undefined && startedAt !== undefined))
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const { elapsed, stalled } = replyClock(performance.now(), seen.local, quiet, busy, stage, awaiting, at, startedAt)
  const verb = stage ? text.stage[stage] : awaiting === "permission" ? text.awaitingApproval : awaiting === "question" ? text.awaitingInput : stalled ? text.waiting : label
  return { verb, stalled, elapsed: elapsed !== undefined ? replyDuration(elapsed, i18n.language) : undefined }
}

export function DeviceReplyActivity({
  label,
  last,
  awaiting,
  detail,
  stage,
}: {
  label: string
  last?: Message
  awaiting?: "permission" | "question"
  detail?: string
  stage?: InputStage
}) {
  const message =
    !stage && last?.role === "assistant" && last.endedAt === undefined ? last : undefined
  const busy =
    message?.parts.some(
      (p) =>
        p.type === "tool_call" &&
        (p.status === "pending" || p.status === "in_progress")
    ) ?? false
  const { verb, stalled, elapsed } = useReplyClock({ at: message?.at, startedAt: message?.startedAt, id: message?.id, busy, awaiting, stage }, label)
  return (
    <div
      className={detail ? "dc-activity dc-activity-with-detail" : "dc-activity"}
      data-stalled={stalled || undefined}
      data-paused={awaiting ? "" : undefined}
      role="status"
      aria-live="off"
    >
      <span className="dc-activity-glyph" aria-hidden="true">
        {[0, 1, 2, 7, -1, 3, 6, 5, 4].map((step, i) => (
          <i
            key={i}
            style={
              step < 0
                ? { animation: "none", opacity: 0.07 }
                : { animationDelay: step * 108 + "ms" }
            }
          />
        ))}
      </span>
      <span className="dc-activity-status">
        <span className="dc-activity-verb" title={verb} aria-live="polite">
          {verb}
        </span>
        {elapsed && <span className="dc-activity-time">{elapsed}</span>}
      </span>
      {detail && <p className="dc-activity-detail">{detail}</p>}
    </div>
  )
}

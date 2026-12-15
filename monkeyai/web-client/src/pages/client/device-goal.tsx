import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import { Delete02Icon, Edit02Icon, PauseIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { goalDuration, goalEditConflict, goalObjective, goalStatus, type GoalAction, type SessionGoal } from "@/lib/device-goal"
import "./device-goal.css"

export type GoalControl = {
  available: boolean
  goal?: SessionGoal | null
  armed: boolean
  starting: boolean
  busy: boolean
  arm(text: string): void
  exit(): void
  action(action: Exclude<GoalAction, "create">, objective?: string): Promise<boolean>
}

export function GoalIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
    <circle cx="8" cy="8" r="5.6" /><circle cx="8" cy="8" r="2.5" /><path d="M8 8 13.5 2.5M10.5 2.5h3v3" />
  </svg>
}

export function GoalMessageLabel() {
  const { t } = useTranslation("goal")
  return <div className="dc-goal-label" role="note" aria-label={t("label")}><GoalIcon /><span>{t("label")}</span></div>
}

function GoalElapsed({ goal }: { goal: SessionGoal }) {
  const { t, i18n } = useTranslation("goal")
  const [seconds, setSeconds] = useState(goal.active_seconds)
  useEffect(() => {
    setSeconds(goal.active_seconds)
    if (goal.status !== "active") return
    const started = Date.now()
    const timer = setInterval(() => setSeconds(goal.active_seconds + Math.floor(Math.max(0, Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [goal.goal_id, goal.generation, goal.status, goal.active_seconds])
  return <span title={t("elapsed")}>{goalDuration(seconds, i18n.language)}</span>
}

function GoalUsage({ goal }: { goal: SessionGoal }) {
  const { t, i18n } = useTranslation("goal")
  const compact = useMemo(() => new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 }), [i18n.language])
  const status = goalStatus(goal)
  if (status !== "active" && status !== "waiting" && status !== "budget_limited" && status !== "complete") return null
  const budget = goal.effective_limits.token_budget
  if (budget == null && !goal.usage_uncertain) return status === "budget_limited" ? null : <GoalElapsed goal={goal} />
  const count = goal.usage.charged_tokens
  const label = goal.usage_uncertain ? count ? "tokensPartial" : "tokensUnknown" : "tokens"
  const title = t("tokenUsage") + ": " + t(label, { count }) + (budget == null ? "" : " / " + budget.toLocaleString(i18n.language))
  return <span title={title}>{budget == null ? t("tokensCompact", { value: compact.format(count) })
    : t("tokenBudget", { used: compact.format(count), budget: compact.format(budget) })}</span>
}

export function GoalPanel({ goal, disabled, busy, action }: {
  goal: SessionGoal
  disabled: boolean
  busy: boolean
  action: GoalControl["action"]
}) {
  const { t, i18n } = useTranslation("goal")
  const [edit, setEdit] = useState<{ text: string; original: string }>()
  const status = goalStatus(goal)
  if (!status) return null
  const stopping = status === "pausing" || status === "ending"
  const resumable = status === "paused" || status === "blocked" || status === "usage_limited"
  const locked = disabled || busy
  const reason = goal.wait?.reason || (goal.reason_code && /^[a-z_]+$/.test(goal.reason_code) && i18n.exists("goal:stopReasons." + goal.reason_code)
    ? t("stopReasons." + goal.reason_code)
    : goal.reason || (resumable || status === "budget_limited" ? t("stopReasons." + status) : undefined))
  const changed = edit && goalEditConflict(edit.original, edit.text, goal.objective)
  const { objective, tooLong } = goalObjective(edit?.text)
  const editing = goal.is_current && edit
  const canSave = editing && objective && !changed && !tooLong && !locked && !stopping
  async function save() {
    if (canSave && await action("edit", objective)) setEdit(undefined)
  }
  return <section className="dc-goal" data-goal-status={status} aria-label={t("label")} title={goal.objective} aria-busy={busy || undefined}>
    <div className="dc-goal-row">
      <GoalIcon />
      <span className="dc-goal-state" role="status" title={reason || goal.objective}
        aria-label={!editing && reason ? t("states." + status) + ": " + reason : undefined}>
        {editing ? t("edit") : t("states." + status)}
      </span>
      <div className="dc-goal-controls">
        {!editing && <GoalUsage goal={goal} />}
        {busy && <Spinner small />}
        {goal.is_current && <>
          <Button type="button" variant="ghost" size="icon-xs" disabled={locked || stopping || !!editing} aria-label={t("edit")} title={t("edit")}
            onClick={() => setEdit({ text: goal.objective, original: goal.objective })}><HugeiconsIcon icon={Edit02Icon} size={14} /></Button>
          {status === "active" || status === "waiting" ? <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t("pause")} title={t("pause")}
            onClick={() => void action("pause")}><HugeiconsIcon icon={PauseIcon} size={14} /></Button> : null}
          <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t("clear")} title={t("clearHint")}
            onClick={() => void action("clear")}><HugeiconsIcon icon={Delete02Icon} size={14} /></Button>
          {!editing && resumable && <Button type="button" variant="outline" size="xs" className="px-[3px]" disabled={locked}
            onClick={() => void action("resume")}>{t("resume")}</Button>}
        </>}
      </div>
    </div>
    {editing && <div className="dc-goal-edit">
      <Textarea aria-label={t("edit")} autoFocus rows={3} value={editing.text} disabled={locked || stopping}
        className="min-h-20 max-h-40 resize-none overflow-y-auto bg-background leading-relaxed text-foreground focus-visible:ring-2 focus-visible:ring-ring/25"
        aria-invalid={changed || tooLong || undefined}
        aria-describedby={changed || tooLong ? "goal-error-" + goal.goal_id : undefined}
        onChange={e => setEdit({ ...editing, text: e.target.value })}
        onKeyDown={e => {
          if (!e.nativeEvent.isComposing && e.key === "Escape") { e.preventDefault(); setEdit(undefined) }
        }} />
      {(changed || tooLong) && <p id={"goal-error-" + goal.goal_id} className="mt-1.5 text-xs text-destructive" role="alert">{t(changed ? "changed" : "tooLong")}</p>}
      <div className="mt-2 flex justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setEdit(undefined)}>{t("cancel")}</Button>
        <Button type="button" size="xs" disabled={!canSave} onClick={() => void save()}>{t("save")}</Button>
      </div>
    </div>}
  </section>
}

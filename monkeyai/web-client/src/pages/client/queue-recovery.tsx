import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useLocation } from "react-router-dom"
import { Button } from "@/components/ui/button"
import type { DeviceChannel } from "@/lib/device-connection"
import type { ScheduleRunRef } from "@/lib/schedule-chat"
import type { QueueState } from "@/lib/device-workspace"
import type { composerDrafts } from "./composer-drafts"
import { submissionIssue, supportsQuickDraft, type ResultReplies } from "./schedule-result-reply"

export const receiptLabels: Record<QueueState, string> = {
  pending: "submitting",
  accepted: "receiptAccepted",
  running: "status_running",
  completed: "receiptDone",
  failed: "receiptFailed",
  outcome_unknown: "pendingReceipt",
  not_found: "receiptMissing",
}
type Drafts = ReturnType<typeof composerDrafts>
type Row = ReturnType<Drafts["records"]>[number]

export function useRecoveryScope(scope: DeviceChannel["schedules"], changed: () => void) {
  const [scopeFailed, setScopeFailed] = useState<typeof scope>()
  const [attempt, retry] = useState(0)
  const redraw = useEffectEvent(changed)
  useEffect(() => {
    if (!scope) return
    let active = true
    setScopeFailed(undefined)
    void scope.ensureScope().then(() => {
      if (active) redraw()
    }, () => {
      if (active) setScopeFailed(scope)
    })
    return () => { active = false }
  }, [scope, attempt])
  return scope && scopeFailed === scope ? () => retry(n => n + 1) : undefined
}

export function QueueRecovery({
  drafts,
  replies,
  user,
  machine,
  channel,
  open,
  changed,
  submitting,
}: {
  drafts: Drafts
  replies: ResultReplies
  user: string
  machine: string
  channel?: DeviceChannel
  open: (id: string, run?: ScheduleRunRef) => void
  changed: () => void
  submitting?: string
}) {
  const { t } = useTranslation("schedule")
  const { key: route } = useLocation()
  const rows = drafts
    .records(user, machine)
    .filter(
      (r) => r.quick ? r.key !== replies.sending : !(r.session === submitting && r.entry.receiptState === "pending")
    )
    .map(row => ({ ...row, issue: submissionIssue(channel, user, machine, row.entry, row.quick),
      deleted: !!row.session && channel?.interactions.deleted(row.session) }))
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("")
  const live = useRef({ channel, route })
  useLayoutEffect(() => {
    live.current = { channel, route }
    return () => { live.current = { channel: undefined, route: "" } }
  }, [channel, route])
  const scope = rows.some(row => row.issue === "loading") ? channel?.schedules : undefined
  const retryScope = useRecoveryScope(scope, changed)
  const unresolved = rows.filter(
    (r) =>
      !r.issue && r.entry.pendingOperation &&
      !["completed", "failed"].includes(r.entry.receiptState || "")
  )
  async function check(row: Row) {
    const id = row.entry.pendingOperation
    if (!channel || !id || channel !== live.current.channel) throw new Error(t("checkReplyFailed"))
    try { return await replies.check(channel, row.key, row.session, id) }
    catch { throw new Error(t("checkReplyFailed")) }
  }
  const fingerprint = JSON.stringify(
    unresolved.map((r) => r.entry.pendingOperation)
  )
  const refresh = useRef(async () => {})
  refresh.current = async () => {
    let failed = false
    for (const row of unresolved) {
      if (live.current.channel !== channel) return
      try { await check(row) } catch { failed = true }
    }
    if (failed) throw new Error(t("checkReplyFailed"))
  }
  useEffect(() => {
    if (!channel) return
    let active = true
    setError("")
    void refresh.current().catch((e) => {
      if (active) setError(String(e.message || e))
    })
    return () => {
      active = false
    }
  }, [channel, fingerprint])
  async function perform(fn: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  function available(row: Row) {
    const entry = drafts.read(row.key)
    return channel === live.current.channel && route === live.current.route &&
      entry.invalidRecovery === row.entry.invalidRecovery && entry.pendingOperation === row.entry.pendingOperation &&
      !submissionIssue(channel, user, machine, entry, row.quick)
  }
  function canVisit(row: Row) {
    return !!channel && !channel.connectionSignal?.aborted && (!row.session || !channel.interactions.deleted(row.session)) && available(row)
  }
  async function restore(row: Row) {
    const { pendingScheduleRun, pendingOperation } = row.entry
    if (!channel?.canWrite || !pendingOperation || !canVisit(row) ||
      ((row.quick || pendingScheduleRun) && !supportsQuickDraft(channel, pendingScheduleRun))) return
    if (row.quick) {
      const issue = replies.restore(channel, row.session, pendingScheduleRun, pendingOperation)
      if (issue) throw new Error(t(issue))
      open(row.session, pendingScheduleRun)
      return
    }
    const state = await check(row)
    if (!canVisit(row) || !channel.canWrite || (pendingScheduleRun && !channel.schedules?.options.runFollowUp)) return
    if (state !== "failed" && state !== "not_found") return
    const issue = drafts.restore(row.key, pendingOperation, channel.schedules?.scope[2])
    if (issue) throw new Error(t(issue))
    changed()
    open(row.session, pendingScheduleRun)
  }
  if (!rows.length) return null
  return (
    <div className="shrink-0 border-b border-border/60 px-4 text-xs text-muted-foreground sm:px-6">
      <details>
        <summary className="w-fit cursor-pointer rounded-sm py-2 font-medium hover:text-foreground focus-visible:outline-ring">
          {t("submissionRecords", { count: rows.length })}
        </summary>
        <div className="max-h-[32vh] space-y-1 overflow-y-auto pb-2">
          {rows.map((row) => (
            <div
              key={row.key}
              className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 [overflow-wrap:anywhere]"
            >
              <span>{t(!row.session ? "replyNewChat" : row.entry.pendingScheduleRun ? "runFollowUp" : "chatMessage")}</span>
              <span role="status">{t((!row.issue && row.entry.invalidRecovery) || (row.issue === "loading" && retryScope) ? "checkReplyFailed" : row.issue ??
                (row.quick && row.entry.receiptState === "completed" ? "replyCreated" : receiptLabels[row.entry.receiptState || "outcome_unknown"]))}</span>
              {!row.issue && row.quick && <bdi className="line-clamp-2 w-full [overflow-wrap:anywhere]">{row.entry.pending}</bdi>}
              {!row.issue && row.deleted && <span role="status">{t("session_unavailable")}</span>}
              {!row.issue && !row.deleted && !row.entry.invalidRecovery && row.session && <Button
                variant="link"
                size="sm"
                className="h-auto min-h-8 max-w-full whitespace-normal"
                disabled={!channel || busy}
                onClick={() => { if (canVisit(row)) open(row.session, row.entry.pendingScheduleRun) }}
              >
                {t("view")}
              </Button>}
              {!row.issue && !row.deleted && (row.entry.receiptState === "failed" ||
                (row.quick ? row.entry.receiptState === "completed" : row.entry.receiptState === "not_found")) && <Button
                variant="link"
                size="sm"
                className="h-auto min-h-8 max-w-full whitespace-normal"
                disabled={!channel?.canWrite || busy || !row.entry.pendingOperation ||
                  ((row.quick || !!row.entry.pendingScheduleRun) && !supportsQuickDraft(channel, row.entry.pendingScheduleRun))}
                onClick={() => void perform(() => restore(row))}
              >
                {t("restoreDraft")}
              </Button>}
              {!row.issue && ((!row.quick && !row.entry.pendingScheduleRun) ||
                !["pending", "accepted", "running"].includes(row.entry.receiptState ?? "")) && <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-8 max-w-full whitespace-normal"
                disabled={busy}
                onClick={() => {
                  if (!available(row)) return
                  if (row.quick) replies.forget(row.key)
                  else drafts.settle(row.key, true)
                  changed()
                }}
              >
                {t("forgetReceipt")}
              </Button>}
            </div>
          ))}
        </div>
      </details>
      {retryScope && <Button variant="link" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal px-0 text-xs"
        onClick={retryScope}>{t("retry")}</Button>}
      {!!unresolved.length && (
        <Button
          variant="link"
          size="sm"
          className="h-auto px-0 py-1 text-xs"
          disabled={!channel || busy}
          onClick={() => void perform(refresh.current)}
        >
          {t(busy ? "loading" : "checkToggle")}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

import { useEffect, useEffectEvent, useState } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
import type { QueueState } from "@/lib/device-workspace"
import { receiptAction, type composerDrafts } from "./composer-drafts"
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

export function useQueueRecovery({
  drafts, replies, user, machine, channel, changed, submitting,
}: {
  drafts: Drafts
  replies: ResultReplies
  user: string
  machine: string
  channel?: DeviceChannel
  changed: () => void
  submitting?: string
}) {
  const rows = drafts.records(user, machine).filter(r =>
    r.quick ? r.key !== replies.sending : !(r.session === submitting && r.entry.receiptState === "pending")
  ).map(row => ({ ...row, issue: submissionIssue(channel, user, machine, row.entry, row.quick) }))
  useRecoveryScope(rows.some(row => row.issue === "loading") ? channel?.schedules : undefined, changed)
  const recoverable = rows.filter(row => !row.issue && receiptAction(row) === "restore")
  const recoveryIds = JSON.stringify(recoverable.map(row => row.entry.pendingOperation))
  const recover = useEffectEvent((ch: DeviceChannel) => {
    for (const { key, session, entry } of recoverable) {
      if (!entry.pendingOperation || ch.interactions.deleted(session) ||
        (entry.pendingScheduleRun && !supportsQuickDraft(ch, entry.pendingScheduleRun))) continue
      if (!drafts.restore(key, entry.pendingOperation, ch.schedules?.scope[2])) changed()
    }
  })
  useEffect(() => {
    if (channel?.canWrite && !channel.connectionSignal?.aborted) recover(channel)
  }, [channel, recoveryIds])
  const unresolved = rows.filter(row => !row.issue && receiptAction(row) === "check")
  const fingerprint = JSON.stringify(unresolved.map(row => row.entry.pendingOperation))
  const reconcile = useEffectEvent((ch: DeviceChannel) => replies.watchReceipts(ch, unresolved, document))
  useEffect(() => {
    if (channel) return reconcile(channel)
  }, [channel, fingerprint])
}

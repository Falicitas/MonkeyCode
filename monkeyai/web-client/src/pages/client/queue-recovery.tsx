import { useEffect, useEffectEvent, useState } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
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
  // 不再有全局恢复按钮，明确失败或查无记录时只回填空草稿，不重发。
  const recoverable = rows.filter(({ quick, issue, entry }) => !quick && !issue && entry.pendingOperation &&
    (entry.receiptState === "failed" || entry.receiptState === "not_found"))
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
  const unresolved = rows.filter(({ issue, entry }) => !issue && entry.pendingOperation &&
    entry.receiptState !== "completed" && entry.receiptState !== "failed")
  const fingerprint = JSON.stringify(unresolved.map(row => row.entry.pendingOperation))
  const reconcile = useEffectEvent(async (ch: DeviceChannel, active: () => boolean) => {
    for (const { key, session, entry } of unresolved) {
      if (!active() || ch.connectionSignal?.aborted) return
      if (!entry.pendingOperation) continue
      try {
        await replies.check(ch, key, session, entry.pendingOperation)
      } catch {
        // 核对失败保留原记录，重连时再查，不自动重发。
      }
    }
  })
  useEffect(() => {
    if (!channel) return
    let active = true
    void reconcile(channel, () => active)
    return () => { active = false }
  }, [channel, fingerprint])
}

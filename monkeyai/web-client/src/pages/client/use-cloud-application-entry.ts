import { useEffect, useState, useSyncExternalStore } from "react"
import { cloudApplicationKey, cloudEntryPolicy, readCloudEntry, type CloudEntryStatus } from "@/lib/workspace-cloud"

function subscribeStorage(notify: () => void) {
  window.addEventListener("storage", notify)
  return () => window.removeEventListener("storage", notify)
}

export function useCloudApplicationEntry(user: string, token: string | undefined, firstCloud: boolean, revision: number) {
  const hasPending = useSyncExternalStore(subscribeStorage, () => {
    try { return localStorage.getItem(cloudApplicationKey(user)) !== null } catch { return false }
  })
  const inspectHosts = firstCloud && !hasPending
  const [result, setResult] = useState<{
    user: string; token: string; inspectHosts: boolean; revision: number; status: CloudEntryStatus
  } | null>(null)
  useEffect(() => {
    if (!token) return
    const controller = new AbortController()
    let active = true
    // 引导读不到时退回原流程，不让可选的配置探测一直卡住申请。
    const timer = window.setTimeout(() => controller.abort(), 5000)
    void readCloudEntry(token, inspectHosts, controller.signal).catch(() => "unknown" as const).then(status => {
      window.clearTimeout(timer)
      if (active) setResult({ user, token, inspectHosts, revision, status })
    })
    return () => { active = false; window.clearTimeout(timer); controller.abort() }
  }, [user, token, inspectHosts, revision])
  const current = result && result.user === user && result.token === token && result.inspectHosts === inspectHosts && result.revision === revision
  const status = !token ? "unknown" : current ? result.status : "checking"
  return cloudEntryPolicy(status, hasPending)
}

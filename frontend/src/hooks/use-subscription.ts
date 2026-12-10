import { useCallback, useEffect, useRef, useState } from "react"
import { Api, type DomainSubscriptionResp } from "@/api/Api"

export function useSubscription(userId: string | undefined) {
  const [result, setResult] = useState<{ userId: string; data: DomainSubscriptionResp | null } | null>(null)
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)

  const reloadSubscription = useCallback(async (showLoading = true) => {
    if (!userId) return
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    if (showLoading) setLoading(true)
    let data: DomainSubscriptionResp | null = null
    try {
      const response = await new Api().api.v1UsersSubscriptionList({ signal: controller.signal })
      if (response.data?.code === 0) data = response.data.data ?? null
    } catch {
      // An unknown plan must not be treated as a free plan.
    } finally {
      if (!controller.signal.aborted) {
        setResult({ userId, data })
        setLoading(false)
      }
    }
  }, [userId])

  useEffect(() => {
    if (!userId) {
      setResult(null)
      setLoading(false)
      return
    }
    void reloadSubscription()
    const timer = window.setInterval(() => void reloadSubscription(false), 30_000)
    return () => {
      window.clearInterval(timer)
      pending.current?.abort()
    }
  }, [reloadSubscription, userId])

  return {
    subscription: result && result.userId === userId ? result.data : null,
    loadingSubscription: Boolean(userId) && (loading || result?.userId !== userId),
    reloadSubscription,
  }
}

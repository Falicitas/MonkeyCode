import { useCallback, useEffect, useRef, useState } from 'react'
import {
  defaultBillingFilters, entriesIssue, fetchEntries, forgetCreditHistory, lastCreditHistory, pageCount, rememberCreditHistory,
  type BillingFilters, type EntriesIssue, type EntriesPage,
} from '@/lib/credit-history'

export function useCreditHistory(user: string, accessIssue: 'unauthorized' | 'forbidden' | null) {
  const [filters, updateFilters] = useState(defaultBillingFilters)
  const [page, updatePage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [view, setView] = useState<{ data: EntriesPage; page: number; filters: BillingFilters } | null>(() => {
    const data = !accessIssue && lastCreditHistory(user)
    return data ? { data, page: 1, filters } : null
  })
  const [issue, setIssue] = useState<EntriesIssue | null>(null)
  const [loading, setLoading] = useState(true)
  const revision = useRef(0)
  const [stale, setStale] = useState(false)

  const invalidate = useCallback(() => { revision.current++; setStale(true) }, [])
  const beginChange = useCallback(() => {
    setIssue(null); setStale(false); setLoading(true)
  }, [])
  const setFilters = useCallback((patch: Partial<BillingFilters>) => {
    beginChange(); updateFilters(prev => ({ ...prev, ...patch })); updatePage(1)
  }, [beginChange])
  const setPage = useCallback((next: number) => { beginChange(); updatePage(next) }, [beginChange])
  const reload = () => setAttempt(n => n + 1)
  const refresh = () => { if (page === 1) reload(); else setPage(1) }

  useEffect(() => {
    if (accessIssue) { forgetCreditHistory(); setView(null); setIssue(accessIssue); setLoading(false); return }
    const controller = new AbortController()
    const atStart = revision.current
    const now = new Date()
    setLoading(true); setIssue(null)
    void fetchEntries(user, filters, page, controller.signal, now).then(data => {
      if (controller.signal.aborted) return
      const last = pageCount(data.total)
      if (page > last) { setPage(last); return }
      rememberCreditHistory(user, filters, page, data, now)
      setView({ data, page, filters }); setStale(revision.current !== atStart); setLoading(false)
    }).catch(err => {
      if (controller.signal.aborted) return
      const reason = entriesIssue(err)
      if (reason === 'unauthorized' || reason === 'forbidden' || reason === 'entriesUnsupported') forgetCreditHistory()
      // 同一查询暂时失败可以保留旧结果；不能把上一页或上个筛选的结果当成本次结果。
      setView(prev => (reason === 'unavailable' || reason === 'invalid_response') &&
        prev?.filters === filters && prev.page === page ? prev : null)
      setIssue(reason); setLoading(false)
    })
    return () => controller.abort()
  }, [user, filters, page, attempt, setPage, accessIssue])
  return { entries: accessIssue ? null : view?.data ?? null, issue: accessIssue ?? issue, loading: !accessIssue && loading,
    stale, filters, page: view?.page ?? page, setFilters, setPage, invalidate, refresh, reload }
}

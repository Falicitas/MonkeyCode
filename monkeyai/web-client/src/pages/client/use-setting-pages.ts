import { useCallback, useMemo } from "react"
import { resourceFirstPages, type FirstPage } from "@/lib/resource-first-pages"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import { connectorClient, WorkspaceAuthError } from "@/lib/workspace-connectors"
import { expertClient, type CatalogItem } from "@/lib/workspace-experts"
import { ruleClient } from "@/lib/workspace-rules"
import { useExpertRead } from "./expert-preview"

// 预读只取第 1 页。实际进入分区再续读剩余页，预读和切换分区共用一个在途请求。
export function useSettingPages(user?: string) {
  const grant = user ? restoreDeviceGrant(user) : null
  const token = grant?.token,
    expiresAt = grant?.expiresAt
  return useMemo(() => {
    if (!user || !token || !expiresAt) return
    const cache = resourceFirstPages(user, { token, expiresAt })
    const getToken = () => (restoreDeviceGrant(user)?.token === token ? token : undefined)
    const experts = expertClient(getToken, user),
      rules = ruleClient(getToken, user),
      connectors = connectorClient(getToken)
    function page<T>(
      slot: {
        peek(): T[] | undefined
        read(load: (signal: AbortSignal, options: FirstPage<T>) => Promise<T[]>, firstOnly: boolean): Promise<T[]>
      },
      load: (signal: AbortSignal, options: FirstPage<T>) => Promise<T[]>
    ) {
      return {
        peek: slot.peek,
        preload: () => slot.read(load, true),
        read: async (signal: AbortSignal) => {
          signal.throwIfAborted()
          const items = await slot.read(load, false)
          signal.throwIfAborted()
          if (!getToken()) throw new WorkspaceAuthError("工作台授权已变化。")
          return items
        },
      }
    }
    return {
      connector: page(cache.for("connector"), connectors.catalog),
      rule: page(cache.for("rule"), rules.catalog),
      expert: page<CatalogItem>(cache.for("expert"), (signal, options) =>
        experts.catalog("experts", signal, false, false, options)
      ),
      invalidate: cache.invalidate,
    }
  }, [user, token, expiresAt])
}
export function useSettingCatalog<T>(
  user: string,
  kind: "expert" | "rule",
  fallback: (signal: AbortSignal) => Promise<T[]>
) {
  const pages = useSettingPages(user)
  const page = pages?.[kind]
  const load = useCallback(
    (signal: AbortSignal) => (page ? (page.read(signal) as Promise<T[]>) : fallback(signal)),
    [page, fallback]
  )
  const state = useExpertRead(load, true, page?.peek() as T[] | undefined)
  return {
    ...state,
    reload: () => {
      pages?.invalidate(kind)
      state.reload()
    },
  }
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { anchorRequest, extendRange, scheduleViewport } from "@/lib/schedule-anchor"
import type { ScheduleJump } from "@/lib/schedule-chat"
import { readHistoryRange, type HistoryRange, type HistoryScope, type Message } from "@/lib/device-workspace"
import { atChatBottom, revealRunMessage, type chatBottomAnchor } from "./device-chat-scroll"

type Scope = HistoryScope & { request: ReturnType<typeof anchorRequest> }
type Action = "jump" | "older" | "newer"
type Snapshot = { scope: Scope; id: string; range?: HistoryRange; action?: Action; failed?: boolean }

export function useScheduleJump({ jump, reader, ready, directId, messages, older, timeline, bottom, setAway, remember }: {
  jump?: ScheduleJump
  reader: HistoryScope | null
  ready: boolean
  directId?: string
  messages: Message[]
  older: string | null
  timeline: RefObject<HTMLDivElement | null>
  bottom: ReturnType<typeof chatBottomAnchor>
  setAway: (value: boolean) => void
  remember: () => void
}) {
  const { t } = useTranslation("schedule")
  const { showToast } = useAppToast()
  const key = jump?.key
  const scope = useMemo(() => reader && key ? { ...reader, request: anchorRequest() } : undefined, [reader, key])
  const [state, setState] = useState<Snapshot>()
  const current = state && state.scope === scope ? state : undefined
  const range = current?.range
  const view = useMemo(() => range && scheduleViewport(range, { messages, older }), [range, messages, older])
  const [position, setPosition] = useState<{ scope: Scope; found: boolean }>()
  const positioned = !!scope && position?.scope === scope
  const [waitForInput, setWaitForInput] = useState(false)
  const returning = useRef<"sent" | "latest">(undefined)
  const previousDirect = useRef(directId)
  const dismissed = useRef<Scope>(undefined)

  // 直发会在实时末页回显；排队和后台通知不应把正在阅读旧轮次的人带走。
  useLayoutEffect(() => {
    const previous = previousDirect.current
    previousDirect.current = directId
    if (!scope || !directId || directId === previous) return
    dismissed.current = scope
    if (current) {
      returning.current = "sent"
      setState(undefined)
    } else if (timeline.current) {
      bottom.jump(timeline.current)
      setAway(false)
    }
  }, [directId, scope, current, timeline, bottom, setAway])

  useEffect(() => {
    if (!ready || !scope || dismissed.current === scope) return
    const target = scope.request(jump?.run, messages)
    if (!target) return
    if (target.kind === "missing") {
      showToast({ title: t("noRunMessage"), description: target.detail && t(target.detail) })
      return
    }
    setWaitForInput(true)
    setState({ scope, id: target.id, action: target.kind === "jump" ? "jump" : undefined })
  }, [ready, scope, jump?.run, messages, showToast, t])

  useLayoutEffect(() => {
    if (!current?.action || current.failed) return
    const { action, scope, id, range } = current
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      let next: HistoryRange
      if (action === "jump") {
        next = await readHistoryRange(scope.channel, scope.session, { messageId: id }, signal)
      } else {
        const cursor = range?.[action]
        if (!cursor || !range) return
        const page = await readHistoryRange(scope.channel, scope.session, { cursor, direction: action }, signal)
        next = extendRange(range, page, action)
      }
      if (signal.aborted) return
      if (action === "older") remember()
      setState(previous => previous === current ? { scope, id, range: next } : previous)
    }
    void load().catch(() => {
      if (!signal.aborted) setState(previous => previous === current ? { ...current, failed: true } : previous)
    })
    return () => controller.abort()
  }, [current, remember])

  useLayoutEffect(() => {
    const el = timeline.current
    if (!el) return
    if (returning.current && !current) {
      if (returning.current === "latest") bottom.latest(el)
      else bottom.jump(el)
      returning.current = undefined
      setAway(!atChatBottom(el))
      return
    }
    if (!ready || !current || current.action || positioned || dismissed.current === current.scope) return
    // 等消息列布局和首屏贴底完成，只响应本次导航，不追随轮询或历史刷新。
    bottom.release()
    return revealRunMessage(el, current.id, found => {
      setPosition({ scope: current.scope, found })
      if (!found) showToast({ title: t("noRunMessage") })
      setAway(!!view?.detached || !atChatBottom(el))
    })
  }, [current, ready, timeline, bottom, setAway, view?.detached, positioned, showToast, t])

  const page = useCallback((action: "older" | "newer") => {
    if (!current?.action && current?.range?.[action]) {
      setState(previous => previous === current ? { ...current, action } : previous)
    }
  }, [current])
  function latest() {
    dismissed.current = scope
    if (!current) return false
    returning.current = "latest"
    setState(undefined)
    setWaitForInput(false)
    return true
  }
  return {
    view, page, latest, older: range?.older, newer: view?.detached && range?.newer,
    waiting: !!current && waitForInput, resume: () => setWaitForInput(false), positioned,
    // 找不到消息也要解除翻页等待，但不能据此判定用户已经看到这轮结果。
    found: !!current && positioned && position.found && current.id === jump?.run?.anchor,
    loading: !current?.failed && current?.action, failed: current?.failed && current.action,
    retry: () => { if (current?.failed) setState({ ...current, failed: false }) },
  }
}

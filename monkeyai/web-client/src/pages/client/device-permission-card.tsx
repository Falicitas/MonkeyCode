import { useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { FlashIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { friendlyError } from "@/lib/device-chat-errors"
import type { PendingPermission } from "@/lib/device-interactions"
import { DevicePermissionDetails } from "./device-permission-details"
import "./device-permission-card.css"

interface PermissionCardProps {
  readonly ask: PendingPermission
  readonly cwd: string
  readonly onTrust?: () => Promise<void>
}

export function DevicePermissionCard({
  ask,
  cwd,
  onTrust,
}: PermissionCardProps) {
  const { t, i18n } = useTranslation("schedule")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const submitting = useRef(false)
  const permission = ask.permission
  const attempted = ask.attemptedOption()
  const canTrust = !!onTrust && ask.canTrust()
  const card = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const actions = useRef<HTMLDivElement>(null)
  const trust = useRef<HTMLButtonElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const [fits, setFits] = useState(false)
  const inline = canTrust && fits
  const hint = t("approval.trustConversationHint")

  // 会话列宽还取决于侧栏和文件面板。用实际字号、按钮和间距判断，换行时不替换按钮节点。
  useLayoutEffect(() => {
    const panel = card.current, body = content.current, group = actions.current, button = trust.current, caption = label.current
    if (!canTrust || !panel || !body || !group || !button || !caption) return
    const options = Array.from(group.children) as HTMLElement[]
    const px = (value: string) => parseFloat(value) || 0
    const measure = () => {
      if (!panel.clientWidth) return
      const style = getComputedStyle(button)
      const insets = getComputedStyle(body)
      const width = options.reduce((sum, el) => sum + el.offsetWidth, 0) + Math.max(0, options.length - 1) * px(getComputedStyle(group).columnGap)
      const trustWidth = caption.offsetWidth + px(style.paddingLeft) + px(style.paddingRight) + 2 * Math.max(1, px(style.borderTopWidth))
      const padding = px(insets.paddingLeft) + px(insets.paddingRight)
      setFits(panel.clientWidth >= Math.ceil(width + trustWidth + padding + px(getComputedStyle(panel).columnGap)))
    }
    measure()
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure)
    for (const el of [panel, body, caption, ...options]) observer?.observe(el)
    window.addEventListener("resize", measure)
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure) }
  }, [canTrust, permission, i18n.language])

  async function submit(action: () => Promise<void>) {
    if (submitting.current || !card.current?.isConnected) return
    submitting.current = true
    setPending(true)
    setError("")
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : "failedWrite")
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  if (!permission)
    return (
      <div data-interaction="approval" className="min-w-0 rounded-lg border p-3 sm:me-12">
        <div className="text-sm font-medium">{t("approval.permissionTitle")}</div>
        {ask.error ? (
          <div role="alert" className="mt-2 text-sm text-destructive">
            {friendlyError(ask.error)}
            <Button type="button" variant="link" size="xs" onClick={ask.load}>
              {t("retry")}
            </Button>
          </div>
        ) : (
          <div role="status" className="mt-2 flex items-center gap-2 text-sm">
            <Spinner />
            {t("loading")}
          </div>
        )}
      </div>
    )
  return (
    <div
      ref={card}
      data-interaction="approval"
      data-permission-layout={inline ? "inline" : "stacked"}
      aria-busy={pending}
      className={"grid min-w-0 gap-x-6 overflow-hidden rounded-xl border bg-card sm:me-12 " +
        (inline ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,1fr)]")}
    >
      <div ref={content} className="col-span-full flex min-w-0 flex-col gap-3 p-4 pb-3">
        <DevicePermissionDetails call={permission.toolCall} cwd={cwd} />
      </div>
      <div ref={actions} className={"permission-actions mb-4 flex min-w-0 flex-wrap items-center gap-2 " + (inline ? "ms-4" : "mx-4")}>
        {permission.options
          .filter((o) => o.kind !== "allow_always")
          .map((o) => (
            <Button
              key={o.optionId}
              type="button"
              className="h-auto min-h-9 min-w-20 max-w-full whitespace-normal rounded-[8px] px-4 py-2 [overflow-wrap:anywhere]"
              variant={o.kind.startsWith("reject") ? "outline" : "default"}
              disabled={pending || (!!attempted && attempted !== o.optionId)}
              onClick={() => void submit(() => ask.select(o.optionId))}
            >
              {attempted === o.optionId && !pending && t("approval.retryDecision") + " · "}
              {o.kind === "allow_once" ? t("approval.allow") : o.kind === "reject_once" ? t("approval.reject") : o.name}
            </Button>
          ))}
      </div>
      {canTrust && onTrust && <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={trust}
                type="button"
                aria-description={hint}
                variant={inline ? "outline" : "ghost"}
                className={"permission-trust px-3 shadow-none focus-visible:ring-inset " + (inline
                  ? "col-start-2 row-start-2 mb-4 me-4 h-9 rounded-[8px]"
                  : "h-auto min-h-11 w-full rounded-none border-0 border-t border-border bg-muted/50 py-2")}
                disabled={pending}
                onClick={() => { if (trust.current?.isConnected && ask.canTrust()) void submit(onTrust) }}
              />
            }
          >
            <span ref={label} className="inline-flex w-max max-w-full items-center gap-2 whitespace-normal [overflow-wrap:anywhere]">
              <HugeiconsIcon icon={FlashIcon} className="size-3.5 shrink-0" size={14} strokeWidth={1.6} aria-hidden="true" />
              {t("approval.trustConversation")}
            </span>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align={inline ? "end" : "center"}
            sideOffset={8}
            className="permission-trust-tooltip max-w-[min(280px,calc(100vw-32px))] whitespace-normal leading-relaxed"
          >
            {hint}
          </TooltipContent>
      </Tooltip>}
      {pending && (
        <p role="status" className="col-span-full mx-4 mb-4 text-sm text-muted-foreground">
          {t("approval.permissionSubmitting")}
        </p>
      )}
      {error && (
        <p role="alert" dir="auto" className="col-span-full mx-4 mb-4 select-text text-sm text-destructive [overflow-wrap:anywhere]">
          {attempted || error === "failedWrite" ? t("failedWrite") : friendlyError(error)}
        </p>
      )}
    </div>
  )
}

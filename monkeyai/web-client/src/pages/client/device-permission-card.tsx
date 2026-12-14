import { useRef, useState } from "react"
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
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const submitting = useRef(false)
  const permission = ask.permission

  async function submit(action: () => Promise<void>) {
    if (submitting.current) return
    submitting.current = true
    setPending(true)
    setError("")
    try {
      await action()
    } catch (e) {
      setError(
        friendlyError(e instanceof Error ? e.message : "提交失败，请重试。")
      )
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  if (!permission)
    return (
      <div data-interaction="approval" className="mr-12 rounded-lg border p-3">
        <div className="text-sm font-medium">需要允许此操作</div>
        {ask.error ? (
          <div role="alert" className="mt-2 text-sm text-destructive">
            {friendlyError(ask.error)}
            <Button variant="link" size="xs" onClick={ask.load}>
              重试
            </Button>
          </div>
        ) : (
          <div role="status" className="mt-2 flex items-center gap-2 text-sm">
            <Spinner />
            正在加载…
          </div>
        )}
      </div>
    )
  return (
    <div
      data-interaction="approval"
      aria-busy={pending}
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 sm:mr-12"
    >
      <DevicePermissionDetails call={permission.toolCall} cwd={cwd} />
      <div className="permission-actions flex flex-wrap items-center gap-2">
        {permission.options
          .filter((o) => o.kind !== "allow_always")
          .map((o) => (
            <Button
              key={o.optionId}
              type="button"
              className="min-w-20 rounded-[8px] px-4"
              variant={o.kind.startsWith("reject") ? "outline" : "default"}
              disabled={pending}
              onClick={() => void submit(() => ask.select(o.optionId))}
            >
              {o.kind === "allow_once"
                ? "允许这次"
                : o.kind === "reject_once"
                  ? "拒绝"
                  : o.name}
            </Button>
          ))}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="outline"
                className="ml-auto rounded-[8px] px-4"
                disabled={pending || !onTrust}
                onClick={onTrust ? () => void submit(onTrust) : undefined}
              />
            }
          >
            <HugeiconsIcon
              icon={FlashIcon}
              className="size-3.5"
              size={14}
              strokeWidth={1.6}
              aria-hidden="true"
            />
            完全信任此对话
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align="end"
            sideOffset={8}
            className="permission-trust-tooltip max-w-[min(280px,calc(100vw-32px))] whitespace-normal leading-relaxed"
          >
            允许 AI 在此对话中自动修改文件、运行命令，无需每次确认。
          </TooltipContent>
        </Tooltip>
      </div>
      {pending && (
        <p role="status" className="text-sm text-muted-foreground">
          正在提交…
        </p>
      )}
      {error && (
        <p role="alert" className="select-text break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

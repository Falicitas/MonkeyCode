import { useCallback, useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldLabel, FieldError } from "@/components/ui/field"
import {
  Dialog,
  DialogHeader,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { ConnectorFieldError, ConnectorRefreshRequired, WorkspaceAuthError } from "@/lib/workspace-connectors"
import { title } from "@/lib/workspace-experts"
import { hasRuleContent, type Rule, type RuleClient, type RuleDetail } from "@/lib/workspace-rules"
import { LoadState, useExpertRead } from "./expert-preview"
import { ReviewTicket } from "./connector-sharing-dialog"

type Props = {
  client: RuleClient
  item?: Rule
  view?: boolean
  removing?: boolean
  approval: boolean
  onClose: (changed?: boolean) => void
  onAuth: (error: WorkspaceAuthError) => void
  onSuccess: (message: string, created: boolean) => void
}
export function RuleEditor(props: Props) {
  const { item, view, client, onClose } = props
  const id = item?.id
  const state = useExpertRead(
    useCallback((signal: AbortSignal) => client.edit(id!, signal), [client, id]),
    !!id && !view
  )
  if (item && view)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <DialogContent
          data-workspace-settings=""
          closeLabel="关闭"
          className="flex w-[calc(100%-4rem)] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        >
          <DialogHeader className="px-6 pb-4 pt-6 pe-12">
            <DialogTitle className="[overflow-wrap:anywhere]">{title(item)}</DialogTitle>
            <DialogDescription className="sr-only">规则内容</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-auto overscroll-contain whitespace-pre-wrap px-6 pb-5 pt-1 text-sm leading-relaxed select-text [overflow-wrap:anywhere]">
            {item.content}
          </div>
          <DialogFooter className="shrink-0 border-t px-6 py-4">
            <Button type="button" variant="outline" onClick={() => onClose()}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  if (id && (!state.value || state.loading))
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <DialogContent data-workspace-settings="" closeLabel="关闭">
          <DialogHeader>
            <DialogTitle>{props.removing ? "删除规则" : "编辑规则"}</DialogTitle>
            <DialogDescription className="sr-only">核对规则版本</DialogDescription>
          </DialogHeader>
          {state.error instanceof WorkspaceAuthError ? (
            <Button onClick={() => props.onAuth(state.error as WorkspaceAuthError)}>重新授权工作台</Button>
          ) : (
            <LoadState {...state} />
          )}
        </DialogContent>
      </Dialog>
    )
  return <Form {...props} before={state.value} />
}
function Form({ client, removing, approval, before, onClose, onAuth, onSuccess }: Props & { before?: RuleDetail }) {
  const [name, setName] = useState(before?.form.name ?? ""),
    [content, setContent] = useState(before?.form.content ?? "")
  const id = useId(),
    input = useRef<HTMLInputElement>(null),
    body = useRef<HTMLTextAreaElement>(null),
    cancel = useRef<HTMLButtonElement>(null)
  const [issues, setIssues] = useState<{ name?: string; content?: string; message?: string; unknown?: boolean }>({})
  const [busy, setBusy] = useState(false),
    flight = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      flight.current?.abort()
      flight.current = null
    },
    []
  )
  async function save() {
    if (flight.current || issues.unknown) return
    if (!removing && (!name.trim() || !hasRuleContent(content))) {
      setIssues({
        name: name.trim() ? undefined : "请填写名称。",
        content: hasRuleContent(content) ? undefined : "请填写规则内容。",
      })
      ;(name.trim() ? body : input).current?.focus()
      return
    }
    const controller = new AbortController()
    flight.current = controller
    setBusy(true)
    setIssues({})
    const timer = window.setTimeout(() => controller.abort(), 30000)
    try {
      if (removing && before) {
        await client.remove(before, controller.signal)
        if (flight.current === controller) onSuccess("规则已删除", false)
      } else if (!removing) {
        const result = await client.save({ name, content }, controller.signal, before)
        if (flight.current === controller) onSuccess(result.pending ? "规则已提交审核" : "规则已保存", !before)
      }
    } catch (err) {
      if (flight.current !== controller) return
      if (err instanceof WorkspaceAuthError) {
        onAuth(err)
        return
      }
      if (err instanceof ConnectorFieldError) {
        setIssues({ [err.field]: err.message })
        requestAnimationFrame(() => (err.field === "name" ? input : body).current?.focus())
        return
      }
      const unknown = controller.signal.aborted || err instanceof ConnectorRefreshRequired
      setIssues({
        unknown,
        message: controller.signal.aborted
          ? "操作超时，结果未确认。请先核对「我创建的」。"
          : err instanceof Error
            ? err.message
            : "操作未完成。",
      })
    } finally {
      window.clearTimeout(timer)
      if (flight.current === controller) {
        flight.current = null
        setBusy(false)
      }
    }
  }
  const close = () => {
    if (!flight.current) onClose(!!issues.unknown)
  }
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (flight.current) details.cancel()
        else close()
      }}
    >
      <DialogContent
        data-workspace-settings=""
        className="flex min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
        closeLabel="关闭"
        initialFocus={removing ? cancel : input}
        showCloseButton={!busy}
      >
        <DialogHeader className="shrink-0 px-6 pb-4 pt-6 pe-12">
          <DialogTitle className="[overflow-wrap:anywhere]">
            {removing ? "删除“" + before?.publishedName + "”？" : before ? "编辑规则" : "新建规则"}
          </DialogTitle>
          <DialogDescription className={removing ? undefined : "sr-only"}>
            {removing ? "删除后，使用或接收共享的用户将无法继续使用。" : "填写规则名称和内容。"}
          </DialogDescription>
          {!removing && approval && <p className="text-xs text-muted-foreground">保存后需要管理员审核。</p>}
        </DialogHeader>
        {!removing && (
          <form
            id={id}
            noValidate
            className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6 pb-5 pt-1"
            onSubmit={(event) => {
              event.preventDefault()
              event.stopPropagation()
              void save()
            }}
          >
            {before?.approval && (
              <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
                <p>
                  {before.review === "rejected" ? "未通过" : "审核中"}
                  {before.reason ? "：" + before.reason : ""}
                </p>
                <ReviewTicket id={before.approval} />
              </div>
            )}
            <Field data-invalid={!!issues.name || undefined}>
              <FieldLabel htmlFor={id + "name"}>名称<span aria-hidden="true">*</span></FieldLabel>
              <Input
                id={id + "name"}
                ref={input}
                value={name}
                maxLength={200}
                required
                aria-invalid={!!issues.name}
                aria-describedby={issues.name ? id + "name-err" : undefined}
                readOnly={busy || issues.unknown}
                onChange={(e) => {
                  setName(e.target.value)
                  setIssues({ ...issues, name: undefined })
                }}
              />
              {issues.name && <FieldError id={id + "name-err"}>{issues.name}</FieldError>}
            </Field>
            <Field data-invalid={!!issues.content || undefined}>
              <FieldLabel htmlFor={id + "content"}>规则内容<span aria-hidden="true">*</span></FieldLabel>
              <Textarea
                id={id + "content"}
                ref={body}
                rows={10}
                required
                placeholder="例如：先给结论，再说明依据。"
                className="min-h-48 resize-y font-mono text-xs md:text-xs"
                value={content}
                readOnly={busy || issues.unknown}
                aria-invalid={!!issues.content}
                aria-describedby={issues.content ? id + "content-err" : undefined}
                onChange={(e) => {
                  setContent(e.target.value)
                  setIssues({ ...issues, content: undefined })
                }}
              />
              {issues.content && <FieldError id={id + "content-err"}>{issues.content}</FieldError>}
            </Field>
          </form>
        )}
        {issues.message && (
          <p role="alert" className="px-6 pb-4 text-sm text-destructive [overflow-wrap:anywhere]">
            {issues.message}
          </p>
        )}
        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button type="button" ref={cancel} variant="outline" disabled={busy} onClick={close}>
            {issues.unknown ? "关闭并刷新" : "取消"}
          </Button>
          <Button
            loading={busy}
            variant={removing ? "destructive" : "default"}
            disabled={busy || issues.unknown || !!(removing && !before?.etag)}
            type={removing ? "button" : "submit"}
            form={removing ? undefined : id}
            onClick={removing ? () => void save() : undefined}
          >
            {removing ? (busy ? "删除中…" : "删除") : (busy ? "保存中…" : "保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

import { useCallback, useEffect, useId, useRef, useState } from "react"
import {
  bookAvatarAccept,
  bookAvatarVersion,
  nameBytes,
  nameLimit,
  prepareBookAvatar,
  type Book,
} from "@/lib/knowledge"
import type { AccountKnowledge } from "@/lib/knowledge-first-pages"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { BookIcon, Feedback, FormDialog, message, useRead } from "./shared"

export function useBookWritePolicy(client: AccountKnowledge) {
  const { value, loading, needsAuth, error, refresh } = useRead(client.writePolicy)
  const canWrite = !loading && !needsAuth && value !== "deny"
  const notice = needsAuth
    ? error
    : error
      ? "未能读取团队策略，可刷新重试。提交时由服务端核对。"
      : value === "deny"
        ? "团队不允许新建知识库或修改知识库名称、简介和图标。"
        : value === "approval"
          ? "新建知识库或修改名称、简介和图标需审批。"
          : undefined
  return { canWrite, approval: value === "approval", notice, refresh }
}
export type BookWritePolicy = ReturnType<typeof useBookWritePolicy>

type Props = {
  client: AccountKnowledge
  policy: BookWritePolicy
  close: () => void
  done: (id: string | null) => void
}

export function CreationRequest({
  id,
  client,
  policy,
  close,
  done,
}: Props & { id: string }) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const book = await client.book(id, signal)
      if (
        book.has_effective_content !== false ||
        !book.approval_id ||
        !book.draft?.name ||
        (book.review_status !== "rejected" && book.review_status !== "pending")
      )
        throw new Error("申请状态已变化，请关闭后刷新知识库列表。")
      return book
    },
    [client, id],
  )
  const { value, error, refresh } = useRead(load)
  if (value?.review_status === "rejected" && policy.canWrite)
    return <BookForm book={value} {...{ client, policy, close, done }} />
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="grid-cols-1 gap-4 [overflow-wrap:anywhere]">
        <DialogTitle className="pe-7">新建申请</DialogTitle>
        <DialogDescription>
          {!value ? "核对申请状态" : value.review_status === "rejected"
            ? "未通过原因：" + (value.reason || "未提供原因")
            : "待审批，审批通过后即可添加文档。"}
        </DialogDescription>
        {value ? (
          <div className="grid gap-2 select-text">
            {value.review_status === "rejected" && policy.notice && <p>{policy.notice}</p>}
            <strong>{value.draft?.name}</strong>
            <p className="whitespace-pre-wrap text-muted-foreground">
              {value.draft?.description || "暂无简介"}
            </p>
          </div>
        ) : (
          <Feedback error={error} retry={refresh} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function AvatarField({ client, book, avatar, change, preparing, setPreparing, disabled }: {
  client: AccountKnowledge
  book?: Book
  avatar?: Blob
  change: (value: Blob | undefined) => void
  preparing: boolean
  setPreparing: (value: boolean) => void
  disabled: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const hint = useId()
  const [preview, setPreview] = useState<string>()
  const [error, setError] = useState("")
  useEffect(() => {
    if (!avatar) return
    const url = URL.createObjectURL(avatar)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [avatar])
  async function pick(file: File) {
    if (disabled || preparing) return
    setPreparing(true)
    setError("")
    try {
      change(await prepareBookAvatar(file))
    } catch (cause) {
      setError(message(cause))
    } finally {
      setPreparing(false)
    }
  }
  return (
    <div className="grid gap-2" aria-busy={preparing}>
      <input ref={input} type="file" hidden accept={bookAvatarAccept} disabled={disabled || preparing}
        aria-label="知识库图标" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ""
          if (file) void pick(file)
        }} />
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-xl bg-muted/60 text-muted-foreground">
          {avatar && preview ? (
            <img alt="" src={preview} className="size-full rounded-[inherit] object-contain" />
          ) : <BookIcon client={client} book={book} size={26} />}
        </span>
        <div className="grid min-w-0 gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <Button type="button" size="sm" variant="outline" aria-describedby={hint} disabled={disabled || preparing}
              onClick={() => input.current?.click()}>
              {preparing ? "正在处理…" : avatar || (book && bookAvatarVersion(book)) ? "更换图标" : "选择图标"}
            </Button>
            {avatar && (
              <Button type="button" size="sm" variant="ghost" disabled={disabled || preparing}
                onClick={() => { change(undefined); setError("") }}>撤销选择</Button>
            )}
          </div>
          <p id={hint} className="text-xs text-muted-foreground">选填，支持 PNG、JPG、WebP，最大 5 MiB。</p>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}当前图标未更改。</p>}
    </div>
  )
}

export function BookForm({
  book,
  policy,
  close,
  client,
  done,
}: Props & { book?: Book }) {
  const rejected = book?.review_status === "rejected"
  const initial = rejected ? book.draft : book
  const [name, setName] = useState(initial?.name ?? ""),
    [description, setDescription] = useState(initial?.description ?? "")
  const [avatar, setAvatar] = useState<Blob>()
  const [preparing, setPreparing] = useState(false)
  const dirty =
    Boolean(avatar) ||
    name !== (initial?.name ?? "") ||
    description !== (initial?.description ?? "")
  const size = nameBytes(name)
  const over = size > nameLimit
  const hint = useId()
  return (
    <FormDialog
      title={rejected ? "修改未通过的申请" : book ? "编辑知识库" : "新建知识库"}
      description={
        rejected
          ? "已填入上次提交的草稿。修改后将重新提交原申请。"
          : book
            ? "可修改图标、名称和简介，不改变共享范围。"
            : "创建到「我的」，默认不共享。"
      }
      label={rejected ? "重新提交" : policy.approval ? "提交审批" : book ? "保存修改" : "创建"}
      dirty={dirty || preparing}
      disabled={!policy.canWrite || preparing || !dirty || !size || over}
      close={close}
      submit={async () => done(await client.save(name, description, book, avatar))}
    >
      {policy.notice && <p role="status" className="text-muted-foreground">{policy.notice}</p>}
      {rejected && (
        <div className="grid gap-2 rounded-md bg-muted/50 p-3">
          <p>未通过原因：{book.reason || "未提供原因"}</p>
          {book.has_effective_content && (
            <p className="text-muted-foreground">
              当前生效：{book.name} · {book.description || "暂无简介"}
            </p>
          )}
        </div>
      )}
      <AvatarField client={client} book={book} avatar={avatar} change={setAvatar}
        preparing={preparing} setPreparing={setPreparing} disabled={!policy.canWrite} />
      <label className="grid gap-2">
        知识库名称
        <Input
          autoFocus
          placeholder="例如：产品使用手册"
          required
          aria-invalid={over}
          aria-describedby={size >= 160 ? hint : undefined}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {size >= 160 && (
        <p
          id={hint}
          role={over ? "alert" : undefined}
          className={
            "-mt-2 text-xs " +
            (over ? "text-destructive" : "text-muted-foreground")
          }
        >
          {size} / {nameLimit} 字节{over ? "，请缩短名称" : ""}。一个汉字通常占
          3 字节。
        </p>
      )}
      <label className="grid gap-2">
        简介（选填）
        <Textarea
          className="min-h-24"
          placeholder="说明收录的资料和适用场景"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
    </FormDialog>
  )
}

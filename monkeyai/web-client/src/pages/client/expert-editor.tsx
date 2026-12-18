import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon, Cancel01Icon, PlusSignIcon, PencilEdit02Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog"
import { Field, FieldLabel, FieldError } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { ConnectorFieldError } from "@/lib/workspace-connectors"
import { cn } from "@/lib/utils"
import {
  emptyExpert,
  resources,
  category,
  groups,
  title,
  description,
  matches,
  knowledgeConnector,
  RefreshRequired,
  WorkspaceAuthError,
  type CatalogItem,
  type ExpertEdit,
  type ExpertClient,
  type ExpertForm,
  type Kind,
  type Dependency,
} from "@/lib/workspace-experts"
import { ExpertAvatar, ExpertSearch, LoadState, icons, kinds, useExpertRead, wideDialog } from "./expert-preview"
import { ReviewTicket } from "./connector-sharing-dialog"

async function encodeAvatar(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error("请选择 10 MiB 以内的 PNG、JPEG 或 WebP 图片。")
  const img = await createImageBitmap(file).catch(() => null)
  if (!img) throw new Error("图片无法读取，请重新选择。")
  try {
    const edge = Math.min(img.width, img.height)
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = Math.min(512, edge)
    const ctx = canvas.getContext("2d")
    if (!ctx || !edge) throw new Error("头像处理失败。")
    ctx.drawImage(
      img,
      (img.width - edge) / 2,
      (img.height - edge) / 2,
      edge,
      edge,
      0,
      0,
      canvas.width,
      canvas.height
    )
    const data = canvas.toDataURL("image/webp", 0.86)
    if (data.length > 349540) throw new Error("头像大小超过 256 KiB，请选择较小的图片。")
    return data
  } finally {
    img.close()
  }
}
type Links = Pick<ExpertForm, "skill_ids" | "rule_ids" | "knowledge_base_ids" | "connectors">
const pageSize = 50

function selected(form: Links, kind: Kind) {
  if (kind === "skills") return form.skill_ids
  if (kind === "rules") return form.rule_ids
  if (kind === "kb") return form.knowledge_base_ids
  return form.connectors.map((c) => c.connector_id).filter((id) => id !== knowledgeConnector)
}
function ConnectionOptions({ value, change }: { value: Dependency; change: (patch: Partial<Dependency>) => void }) {
  return (
    <details className="pb-2 ps-8 text-xs">
      <summary className="cursor-pointer text-muted-foreground">连接选项</summary>
      <div className="mt-3 space-y-3">
        <label className="flex items-center gap-2">
          <Checkbox checked={value.required} onCheckedChange={(required) => change({ required })} />
          必需连接
        </label>
        {(["tool_allowlist", "tool_denylist"] as const).map((key) => (
          <label key={key} className="block space-y-1">
            <span>{key === "tool_allowlist" ? "允许的工具" : "排除的工具"}</span>
            <Input
              defaultValue={value[key].join(", ")}
              placeholder="多个工具名用逗号分隔"
              onChange={(e) =>
                change({
                  [key]: [
                    ...new Set(
                      e.target.value
                        .split(/[,，]/)
                        .map((s) => s.trim())
                        .filter(Boolean)
                    ),
                  ],
                })
              }
            />
          </label>
        ))}
        <p className="text-muted-foreground">允许列表留空时不限制工具，排除列表优先。</p>
      </div>
    </details>
  )
}
function useChoices(client: ExpertClient, kind: Kind, enabled: boolean) {
  return useExpertRead(
    useCallback(
      async (signal: AbortSignal) => {
        if (kind === "kb" && !(await client.support("knowledge", signal)))
          throw new Error("当前服务不支持关联知识库。")
        return client.catalog(kind, signal)
      },
      [client, kind]
    ),
    enabled
  )
}
const ResourcePanel = memo(function ResourcePanel({
  client,
  user,
  form,
  change,
}: {
  client: ExpertClient
  user: string
  form: Links
  change: (value: Links) => void
}) {
  const [active, open] = useState<Kind>()
  const [query, search] = useState("")
  const [page, setPage] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const states = {
    skills: useChoices(client, "skills", active === "skills" || !!form.skill_ids.length),
    rules: useChoices(client, "rules", active === "rules" || !!form.rule_ids.length),
    kb: useChoices(client, "kb", active === "kb" || !!form.knowledge_base_ids.length),
    connectors: useChoices(client, "connectors", active === "connectors" || !!form.connectors.length),
  }
  function showPage(index: number) {
    setPage(index)
    if (panel.current) panel.current.scrollTop = 0
  }
  function filter(text: string) {
    search(text)
    showPage(0)
  }
  function switchTo(kind?: Kind) {
    open(kind)
    filter("")
  }
  function toggle(kind: Kind, id: string, checked: boolean) {
    const ids = selected(form, kind)
    const next = checked ? [...ids, id] : ids.filter((i) => i !== id)
    if (kind === "connectors")
      change({
        ...form,
        connectors: checked
          ? [...form.connectors, { connector_id: id, required: true, tool_allowlist: [], tool_denylist: [] }]
          : form.connectors.filter((c) => c.connector_id !== id),
      })
    else
      change({
        ...form,
        [kind === "skills" ? "skill_ids" : kind === "rules" ? "rule_ids" : "knowledge_base_ids"]: next,
      })
  }
  const rows = active ? states[active].value : undefined
  const counts = useMemo(() => {
    const names = new Map<string, number>()
    for (const item of rows ?? []) {
      const name = title(item)
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    return names
  }, [rows])
  const visible = useMemo(() => query.trim() ? rows?.filter((item) => matches(item, query, true)) : rows, [rows, query])
  const pages = Math.ceil((visible?.length ?? 0) / pageSize)
  const index = Math.max(0, Math.min(page, pages - 1))
  const picked = new Set(active ? selected(form, active) : [])
  return (
    <aside
      aria-label="关联资源"
      className="flex min-h-0 min-w-0 flex-col gap-2 border-t bg-muted/40 p-5 md:border-s md:border-t-0 md:p-6"
    >
      {!active && <h3 className="shrink-0 text-lg font-semibold">已选资源</h3>}
      {!active ? (
        <div className="-mx-1 min-h-0 space-y-2 overflow-y-auto px-1 max-md:max-h-[50dvh] md:overscroll-contain">
          {kinds.map((kind) => {
            const ids = selected(form, kind),
              state = states[kind]
            return (
              <section key={kind} className="border-b py-2.5 last:border-b-0">
                <div className="flex min-h-7 items-center gap-2">
                  <span className="rounded-md bg-accent p-1">
                    <HugeiconsIcon icon={icons[kind]} size={16} aria-hidden="true" />
                  </span>
                  <h4 className="text-[13px] font-semibold">{resources[kind]}</h4>
                  <span className="text-xs text-muted-foreground">{ids.length}</span>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="ms-auto"
                    aria-label={"添加" + resources[kind]}
                    onClick={() => switchTo(kind)}
                  >
                    <HugeiconsIcon icon={PlusSignIcon} size={16} />
                  </Button>
                </div>
                {ids.length > 0 && (
                  <ul className="mt-1 space-y-1 ps-5">
                    {ids.map((id) => {
                      const item = state.value?.find((v) => v.id === id),
                        link = kind === "connectors" && form.connectors.find((c) => c.connector_id === id)
                      return (
                        <li
                          key={id}
                          className="flex items-start gap-2 rounded-md py-1 ps-1 text-[13px] leading-6 hover:bg-accent focus-within:bg-accent"
                        >
                          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {item
                              ? title(item)
                              : state.loading
                                ? "正在加载…"
                                : (state.error ? "名称加载失败" : "不可用") + " · " + id}
                            {link && (
                              <details className="text-xs text-muted-foreground">
                                <summary className="cursor-pointer">
                                  {link.required ? "必需连接" : "可选连接"} · 工具范围
                                </summary>
                                <p>允许：{link.tool_allowlist.join("、") || "全部"}</p>
                                <p>排除：{link.tool_denylist.join("、") || "无"}</p>
                              </details>
                            )}
                          </div>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={"移除" + (item ? title(item) : id)}
                            onClick={() => toggle(kind, id, false)}
                          >
                            <HugeiconsIcon icon={Cancel01Icon} size={13} />
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            )
          })}
        </div>
      ) : (
        <Tabs value={active} onValueChange={(v) => switchTo(v as Kind)} className="min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 space-y-2 pb-3 pt-1">
            <Button variant="ghost" size="sm" onClick={() => switchTo()}>
              <HugeiconsIcon icon={ArrowLeft01Icon} size={16} />
              已选资源
            </Button>
            <div className="overflow-x-auto">
              <TabsList aria-label="选择资源" className="w-full">
                {kinds.map((kind) => (
                  <TabsTrigger key={kind} value={kind} className="px-1 text-xs">
                    {resources[kind]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <ExpertSearch query={query} change={filter} label={"搜索" + resources[active]} />
            {pages > 1 && (
              <nav aria-label="资源分页" className="flex items-center justify-between gap-1 text-xs">
                <Button size="xs" variant="outline" disabled={!index} onClick={() => showPage(index - 1)}>上一页</Button>
                <span aria-live="polite">{index + 1} / {pages}</span>
                <Button size="xs" variant="outline" disabled={index + 1 === pages} onClick={() => showPage(index + 1)}>下一页</Button>
              </nav>
            )}
          </div>
          <TabsContent ref={panel} value={active} className="min-h-0 overflow-y-auto max-md:max-h-[50dvh] md:overscroll-contain">
            {!rows ? (
              <LoadState {...states[active]} />
            ) : !visible?.length ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {query ? "没有匹配的资源" : "暂无可选资源"}
              </p>
            ) : (
              <div className="space-y-1">
                {visible.slice(index * pageSize, (index + 1) * pageSize).map((item) => {
                  const checked = picked.has(item.id),
                    dep = active === "connectors" && form.connectors.find((c) => c.connector_id === item.id)
                  return (
                    <div key={item.id} className={cn("rounded-lg hover:bg-accent", checked && "bg-background")}>
                      <label className="flex cursor-pointer items-start gap-2 p-2">
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={active === "kb" && !checked && picked.size >= 50}
                          onCheckedChange={(v) => toggle(active, item.id, v)}
                        />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {title(item)}
                          <small className="block text-muted-foreground">
                            {groups[category(item, user)]}
                            {item.command_name ? " · /" + item.command_name : ""}
                            {(counts.get(title(item)) ?? 0) > 1
                              ? " · " + item.id.slice(0, 8)
                              : ""}
                          </small>
                          {active === "connectors" && (
                            <small className="line-clamp-2 text-muted-foreground">{description(item)}</small>
                          )}
                        </span>
                      </label>
                      {dep && (
                        <ConnectionOptions
                          value={dep}
                          change={(patch) =>
                            change({
                              ...form,
                              connectors: form.connectors.map((c) => (c === dep ? { ...c, ...patch } : c)),
                            })
                          }
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
    </aside>
  )
})
type Props = {
  client: ExpertClient
  user: string
  item?: CatalogItem
  removing: boolean
  approval: boolean
  onClose: (changed?: boolean) => void
  onAuth: (e: WorkspaceAuthError) => void
  onSuccess: (message: string, created: boolean) => void
}
export function ExpertEditor(props: Props) {
  const { client, item, removing, onClose } = props
  const read = useExpertRead(
    useCallback((signal: AbortSignal) => client.edit(item!.id, signal), [client, item]),
    !!item
  )
  if (item && !read.value)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <DialogContent data-workspace-settings="">
          <DialogTitle>{removing ? "删除专家" : "编辑专家"}</DialogTitle>
          <DialogDescription className="sr-only">读取专家</DialogDescription>
          <LoadState {...read} />
        </DialogContent>
      </Dialog>
    )
  return <Editor {...props} before={read.value} />
}
function Editor({
  client,
  user,
  before,
  removing,
  approval,
  onClose,
  onAuth,
  onSuccess,
}: Props & { before?: ExpertEdit }) {
  const [form, set] = useState(before?.form ?? emptyExpert())
  const { skill_ids, rule_ids, knowledge_base_ids, connectors } = form
  const links = useMemo(
    () => ({ skill_ids, rule_ids, knowledge_base_ids, connectors }),
    [skill_ids, rule_ids, knowledge_base_ids, connectors]
  )
  const changeLinks = useCallback((next: Links) => set((current) => ({ ...current, ...next })), [])
  const [busy, saving] = useState(false)
  const [processing, prepare] = useState(false)
  const [problem, report] = useState<Error>()
  const [fields, errors] = useState<{ name?: string; prompt?: string; avatar?: string }>({})
  const flight = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null),
    avatar = useRef<HTMLInputElement>(null),
    prompt = useRef<HTMLTextAreaElement>(null),
    cancel = useRef<HTMLButtonElement>(null)
  const id = useId()
  const support = useExpertRead(
    useCallback((signal: AbortSignal) => client.support("avatar", signal), [client]),
    !removing
  )
  useEffect(() => () => flight.current?.abort(), [])
  const locked = problem instanceof RefreshRequired
  async function submit() {
    if (flight.current || locked || processing) return
    if (!removing) {
      const name = form.name.trim() ? "" : "请填写专家名称",
        role = form.prompt.trim() ? "" : "请填写角色设定"
      if (name || role) {
        errors({ name, prompt: role })
        ;(name ? input : prompt).current?.focus()
        return
      }
    }
    const controller = new AbortController()
    flight.current = controller
    report(undefined)
    saving(true)
    const timer = window.setTimeout(() => controller.abort("timeout"), 60000)
    try {
      if (removing && before) {
        await client.remove(before, controller.signal)
        if (!controller.signal.aborted) onSuccess("专家已删除", false)
      } else {
        const result = await client.save(form, controller.signal, before)
        if (!controller.signal.aborted)
          onSuccess(result.pending ? "已提交审核" : before ? "专家已保存" : "专家已创建", !before)
      }
    } catch (e) {
      if (controller.signal.reason === "timeout") report(new RefreshRequired("操作超时，请先刷新目录核对结果。"))
      else if (!controller.signal.aborted) {
        if (e instanceof WorkspaceAuthError) onAuth(e)
        else if (e instanceof ConnectorFieldError) {
          errors({ name: e.message })
          requestAnimationFrame(() => input.current?.focus())
        } else report(e instanceof Error ? e : new RefreshRequired("结果未确认，请先核对目录。"))
      }
    } finally {
      window.clearTimeout(timer)
      flight.current = null
      saving(false)
    }
  }
  const heading = removing ? "删除专家" : before ? "编辑专家" : "手动创建专家"
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (!open) {
          if (flight.current || details.reason === "outside-press") details.cancel()
          else onClose(locked)
        }
      }}
    >
      <DialogContent
        data-workspace-settings=""
        className={removing ? "gap-4" : cn(wideDialog, "md:h-[min(816px,calc(100dvh-3rem))]")}
        showCloseButton={!busy}
        initialFocus={removing ? cancel : input}
        closeLabel="关闭"
      >
        <DialogHeader className={removing ? "pe-8" : "shrink-0 px-5 py-5 pe-14 sm:px-8 sm:pb-6 sm:pt-7"}>
          <DialogTitle className="text-xl">{heading}</DialogTitle>
          <DialogDescription className={removing ? "break-words" : "sr-only"}>
            {removing
              ? "确定删除“" + before?.publishedName + "”？删除后无法恢复，已共享的用户将无法继续使用。"
              : "填写专家身份和角色设定，选择关联资源。"}
          </DialogDescription>
          {!removing && before?.approval && (
            <div className="max-h-28 space-y-1 overflow-auto text-sm">
              <p className="break-words">
                {before.review === "rejected" ? "审核未通过" : "审核中"}
                {before.reason ? "：" + before.reason : ""}
              </p>
              <ReviewTicket id={before.approval} />
            </div>
          )}
        </DialogHeader>
        {!removing && (
          <div
            inert={busy}
            className="grid min-h-0 min-w-0 flex-auto auto-rows-max grid-cols-1 overflow-y-auto overscroll-contain border-t md:flex-1 md:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden"
          >
            <div className="flex min-h-0 min-w-0 flex-col gap-5 p-5 md:overflow-y-auto md:overscroll-contain md:px-8 md:pb-8 md:pt-7">
              <div className="flex min-w-0 items-end gap-3">
                <div className="shrink-0">
                  <input
                    hidden
                    type="file"
                    ref={avatar}
                    accept="image/png,image/jpeg,image/webp"
                    onChange={async (e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ""
                      if (!file) return
                      prepare(true)
                      errors((v) => ({ ...v, avatar: undefined }))
                      try {
                        const value = await encodeAvatar(file)
                        set((f) => ({ ...f, avatar: value }))
                      } catch (e) {
                        errors((v) => ({ ...v, avatar: e instanceof Error ? e.message : "头像处理失败。" }))
                      } finally {
                        prepare(false)
                      }
                    }}
                  />
                  <Button
                    variant="ghost"
                    className="relative size-14 rounded-xl p-0"
                    aria-label="选择头像"
                    title="选择头像"
                    disabled={!support.value || processing}
                    onClick={() => avatar.current?.click()}
                  >
                    <ExpertAvatar
                      client={client}
                      id={before?.id}
                      path={before?.avatarPath}
                      preview={form.avatar === undefined && before?.avatarDraft === false ? null : form.avatar}
                      className="size-14 rounded-xl"
                    />
                    {support.value && (
                      <span className="absolute bottom-0 end-0 rounded-full bg-background p-1 shadow-sm">
                        <HugeiconsIcon icon={PencilEdit02Icon} size={12} />
                      </span>
                    )}
                  </Button>
                </div>
                <Field className="min-w-0 flex-1 gap-2" data-invalid={!!fields.name}>
                  <FieldLabel htmlFor={id + "name"}>专家名称 *</FieldLabel>
                  <Input
                    ref={input}
                    id={id + "name"}
                    value={form.name}
                    maxLength={200}
                    aria-required="true"
                    aria-invalid={!!fields.name}
                    placeholder="例如：文档编辑"
                    className="h-10"
                    onChange={(e) => {
                      set({ ...form, name: e.target.value })
                      errors({ ...fields, name: undefined })
                    }}
                  />
                  <FieldError>{fields.name}</FieldError>
                </Field>
              </div>
              {support.error && (
                <Button variant="link" size="xs" onClick={support.reload}>
                  头像服务未确认，重试
                </Button>
              )}
              {support.value &&
                (form.avatar ?? (form.avatar !== null && (before?.avatarDraft ?? before?.avatarPath))) && (
                  <Button
                    variant="link"
                    size="xs"
                    disabled={processing}
                    className="-mt-3 w-fit"
                    onClick={() => set({ ...form, avatar: null })}
                  >
                    移除头像
                  </Button>
                )}
              {before?.avatarDraft && form.avatar === undefined && (
                <span className="text-xs text-muted-foreground">审核稿已设置头像</span>
              )}
              {fields.avatar && <FieldError>{fields.avatar}</FieldError>}
              <Field className="gap-2">
                <FieldLabel htmlFor={id + "description"}>简介（选填）</FieldLabel>
                <Input
                  id={id + "description"}
                  className="h-10"
                  value={form.description}
                  placeholder="擅长什么任务"
                  onChange={(e) => set({ ...form, description: e.target.value })}
                />
              </Field>
              <Field className="gap-2" data-invalid={!!fields.prompt}>
                <FieldLabel htmlFor={id + "prompt"}>角色设定 *</FieldLabel>
                <Textarea
                  ref={prompt}
                  id={id + "prompt"}
                  className="h-[clamp(150px,24dvh,240px)] resize-none overflow-y-auto overscroll-contain p-3.5 leading-[1.8] [field-sizing:fixed]"
                  rows={9}
                  aria-required="true"
                  aria-invalid={!!fields.prompt}
                  value={form.prompt}
                  placeholder="你是一位文档编辑，负责梳理结构、精简表达，并保留原意。"
                  onChange={(e) => {
                    set({ ...form, prompt: e.target.value })
                    errors({ ...fields, prompt: undefined })
                  }}
                />
                <FieldError>{fields.prompt}</FieldError>
              </Field>
            </div>
            <ResourcePanel client={client} user={user} form={links} change={changeLinks} />
          </div>
        )}
        {problem && (
          <p role="alert" className="px-6 py-2 text-sm text-destructive">
            {problem.message}
          </p>
        )}
        <DialogFooter className={removing ? "" : "shrink-0 border-t px-6 py-4"}>
          <Button variant="outline" ref={cancel} disabled={busy} onClick={() => onClose(locked)}>
            {locked ? "关闭并刷新" : "取消"}
          </Button>
          <Button
            loading={busy}
            disabled={locked || processing || !!(removing && !before?.publishedName)}
            variant={removing ? "destructive" : "default"}
            onClick={() => void submit()}
          >
            {removing ? "删除" : approval ? "提交审核" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

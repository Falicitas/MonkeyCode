import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { expertAvatarColors } from "@/lib/device-expert-color"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  GraduationCapIcon,
  BookOpen01Icon,
  Shield01Icon,
  McpServerIcon,
  DatabaseIcon,
  Search01Icon,
  Cancel01Icon,
} from "@hugeicons/core-free-icons"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { cn } from "@/lib/utils"
import {
  title,
  description,
  resources,
  type ExpertClient,
  type CatalogItem,
  type Kind,
} from "@/lib/workspace-experts"

export const icons = { skills: BookOpen01Icon, rules: Shield01Icon, connectors: McpServerIcon, kb: DatabaseIcon }
export const kinds = Object.keys(resources) as Kind[]
export function useExpertRead<T>(load: (signal: AbortSignal) => Promise<T>, enabled = true, initial?: T) {
  const [revision, retry] = useState(0)
  const [state, set] = useState<{ value?: T; error?: Error; loading: boolean }>({
    loading: enabled,
    value: initial,
  })
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      set({ loading: false, error: new Error("加载超时，请重试。") })
    }, 30000)
    set((current) => ({ value: current.value, loading: true }))
    void load(controller.signal)
      .then(
        (value) => {
          if (!controller.signal.aborted) set({ value, loading: false })
        },
        (error) => {
          if (!controller.signal.aborted)
            set({ loading: false, error: error instanceof Error ? error : new Error("加载失败。") })
        }
      )
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [load, revision, enabled])
  const reload = useCallback(() => retry((x) => x + 1), [])
  return { ...state, reload }
}
export function LoadState({ error, reload }: { error?: Error; reload: () => void }) {
  return (
    <div
      role={error ? "alert" : "status"}
      className="flex flex-wrap items-center justify-center gap-2 px-4 py-10 text-sm text-muted-foreground"
    >
      {error ? (
        <>
          <span className="break-words text-destructive">{error.message}</span>
          <Button size="sm" variant="outline" onClick={reload}>
            重试
          </Button>
        </>
      ) : (
        <>
          <Spinner />
          正在加载…
        </>
      )}
    </div>
  )
}
export function ExpertAvatar({
  client,
  id,
  path,
  preview,
  className,
}: {
  client: ExpertClient
  id?: string
  path?: string
  preview?: string | null
  className?: string
}) {
  const [image, set] = useState<{ client: ExpertClient; id: string; path: string; url: string; discard: () => void }>()
  useEffect(() => {
    set(undefined)
    if (!id || !path || preview !== undefined) return
    const controller = new AbortController()
    void client
      .avatar(id, controller.signal, path)
      .then(({ url, discard }) => {
        if (!controller.signal.aborted) set({ client, id, path, url, discard })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [client, id, path, preview])
  const src = preview !== undefined ? preview : image?.id === id && image?.path === path && image?.client === client ? image.url : undefined
  return (
    <Avatar aria-hidden="true" className={cn("overflow-hidden rounded-lg after:hidden", className)}>
      {src && <AvatarImage src={src} alt="" draggable={false} className="rounded-none object-cover"
        onLoadingStatusChange={status => { if (status === "error" && preview === undefined) image?.discard() }} />}
      <AvatarFallback style={id ? expertAvatarColors(id) as CSSProperties : undefined}
        className={cn("rounded-none", id && "text-[var(--dw-avatar-light)] dark:text-[var(--dw-avatar-dark)] bg-[color-mix(in_srgb,currentColor_10%,transparent)]")}>
        <HugeiconsIcon icon={GraduationCapIcon} className="size-[70%]" strokeWidth={1.6} />
      </AvatarFallback>
    </Avatar>
  )
}
export function ExpertSearch({
  query,
  change,
  label,
  className,
  compose,
}: {
  query: string
  change: (s: string) => void
  label: string
  className?: string
  compose?: (s?: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <InputGroup
      className={cn("h-[34px] rounded-lg border-transparent bg-muted shadow-none dark:bg-muted", className)}
    >
      <InputGroupAddon>
        <HugeiconsIcon icon={Search01Icon} size={16} aria-hidden="true" />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        ref={input}
        aria-label={label}
        placeholder={label}
        value={query}
        onCompositionStart={() => compose?.(query)}
        onCompositionEnd={(e) => {
          change(e.currentTarget.value)
          compose?.()
        }}
        onChange={(e) => change(e.target.value)}
        className="h-full [&::-webkit-search-cancel-button]:appearance-none"
      />
      {query && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="清空搜索"
            onClick={() => {
              change("")
              input.current?.focus()
            }}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={13} />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}
export const wideDialog =
  "flex w-[calc(100vw-2.5rem)] min-w-0 max-w-[940px] flex-col gap-0 overflow-hidden rounded-[20px] p-0 sm:max-w-[940px]"
export function ExpertPreview({
  prompt,
  sections,
  value,
  onValueChange,
}: {
  prompt: string
  sections: { kind: Kind; count: number; content: ReactNode }[]
  value?: string
  onValueChange?: (value: string) => void
}) {
  return (
    <Tabs
      value={value}
      defaultValue="prompt"
      onValueChange={(next) => onValueChange?.(String(next))}
      className="min-h-0 flex-col gap-0"
    >
      <div className="shrink-0 overflow-x-auto border-b px-5 sm:px-8">
        <TabsList variant="line" aria-label="专家详情" className="mb-1">
          <TabsTrigger value="prompt">角色设定</TabsTrigger>
          {sections.map(({ kind, count }) => (
            <TabsTrigger key={kind} value={kind}>
              {resources[kind]}
              <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-5 sm:px-8">
        <TabsContent value="prompt" className="whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]">
          {prompt}
        </TabsContent>
        {sections.map(({ kind, count, content }) => (
          <TabsContent key={kind} value={kind}>
            {count ? content : <p className="py-8 text-center text-muted-foreground">暂无关联{resources[kind]}</p>}
          </TabsContent>
        ))}
      </div>
    </Tabs>
  )
}
function ResourceRow({ item, kind }: { item: CatalogItem; kind: Kind }) {
  const [expanded, set] = useState(false)
  const content = kind === "rules" ? item.content : description(item)
  return (
    <li className="flex min-w-0 items-start gap-3 border-b py-3 last:border-0">
      <span className="rounded-lg bg-muted p-2">
        <HugeiconsIcon icon={icons[kind]} size={16} aria-hidden="true" />
      </span>
      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        <p className="font-medium">
          {title(item)} {item.required && <Badge variant="outline">必需</Badge>}
        </p>
        {content && (
          <button
            type="button"
            className="block text-left text-muted-foreground hover:text-foreground"
            aria-expanded={expanded}
            onClick={() => set(!expanded)}
          >
            <span className={cn("whitespace-pre-wrap leading-6", !expanded && "line-clamp-2")}>{content}</span>
          </button>
        )}
      </div>
    </li>
  )
}
export function ExpertDetails({
  client,
  item,
  owner,
  onClose,
}: {
  client: ExpertClient
  item: CatalogItem
  owner?: string
  onClose: () => void
}) {
  const load = useRef((signal: AbortSignal) => client.manifest(item.id, signal)).current
  const read = useExpertRead(load)
  const data = read.value
  const books = useExpertRead(useRef((s: AbortSignal) => client.catalog("kb", s)).current, !!data?.kb.length)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent data-workspace-settings="" className={wideDialog} closeLabel="关闭详情">
        <DialogHeader className="max-h-[32dvh] shrink-0 overflow-auto overscroll-contain px-5 pb-5 pe-14 pt-6 sm:ps-8">
          <div className="flex items-start gap-3">
            <ExpertAvatar client={client} id={item.id} path={item.avatar_path} className="size-12" />
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <DialogTitle className="text-xl">{title(item)}</DialogTitle>
              <DialogDescription className={description(item) ? "whitespace-pre-wrap" : "sr-only"}>
                {description(item) || "专家详情"}
              </DialogDescription>
              {owner && <p className="text-xs text-muted-foreground">创建者：{owner}</p>}
            </div>
          </div>
          {data?.issues.map((issue) => (
            <p role="status" className="text-xs text-muted-foreground" key={issue}>
              {issue}
            </p>
          ))}
        </DialogHeader>
        {!data ? (
          <LoadState {...read} />
        ) : (
          <ExpertPreview
            prompt={data.prompt}
            sections={kinds.map((kind) => ({
              kind,
              count: data[kind].length,
              content:
                kind === "kb" && !books.value ? (
                  <LoadState {...books} />
                ) : (
                  <ul aria-label={resources[kind]}>
                    {(kind === "kb"
                      ? data.kb.map(
                          (id) =>
                            books.value?.find((b) => b.id === id) ?? {
                              id,
                              name: "知识库 · " + id,
                              ownership_type: "",
                            }
                        )
                      : data[kind]
                    ).map((row) => (
                      <ResourceRow key={row.id} item={row} kind={kind} />
                    ))}
                  </ul>
                ),
            }))}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

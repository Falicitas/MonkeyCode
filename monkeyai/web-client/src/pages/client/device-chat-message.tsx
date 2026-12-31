import {
  createContext,
  useContext,
  createElement,
  Fragment,
  memo,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip"
import {
  parseUserMarkdown,
  type UserMarkdownInline,
} from "@/lib/device-user-markdown"
import { errorSummary, friendlyError, isModelAuthError } from "@/lib/device-chat-errors"
import { parseChatMarkdown, writeMarkdownClipboard, type MarkdownBlock, type MarkdownFile } from "@/lib/device-chat-markdown"
import { typesetChatMath } from "@/lib/device-chat-math"
import "katex/dist/katex.min.css"
import { useUserMarkdown } from "./user-markdown-preference"
import type { MessageQuote } from "@/lib/device-message-quotes"
import DOMPurify from "dompurify"
import hljs from "highlight.js/lib/common"
import {
  finalReplyIndex,
  hasReplyContent,
  scheduleBatchLabel,
  traceToolState,
  traceToolSummary,
  type ChatPart,
  type Message,
  type ToolPart,
  type HistoryScope,
  type HistoryResult,
  currentHistoryResult,
  readSteps,
} from "@/lib/device-workspace"
import type { DeviceChannel } from "@/lib/device-connection"
import { creationTiming } from "@/lib/device-schedules"
import { scheduleCreationCalls, scheduleCreationReceipt } from "@/lib/schedule-chat"
import { scheduleToolAction, scheduleToolIdentity, type ScheduleSubjects } from "@/lib/schedule-tool-trace"
import { ChevronRight, CircleAlert } from "lucide-react"
import { forkable } from "@/lib/device-chat-fork"
import { ChatDeliveries, ChatFileCard, type ChatFileActions } from "./device-chat-files"
import { GoalMessageLabel } from "./device-goal"
import "./device-chat.css"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Copy01Icon,
  TextWrapIcon,
  Alert02Icon,
  ArrowRight01Icon,
  Settings02Icon,
  ComputerTerminal01Icon,
  File01Icon,
  FileEditIcon,
  Search01Icon,
  Globe02Icon,
  CodeIcon,
  BookOpen01Icon,
  Tick02Icon,
  QuoteIcon,
  GitForkIcon,
  Edit02Icon,
  Comment01Icon,
} from "@hugeicons/core-free-icons"

const inlineTags = ["br", "strong", "em", "del", "a", "code", "span"]
const noFiles: MarkdownFile[] = []
const safeLink = /^(?:https?:\/\/|mailto:)/i

function inline(parts: UserMarkdownInline[]): ReactNode {
  return parts.map((part, i) =>
    part.type === "code" ? (
      <code key={i}>{part.text}</code>
    ) : part.type === "strong" ? (
      <strong key={i}>{inline(part.children)}</strong>
    ) : (
      part.text
    )
  )
}
const UserBody = memo(function UserBody({ text }: { text: string }) {
  return (
    <div className="dc-markdown whitespace-pre-wrap">
      {parseUserMarkdown(text).map((b, i) =>
        b.type === "code" ? (
          <pre key={i}>
            <code>{b.text}</code>
          </pre>
        ) : b.type === "heading" ? (
          <div
            role="heading"
            aria-level={b.level}
            className="font-semibold"
            key={i}
          >
            {inline(b.children)}
          </div>
        ) : (
          <div key={i}>
            {b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && "\n"}
                {inline(line)}
              </Fragment>
            ))}
          </div>
        )
      )}
    </div>
  )
})
function UserBubble({ text }: { text: string }) {
  const markdown = useUserMarkdown()
  const [open, setOpen] = useState(false),
    contentId = useId()
  const characters = Array.from(text),
    long = characters.length > 180 || text.split("\n").length > 6
  return (
    <div className="dc-user-bubble">
      <div id={contentId}>
        {long && !open ? (
          <p className="dc-user-preview">
            {characters.slice(0, 180).join("")}…
          </p>
        ) : markdown ? (
          <UserBody text={text} />
        ) : (
          <p className="whitespace-pre-wrap">{text}</p>
        )}
      </div>
      {long && (
        <button
          type="button"
          className="dc-user-toggle"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={(e) => {
            setOpen(!open)
            if (open) {
              const button = e.currentTarget
              requestAnimationFrame(() =>
                button.scrollIntoView({ block: "nearest" })
              )
            }
          }}
        >
          {open ? "收起消息" : "展开消息"}
        </button>
      )}
    </div>
  )
}
type BlockDisplay = { answer: boolean; streaming: boolean }

export const MarkdownFileOpen = createContext<ChatFileActions["open"] | undefined>(undefined)
export const MarkdownImage = createContext<((path: string, alt: string) => ReactNode) | undefined>(undefined)

function FileLink({ file, children }: { file: MarkdownFile; children: ReactNode }) {
  const open = useContext(MarkdownFileOpen)
  const image = useContext(MarkdownImage)
  const [state, setState] = useState<"opening" | "failed">()
  if (file.imageAlt !== undefined) return image?.(file.target, file.imageAlt) ?? children
  if (!open) return children
  return <button type="button" className="dc-file-link" data-state={state} aria-busy={state === "opening"}
    onClick={async event => {
      const selection = event.currentTarget.ownerDocument.getSelection()
      if (state === "opening" || (event.detail && selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(event.currentTarget))) return
      setState("opening")
      try {
        await open({ ...file, id: file.target, title: event.currentTarget.textContent || file.target })
        setState(undefined)
      } catch { setState("failed") }
    }}>{children}</button>
}

const MarkdownTable = memo(function MarkdownTable({
  html, text, answer, streaming, files,
}: Extract<MarkdownBlock, { type: "table" }> & BlockDisplay & { files: MarkdownFile[] }) {
  const sanitized = DOMPurify.sanitize(html, {
    RETURN_DOM: true,
    ALLOWED_TAGS: [...inlineTags, "table", "thead", "tbody", "tr", "td", "th"],
    ALLOWED_ATTR: ["href", "align", "class", "data-file"],
    ADD_URI_SAFE_ATTR: ["align", "data-file"],
    ALLOWED_URI_REGEXP: safeLink,
  })
  const body = sanitized instanceof Element ? sanitized : document.createElement("body")
  const references = body.querySelectorAll("span[data-file]")
  const interactive = references.length ? markdownChildren(body, files) : null
  for (const span of references) span.removeAttribute("data-file")
  for (const span of body.querySelectorAll("span.dc-math-inline, span.dc-math-block")) {
    span.innerHTML = typesetChatMath(span)
  }
  const table = body.innerHTML
  return (
    <div className="dc-table">
      {answer && !streaming && (
        <CopyText
          markdown
          action="复制表格"
          text={text}
          html={table.replace("<table>", '<table border="1" style="border-collapse:collapse">')}
        />
      )}
      {interactive ? <div className="dc-table-scroll" tabIndex={answer ? 0 : undefined}>{interactive}</div>
        : <div className="dc-table-scroll" tabIndex={answer ? 0 : undefined} dangerouslySetInnerHTML={{ __html: table }} />}
    </div>
  )
})

const MarkdownCode = memo(function MarkdownCode({
  language, text, closed, answer, streaming,
}: Extract<MarkdownBlock, { type: "code" }> & BlockDisplay) {
  const [wrap, setWrap] = useState(false)
  const { t } = useTranslation("schedule")
  const syntax = language && hljs.getLanguage(language)
  const title = (syntax && syntax.name) || language || t("plainText")
  const highlighted = useMemo(() => syntax && closed
    ? DOMPurify.sanitize(hljs.highlight(text, { language }).value, {
        ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"],
      })
    : undefined, [text, language, syntax, closed])
  const count = text.split("\n").length
  const compact = count <= 3 && language !== "diff"
  return (
    <figure className={compact ? "dc-code dc-code-compact" : "dc-code"} data-wrap={wrap || undefined}>
      <figcaption>
        <span className="truncate" title={title}>{title}</span>
        {answer && (
          <div className="dc-code-actions">
            <Button
              type="button" variant="ghost" size="icon-xs"
              aria-pressed={wrap} aria-label="自动换行" title={wrap ? "取消自动换行" : "自动换行"}
              onClick={() => setWrap(!wrap)}
            >
              <HugeiconsIcon icon={TextWrapIcon} className="size-3.5" aria-hidden="true" />
            </Button>
            {(!streaming || closed) && <CopyText markdown text={text} action="复制代码" />}
          </div>
        )}
      </figcaption>
      <div className="dc-code-scroll" tabIndex={answer ? 0 : undefined}>
        {!wrap && <span className="dc-lines" aria-hidden="true">{Array.from({ length: count }, (_, i) => i + 1).join("\n")}</span>}
        <pre>{highlighted ? <code dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{text}</code>}</pre>
      </div>
    </figure>
  )
})

const Body = memo(function Body({ text, source, answer = false, streaming = false }: {
  text: string
  source?: string
  answer?: boolean
  streaming?: boolean
}) {
  const { html, blocks, files = noFiles } = parseChatMarkdown(text, source)
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [...inlineTags, "div", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "hr"],
    ALLOWED_ATTR: ["href", "start", "data-block", "class", "data-file"],
    ADD_URI_SAFE_ATTR: ["start", "data-block", "data-file"],
    ALLOWED_URI_REGEXP: safeLink,
  })
  return <div className="dc-markdown">{markdownChildren(fragment, files, blocks, answer, streaming)}</div>
})
export { Body as ChatMarkdownBody }

// 正文和表格共用净化后的节点还原逻辑。交互只由 React 绑定，复制的 HTML 中不带操作。
function markdownChildren(root: ParentNode, files: MarkdownFile[], blocks: MarkdownBlock[] = [], answer = false, streaming = false) {
  function children(parent: ParentNode, tail: boolean): ReactNode {
    const tableStructure = parent instanceof Element && parent.matches("table,thead,tbody,tr")
    return Array.from(parent.childNodes, (node, key) => {
      if (!(node instanceof Element)) return tableStructure ? null : node.textContent
      const pending = tail && node === parent.lastElementChild
      if (node.matches("span.dc-math-inline, span.dc-math-block")) {
        return <span key={key} className={node.className} dangerouslySetInnerHTML={{ __html: typesetChatMath(node) }} />
      }
      if (node.localName === "div" && node.hasAttribute("data-block")) {
        const block = blocks[Number(node.getAttribute("data-block"))]
        if (!block) return null
        return block.type === "table"
          ? <MarkdownTable key={key} {...block} files={files} answer={answer} streaming={pending} />
          : <MarkdownCode key={key} {...block} answer={answer} streaming={pending} />
      }
      if (node.localName === "br" || node.localName === "hr") return createElement(node.localName, { key })
      const inner = children(node, pending)
      if (node.matches("span[data-file]")) {
        const file = files[Number(node.getAttribute("data-file"))]
        return file ? <FileLink key={key + ":" + file.target} file={file}>{inner}</FileLink> : inner
      }
      if (node.localName === "a") {
        const href = node.getAttribute("href")
        return href ? <a key={key} href={href}>{inner}</a> : inner
      }
      if (node.localName === "td" || node.localName === "th") return createElement(node.localName, { key, align: node.getAttribute("align") }, inner)
      if (node instanceof HTMLOListElement) {
        const end = node.start + node.childElementCount - 1
        const digits = Math.max(String(node.start).length, String(end).length)
        const gutter = answer ? "calc(" + (digits + 2) + "ch + 0.5em)" : undefined
        return <ol key={key} start={node.start} style={{ paddingInlineStart: gutter }}>{inner}</ol>
      }
      return createElement(node.localName, { key }, inner)
    })
  }
  return children(root, streaming)
}

function FooterAction({
  label,
  icon,
  onClick,
  unavailable,
}: {
  label: string
  icon: typeof QuoteIcon
  onClick?: () => void
  unavailable?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button />}
        type="button"
        className="dc-copy"
        aria-label={label}
        aria-disabled={!onClick}
        onClick={onClick}
      >
        <HugeiconsIcon
          icon={icon}
          size={icon === QuoteIcon ? 16 : 14}
          strokeWidth={1.6}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {!onClick && unavailable ? " · " + unavailable : ""}
      </TooltipContent>
    </Tooltip>
  )
}
export function CopyText({
  text,
  html,
  markdown = false,
  action = "复制消息",
}: {
  text: string
  html?: string
  markdown?: boolean
  action?: string
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")
  useEffect(() => {
    if (state === "idle") return
    const timer = setTimeout(() => setState("idle"), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const label =
    state === "copied"
      ? "已复制"
      : state === "failed"
        ? "复制失败，点击重试"
        : action
  return (
    <Tooltip>
      <TooltipTrigger
        render={markdown ? <Button variant="ghost" size="icon-xs" /> : <button />}
        type="button"
        className={markdown ? "dc-md-copy" : "dc-copy"}
        data-state={state}
        aria-label={label}
        onClick={async () => {
          setState("idle")
          try {
            await writeMarkdownClipboard(text, html)
            setState("copied")
          } catch {
            setState("failed")
          }
        }}
      >
        {state === "copied" ? (
          <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={1.6} />
        ) : state === "failed" ? (
          <CircleAlert size={14} />
        ) : (
          <HugeiconsIcon icon={Copy01Icon} size={14} strokeWidth={1.6} />
        )}
        <span role="status" className="sr-only">
          {state === "idle" ? "" : label}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {state === "failed" ? "复制失败，请重试" : label}
      </TooltipContent>
    </Tooltip>
  )
}
// Phosphor lightbulb-filament，MIT；见 public/licenses/phosphor-icons.txt。
function ThoughtIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 256 256"
      fill="currentColor"
      aria-hidden="true"
      className="dc-thought-icon"
    >
      <path d="M176,232a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h80A8,8,0,0,1,176,232Zm40-128a87.55,87.55,0,0,1-33.64,69.21A16.24,16.24,0,0,0,176,186v6a16,16,0,0,1-16,16H96a16,16,0,0,1-16-16v-6a16,16,0,0,0-6.23-12.66A87.59,87.59,0,0,1,40,104.5C39.74,56.83,78.26,17.15,125.88,16A88,88,0,0,1,216,104Zm-16,0a72,72,0,0,0-73.74-72c-39,.92-70.47,33.39-70.26,72.39a71.64,71.64,0,0,0,27.64,56.3h0A32,32,0,0,1,96,186v6h24V147.31L90.34,117.66a8,8,0,0,1,11.32-11.32L128,132.69l26.34-26.35a8,8,0,0,1,11.32,11.32L136,147.31V192h24v-6a32.12,32.12,0,0,1,12.47-25.35A71.65,71.65,0,0,0,200,104Z" />
    </svg>
  )
}
function actionIcon(name: string) {
  switch (name) {
    case "Cmd":
    case "Bash":
    case "PowerShell":
      return ComputerTerminal01Icon
    case "Read":
    case "McpReadResource":
      return File01Icon
    case "Write":
    case "Edit":
    case "apply_patch":
    case "TaskUpdate":
    case "NotebookEdit":
      return FileEditIcon
    case "Grep":
    case "Glob":
    case "WebSearch":
    case "ToolSearch":
    case "CapabilitySearch":
    case "SkillSearch":
      return Search01Icon
    case "WebFetch":
      return Globe02Icon
    case "LSP":
      return CodeIcon
    case "Skill":
    case "SkillLoad":
      return BookOpen01Icon
    default:
      return Settings02Icon
  }
}
function upstreamErrorMessage(raw: string): string | undefined {
  let value: unknown = raw.replace(/^API error \d{3}[^:\r\n]*:\s*/, '')
  let message: string | undefined
  // 网关可能把上游 JSON 再编码成 error.message 字符串；只沿明确的 error / message 字段解包。
  for (let depth = 0; depth < 12; depth++) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value) }
      catch { return message }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const object = value as { error?: unknown; message?: unknown }
      if (typeof object.error === 'string' || (object.error && typeof object.error === 'object')) {
        value = object.error
      } else if (typeof object.message === 'string') {
        message = object.message
        value = message
      } else return message
    } else return message
  }
  return message
}

function ErrorNotice({ text, raw, modelAction }: { text: string; raw?: string; modelAction?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const message = open && raw ? upstreamErrorMessage(raw) : undefined
  return (
    <div className="dc-error" role="note">
      <div className="dc-error-line" data-stopped={text === "engine_cancelled" || undefined}>
        <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
        <span>{raw?.trim() ? errorSummary(text) : friendlyError(text)}</span>
        {modelAction && isModelAuthError(text) && modelAction}
        {!!raw?.trim() && <button type="button" className="dc-error-toggle" aria-expanded={open} aria-controls={id} aria-label={open ? "收起错误详情" : "查看错误详情"} onClick={() => setOpen(!open)}>
          详情<HugeiconsIcon icon={ArrowRight01Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
        </button>}
      </div>
      {open && raw?.trim() && <div className="dc-error-details" id={id}>
        <div className="dc-error-heading">原始报错<CopyText text={raw} action="复制原始报错" /></div>
        {message && message !== raw && <p>{message}</p>}
        <pre tabIndex={0} aria-label="原始报错">{raw}</pre>
      </div>}
    </div>
  )
}

const TraceCodeBlock = memo(function TraceCodeBlock({
  title,
  value,
}: {
  title: string
  value: unknown
}) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2)
  // 大记录只跳过高亮，不截断展示或复制内容。
  const highlighted = typeof value !== "string" && text.length <= 16_000
    ? DOMPurify.sanitize(hljs.highlight(text, { language: "json" }).value, {
        ALLOWED_TAGS: ["span"],
        ALLOWED_ATTR: ["class"],
      })
    : undefined
  return (
    <CodeBlock size="sm" className="my-2">
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        {text && (
          <CodeBlockActions>
            <CopyText text={text} action={"复制" + title} />
          </CodeBlockActions>
        )}
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-64" aria-label={title}>
        {highlighted ? <span dangerouslySetInnerHTML={{ __html: highlighted }} /> : text || "（空）"}
      </CodeBlockContent>
    </CodeBlock>
  )
})

export const HistoryReader = createContext<HistoryScope | null>(null)
const TraceVisible = createContext(true)
// 独立于详情读取身份，标题推送不能触发工具输出或折叠步骤重读。
export const ScheduleSubjectContext = createContext<ScheduleSubjects | undefined>(undefined)

function useHistoryDetail<T>(id: string, enabled: boolean,
  load: (channel: DeviceChannel, session: string, id: string, signal: AbortSignal) => Promise<T>) {
  const reader = useContext(HistoryReader)
  const [result, setResult] = useState<HistoryResult<T>>()
  const value = currentHistoryResult(result, reader, id)
  useEffect(() => {
    if (!reader || !enabled || value !== undefined) return
    const controller = new AbortController()
    load(reader.channel, reader.session, id, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ reader, id, value: data }) },
      () => { if (!controller.signal.aborted) setResult({ reader, id, value: null }) }
    )
    return () => controller.abort()
  }, [reader, id, enabled, load, value])
  return { reader, value, retry: () => setResult(undefined) }
}

function readToolDetail(channel: DeviceChannel, session: string, id: string, signal: AbortSignal) {
  return channel.toolDetail(session, id, signal)
}

async function readCreationReceipt(channel: DeviceChannel, session: string, id: string, signal: AbortSignal) {
  const output = await channel.toolOutput(session, id, signal)
  return { receipt: scheduleCreationReceipt(output) }
}

type ViewSchedule = (id: string, opener: HTMLButtonElement) => void

function ScheduleReceiptCard({ id, output, open }: {
  id: string
  output?: string
  open?: ViewSchedule
}) {
  const { t, i18n } = useTranslation("schedule")
  const { value, retry } = useHistoryDetail(id, output === undefined, readCreationReceipt)
  const snapshot = useMemo(() => output === undefined ? undefined : scheduleCreationReceipt(output), [output])
  const plan = output === undefined ? value?.receipt : snapshot
  if (output === undefined && value === null) return <Button type="button" variant="outline" size="sm" onClick={retry}>
    {t("retryReceipt")}
  </Button>
  if (!plan) return null
  return <section data-creation-receipt="schedule" className="my-2 flex w-full max-w-lg flex-col gap-2 rounded-xl border bg-card px-4 py-3 text-card-foreground [overflow-wrap:anywhere]">
    <span className="text-xs text-muted-foreground">{t("title")}</span>
    <strong dir="auto" className="text-sm">{plan.name}</strong>
    {plan.paused && <span className="text-xs text-muted-foreground">{t("pausedAtCreation")}</span>}
    {plan.prompt && <span dir="auto" className="line-clamp-2 text-sm text-muted-foreground">{plan.prompt}</span>}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs">
      <span className="min-w-0 text-muted-foreground">{creationTiming(plan, i18n.language)}</span>
      <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" disabled={!open}
        aria-label={t("viewReceipt") + " · " + plan.name} onClick={event => open?.(plan.id, event.currentTarget)}>
        {t("viewReceipt")}
      </Button>
    </div>
  </section>
}

function ToolDetail({ tool }: { tool: ToolPart }) {
  const visible = useContext(TraceVisible)
  const { reader, value: detail, retry } = useHistoryDetail(tool.id, visible, readToolDetail)
  if (!reader) return null
  if (detail === null) return <Button type="button" size="sm" variant="ghost" onClick={retry}>重试读取工具详情</Button>
  if (!detail) return <small role="status">正在读取工具详情…</small>
  return <>
    {detail.input !== undefined && <TraceCodeBlock title="输入" value={detail.input} />}
    {detail.output !== undefined && <TraceCodeBlock title={tool.truncated ? "输出（节选）" : "输出"} value={detail.output} />}
  </>
}

function Block({
  part,
  live,
  active = false,
  childrenCalls = [],
}: {
  part: ChatPart
  live: boolean
  active?: boolean
  childrenCalls?: ToolPart[]
}) {
  const [toolOpen, setToolOpen] = useState(false)
  const { i18n } = useTranslation("schedule")
  const subjects = useContext(ScheduleSubjectContext)
  if (part.type === "tool_call") {
    const { shown, grouped, expandable, status, notice } = traceToolState(part, childrenCalls, live, active)
    const statusLabel = status === "completed" ? "已完成" : notice || undefined
    const icons = childrenCalls.map((p) => actionIcon(p.name))
    const icon =
      status === "failed"
        ? Alert02Icon
        : icons.length
          ? icons.every((i) => i === icons[0])
            ? icons[0]
            : Settings02Icon
          : actionIcon(part.name)
    const identity = scheduleToolIdentity(shown.name)
    const legacy = scheduleToolAction(shown.name, i18n.language)
    const batch = childrenCalls.length > 1 ? scheduleBatchLabel(childrenCalls, i18n.language, subjects) : undefined
    const { action, target, fullTarget } = childrenCalls.length > 1 && !(batch && part.status === "failed")
      ? { action: batch || "批量执行", target: "" }
      : traceToolSummary(shown, i18n.language, subjects)
    const tooltip = identity || legacy ? shown.name : shown.title
    const Row = expandable ? "details" : "div"
    const Trigger = expandable ? "summary" : "div"
    return (
      <Row
        className="dc-record"
        data-status={status}
        data-live={live && active}
        open={grouped || undefined}
        onToggle={expandable && !grouped
          ? (event) => setToolOpen(event.currentTarget.hasAttribute("open"))
          : undefined}
      >
        <Trigger className="dc-tool-label">
          <span
            className="dc-step-icon"
            role={statusLabel ? "img" : undefined}
            aria-label={statusLabel}
            title={statusLabel}
          >
            <HugeiconsIcon icon={icon} size={18} strokeWidth={1.6} aria-hidden="true" />
          </span>
          <span className="dc-step-copy">
            <span className="dc-step-label" title={grouped ? action : tooltip}>
              {action}
            </span>
            {target && (
              <span className="dc-step-object" title={fullTarget || target}>
                {identity ? <code dir="ltr">{target}</code> : legacy ? <bdi>{target}</bdi> : target}
              </span>
            )}
          </span>
          {status !== "failed" && notice && (
            <small className="dc-step-status" aria-hidden="true">{notice}</small>
          )}
          {expandable && (
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              size={11}
              strokeWidth={1.6}
              className="dc-chevron"
              aria-hidden="true"
            />
          )}
        </Trigger>
        {grouped && (
          <ol className="dc-trace-steps dc-program-steps">
            {childrenCalls.map((c) => (
              <li key={c.id}>
                <Block part={c} live={live} active={active} />
              </li>
            ))}
          </ol>
        )}
        {shown.deferredDetail && grouped && part.status === "failed" && !toolOpen && (
          <Button size="sm" variant="ghost" onClick={() => setToolOpen(true)}>查看程序输出</Button>
        )}
        {shown.deferredDetail && toolOpen && <ToolDetail key={shown.id} tool={shown} />}
        {toolOpen && !grouped && !shown.deferredDetail && shown.input !== undefined && (
          <TraceCodeBlock title="输入" value={shown.input} />
        )}
        {(grouped ? part.status === "failed" : toolOpen) && !shown.deferredDetail && shown.output !== undefined && (
          <TraceCodeBlock
            title={(grouped ? "程序输出" : "输出") + (shown.truncated ? "（节选）" : "")}
            value={shown.output}
          />
        )}
      </Row>
    )
  }
  if (part.type === "thought")
    return (
      <details className="dc-record">
        <summary>
          <ThoughtIcon />
          思考过程
          <ChevronRight className="dc-chevron" aria-hidden="true" size={12} />
        </summary>
        <Body text={part.text} />
      </details>
    )
  if (part.type === "file") return null
  return <p className="text-sm text-muted-foreground">{part.text}</p>
}
function TracePanel({
  label,
  open,
  toggle,
  thought = false,
  working = false,
  children,
}: {
  label: string
  open: boolean
  toggle: () => void
  thought?: boolean
  working?: boolean
  children: ReactNode
}) {
  const id = useId()
  return (
    <div className="dc-trace">
      <button
        type="button"
        className="dc-trace-trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
      >
        {thought && <ThoughtIcon />}
        <span className={working ? "dc-activity-verb" : undefined}>
          {label}
        </span>
        <ChevronRight aria-hidden="true" size={11} />
        <small aria-hidden="true">{open ? "收起" : "展开"}</small>
      </button>
      <div
        id={id}
        role="region"
        aria-label={label}
        className="dc-trace-motion"
        data-open={open}
        inert={!open}
      >
        <div><TraceVisible.Provider value={open}>{children}</TraceVisible.Provider></div>
      </div>
    </div>
  )
}
function TraceGroup({
  parts,
  live,
  active,
  working,
  embedded,
}: {
  parts: ChatPart[]
  live: boolean
  active: boolean
  working: boolean
  embedded: boolean
}) {
  const [manual, setManual] = useState<boolean>()
  const thought = parts.every((p) => p.type === "thought"),
    open = manual ?? (working && !thought)
  const content = thought ? (
    <Body
      text={parts.map((p) => (p.type === "thought" ? p.text : "")).join("")}
    />
  ) : (
    <div className="dc-trace-viewport" data-working={working}>
      <ol className="dc-trace-steps">
        {parts.map(
          (p, i) =>
            !(
              p.type === "tool_call" &&
              p.parentId &&
              parts.some(
                (parent) =>
                  parent.type === "tool_call" &&
                  parent.name === "ExecuteCode" &&
                  !parent.parentId &&
                  parent.id === p.parentId
              )
            ) && (
              <li key={p.type === "tool_call" ? p.id : i}>
                <Block
                  part={p}
                  live={live}
                  active={active}
                  childrenCalls={
                    p.type === "tool_call" &&
                    p.name === "ExecuteCode" &&
                    !p.parentId
                      ? parts.filter(
                          (child): child is ToolPart =>
                            child.type === "tool_call" &&
                            child.parentId === p.id
                        )
                      : undefined
                  }
                />
              </li>
            )
        )}
      </ol>
    </div>
  )
  if (embedded && !thought) return content
  return (
    <TracePanel
      label={thought ? "思考过程" : "执行过程"}
      thought={thought}
      working={working && live}
      open={open}
      toggle={() => setManual(!open)}
    >
      {content}
    </TracePanel>
  )
}
export function PendingGoalMessage({ text }: { text: string }) {
  const { t } = useTranslation("goal")
  return <>
    <div className="dc-date">{new Date().toLocaleDateString()}</div>
    <article className="dc-message" data-role="user" aria-label={t("pendingMessage")}>
      <GoalMessageLabel />
      <UserBubble text={text} />
    </article>
  </>
}

function SteerMetadata({ message, onResend }: { message: Message; onResend?: (message: Message) => void }) {
  const { t } = useTranslation("steer")
  const state = message.steer?.state
  if (!state) return null
  return <>
    <span role="status" className="dc-steer" title={t(state + "Hint")}>{t(state)}</span>
    {state === "deferred" && onResend && (
      <Button type="button" variant="link" size="xs" className="h-auto max-w-full whitespace-normal p-0 text-xs" onClick={() => onResend(message)}>
        {t("sendAsNew")}
      </Button>
    )}
  </>
}

export function ChatMessage({
  message,
  modelAction,
  pending,
  extras,
  fileActions,
  showDelivery,
  continued,
  live,
  active,
  onReuse,
  onResend,
  onQuote,
  onFork,
  onViewSchedule,
}: {
  message: Message
  modelAction?: ReactNode
  pending?: { preview: boolean; footer: ReactNode }
  extras?: ReactNode
  fileActions?: ChatFileActions
  showDelivery?: boolean
  continued: boolean
  live: boolean
  active: boolean
  onReuse?: (text: string) => void
  onResend?: (message: Message) => void
  onQuote?: (quote: MessageQuote) => void
  onFork?: (answer: string) => void
  onViewSchedule?: ViewSchedule
}) {
  // 用户正在读详情时，回复结束也不把这段记录移进新的折叠容器。
  const [reading, setReading] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const { reader, value: steps, retry } = useHistoryDetail(message.id, historyOpen && !!message.deferredSteps, readSteps)
  const loaded = message.deferredSteps ? steps : undefined
  const m = loaded ? { ...message, parts: loaded } : message
  const deferred = !!message.deferredSteps && !loaded
  const user = m.role === "user",
    split = user || reading ? 0 : finalReplyIndex(m, continued)
  const inHistory = (i: number) =>
    i < split && ["text", "tool_call", "thought"].includes(m.parts[i].type)
  const history: ReactNode[] = [],
    visible: ReactNode[] = []
  let userTextIndex = 0
  for (let i = 0; i < m.parts.length; i++) {
    const part = m.parts[i],
      start = i,
      embedded = inHistory(i),
      target = embedded ? history : visible
    if (part.type === "error") {
      visible.push(<ErrorNotice key={start} text={part.text} raw={part.raw}
        modelAction={i === m.parts.length - 1 ? modelAction : undefined} />)
      continue
    }
    if (part.type === "text") {
      target.push(user ? (
        <UserBubble key={"text:" + userTextIndex++} text={part.text} />
      ) : (
        <MarkdownFileOpen.Provider key={start} value={fileActions?.open}>
          <Body text={part.text} answer={!embedded} streaming={active && i === m.parts.length - 1} />
        </MarkdownFileOpen.Provider>
      ))
      continue
    }
    if (part.type === "file") {
      if (!user) {
        const cards = [<ChatFileCard key={i} file={part.file} actions={fileActions} />]
        for (let next = m.parts[i + 1]; next?.type === "file"; next = m.parts[i + 1]) {
          i++
          cards.push(<ChatFileCard key={i} file={next.file} actions={fileActions} />)
        }
        visible.push(<div className="dc-assistant-files" key={start}>{cards}</div>)
      }
      continue
    }
    if (!user && (part.type === "tool_call" || part.type === "thought")) {
      while (
        i + 1 < m.parts.length &&
        ["tool_call", "thought"].includes(m.parts[i + 1].type)
      )
        i++
      target.push(
        <TraceGroup
          key={start}
          parts={m.parts.slice(start, i + 1)}
          embedded={embedded}
          active={active}
          working={active && i === m.parts.length - 1}
          live={live}
        />
      )
    } else
      target.push(<Block key={start} part={part} live={live} />)
  }
  if (!user && m.parts.length > 0 && !hasReplyContent(m)) {
    return <div className="dc-message" data-message-id={m.id} data-role="system" tabIndex={-1}>{visible}</div>
  }
  const time = user ? m.at : (m.endedAt ?? m.at)
  const date = time === undefined ? undefined : new Date(time)
  const fullTime = date?.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
  const seconds =
    !user && m.endedAt !== undefined && m.startedAt !== undefined
      ? Math.max(0, Math.round((m.endedAt - m.startedAt) / 1000))
      : undefined
  const hours = Math.floor((seconds ?? 0) / 3600),
    minutes = Math.floor((seconds ?? 0) / 60) % 60,
    rest = (seconds ?? 0) % 60
  const elapsed =
    seconds === undefined
      ? undefined
      : seconds === 0
        ? "不到 1 秒"
        : hours
          ? hours + "小时" + (minutes ? minutes + "分钟" : "")
          : (minutes ? minutes + "分钟" : "") + (rest ? rest + "秒" : "")
  const copyBody = m.parts
    .slice(historyOpen ? 0 : split)
    .flatMap((p) => (p.type === "text" ? [p.text] : []))
    .join("\n\n")
  return (
    <article
      data-message-id={pending?.preview ? undefined : m.id}
      tabIndex={-1}
      ref={(row) => {
        if (!row || split) return
        const toggle = () => setReading(!!row.querySelector("details[open]"))
        row.addEventListener("toggle", toggle, true)
        return () => row.removeEventListener("toggle", toggle, true)
      }}
      className="dc-message"
      data-role={m.role}
      data-user-files={user && m.hasFiles || undefined}
      aria-label={pending?.preview ? "待回显消息" : user ? "你" : "助手"}
    >
      {(split > 0 || deferred) && (
        <TracePanel
          label="执行过程"
          open={historyOpen}
          toggle={() => setHistoryOpen(!historyOpen)}
        >
          {deferred && historyOpen && (steps === null ? <Button type="button" size="sm" variant="ghost" onClick={retry}>重试读取执行过程</Button>
            : <small role="status">{reader ? "正在读取执行过程…" : "等待会话同步…"}</small>)}
          {history}
        </TracePanel>
      )}
      {user && m.hasFiles && <div className="dc-user-files">{m.parts.filter(p => p.type === "file").map((p, i) => <ChatFileCard key={i} file={p.file} actions={fileActions} userAttachment />)}</div>}
      {extras}
      {user && m.id.startsWith("u-goal-") && !!m.text && <GoalMessageLabel />}
      {visible}
      {scheduleCreationCalls(m).map(call => <ScheduleReceiptCard key={call.id} {...call} open={onViewSchedule} />)}
      {showDelivery && !!m.delivered?.length && <ChatDeliveries files={m.delivered} actions={fileActions} />}
      {pending ? pending.footer : !active && (date || copyBody || m.steer?.state) && (
        <footer className="dc-footer">
          {user && m.steer?.state && <SteerMetadata message={m} onResend={onResend} />}
          <span className="dc-footer-info">
            {date && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <time
                      dateTime={date.toISOString()}
                      tabIndex={0}
                      aria-label={fullTime}
                    />
                  }
                >
                  {!user &&
                    m.endedAt !== undefined &&
                    (continued ? "本段结束于 " : "结束于 ")}
                  {date.toLocaleTimeString("zh-CN", {
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                  })}
                </TooltipTrigger>
                <TooltipContent side="bottom" align={user ? "end" : "start"}>
                  {fullTime}
                </TooltipContent>
              </Tooltip>
            )}
            {elapsed && <span className="dc-duration">用时 {elapsed}</span>}
          </span>
          {(copyBody || !user) && (
            <span
              className="dc-footer-actions"
              role="group"
              aria-label="消息操作"
            >
              {m.quoteSource && (
                <FooterAction
                  label="引用消息"
                  icon={QuoteIcon}
                  onClick={onQuote ? () => onQuote(m.quoteSource!) : undefined}
                  unavailable="当前连接不可添加引用"
                />
              )}
              {copyBody && <CopyText text={copyBody} />}
              {user ? (
                <FooterAction
                  label="编辑后重新发送"
                  icon={Edit02Icon}
                  onClick={
                    onReuse && !m.parts.some((p) => p.type === "file")
                      ? () => onReuse(copyBody)
                      : undefined
                  }
                  unavailable={
                    m.parts.some((p) => p.type === "file")
                      ? "当前无法复用附件"
                      : "当前无法编辑草稿"
                  }
                />
              ) : (
                <FooterAction
                  label="提交反馈"
                  icon={Comment01Icon}
                  unavailable="请在客户端提交反馈"
                />
              )}
              {onFork && !!forkable(m, continued) && (
                <FooterAction label="从此处分叉对话" icon={GitForkIcon} onClick={() => onFork(m.id)} />
              )}
            </span>
          )}
        </footer>
      )}
    </article>
  )
}

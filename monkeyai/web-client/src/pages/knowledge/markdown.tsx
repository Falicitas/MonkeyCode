import { memo, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { HugeiconsIcon } from "@hugeicons/react"
import { TextWrapIcon } from "@hugeicons/core-free-icons"
import DOMPurify from "dompurify"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { parseKnowledgeMarkdown } from "@/lib/knowledge-markdown"
import { autoPreviewLength, documentTextChunks, type KnowledgeClient } from "@/lib/knowledge"
import { CopyText } from "../client/device-chat-message"

export const PlainText = memo(function PlainText({ text }: { text: string }) {
  const chunks = documentTextChunks(text)
  if (chunks.length === 1) return text
  // 行内块之间只产生软折行，跨段复制时不额外插入换行符。
  return chunks.map((part, index) => {
    const lines = Math.ceil(part.length / 90) + (part.match(/\r\n?|\n/g)?.length ?? 0)
    return (
      <span
        key={index}
        className="inline-block w-full align-top [content-visibility:auto]"
        style={{ containIntrinsicBlockSize: "auto " + lines + "lh" }}
      >
        {part}{index === chunks.length - 1 && /[\r\n]$/.test(part) && <br />}
      </span>
    )
  })
})

function CodeWrapButton() {
  const [wrap, setWrap] = useState(false)
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      data-kb-wrap=""
      aria-label="自动换行"
      aria-pressed={wrap}
      title={wrap ? "取消自动换行" : "自动换行"}
      className="aria-pressed:bg-accent aria-pressed:text-foreground"
      onClick={() => setWrap((current) => !current)}
    >
      <HugeiconsIcon icon={TextWrapIcon} className="size-3.5" aria-hidden="true" />
    </Button>
  )
}

type ImageScope = { client: KnowledgeClient; kb: string }
type Parsed = ReturnType<typeof parseKnowledgeMarkdown>

function DocumentImage({ client, kb, path, alt, linked }: ImageScope & Parsed["images"][number] & { linked: boolean }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<{ url: string; name: string } | null>()
  const [attempt, retry] = useState(0)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    let observer: IntersectionObserver | undefined
    async function load() {
      observer?.disconnect()
      try {
        const { name, blob } = await client.image(kb, path, controller.signal)
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        setImage({ url, name })
      } catch {
        if (!controller.signal.aborted) setImage(null)
      }
    }
    if (!attempt && anchor.current && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) void load()
      })
      observer.observe(anchor.current)
    } else void load()
    return () => {
      observer?.disconnect()
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [client, kb, path, attempt])

  const picture = image && <img alt={alt} src={image.url} className="block h-auto max-w-full rounded-md" onError={() => setImage(null)} />
  return (
    <span ref={anchor} className="inline-block max-w-full align-top">
      {image ? linked ? picture : (
        <>
          <button type="button" aria-label={"放大查看：" + alt} onClick={() => setOpen(true)}
            className="block max-w-full cursor-zoom-in rounded-md focus-visible:outline-ring">
            {picture}
          </button>
          {open && (
            <Dialog open onOpenChange={setOpen}>
              <DialogContent className="grid-cols-1 gap-3 p-4 sm:max-w-[90vw]">
                <div className="flex items-center gap-3 pe-12">
                  <DialogTitle className="min-w-0 flex-1 truncate" title={alt}>{alt}</DialogTitle>
                  <a href={image.url} download={image.name} className="shrink-0 text-primary underline underline-offset-4">下载图片</a>
                </div>
                <img alt={alt} src={image.url} className="mx-auto max-h-[75dvh] max-w-full object-contain" />
              </DialogContent>
            </Dialog>
          )}
        </>
      ) : image === null && !linked ? (
        <button type="button" className="text-sm text-muted-foreground underline underline-offset-4"
          onClick={() => { setImage(undefined); retry(n => n + 1) }}>{alt} · 图片加载失败，重试</button>
      ) : <span className="text-sm text-muted-foreground">{alt} · {image === null ? "图片不可用" : "正在加载图片…"}</span>}
    </span>
  )
}

const inline = ["br", "strong", "em", "del", "a", "code", "span"]
const links = /^(?:https?:[/][/]|mailto:)/i
function render(input: string | Parsed, kb: string, client: KnowledgeClient) {
  try {
    const { html, blocks, images } = typeof input === "string" ? parseKnowledgeMarkdown(input, kb) : input
    const root = DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: [
        ...inline,
        "div",
        "p",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "ol",
        "ul",
        "li",
        "input",
        "blockquote",
        "hr",
      ],
      ALLOWED_ATTR: ["href", "start", "data-block", "data-kb-image", "type", "checked", "disabled"],
      ADD_URI_SAFE_ATTR: ["start", "data-block", "data-kb-image", "type"],
      ALLOWED_URI_REGEXP: links,
    })
    // 只保留解析器生成的任务状态，不将正文中的表单控件挂到页面。
    for (const input of root.querySelectorAll("input")) {
      if (!input.matches('input[type="checkbox"][disabled]:first-child') ||
        !input.matches("li > input, li > p:first-child > input")) {
        input.remove()
        continue
      }
      const done = input.hasAttribute("checked")
      const mark = document.createElement("span")
      mark.className = "kb-task-mark"
      mark.setAttribute("role", "img")
      mark.setAttribute("aria-label", done ? "已完成" : "未完成")
      mark.toggleAttribute("data-done", done)
      input.closest("li")?.classList.add("kb-task-item")
      input.replaceWith(mark)
    }
    const actions = []
    for (const slot of root.querySelectorAll("div[data-block]")) {
      const index = Number(slot.getAttribute("data-block"))
      const block = blocks[index]
      if (!block) continue
      if (block.type === "code") {
        const pre = document.createElement("pre")
        pre.textContent = block.text
        slot.append(pre)
      } else {
        slot.append(
          DOMPurify.sanitize(block.html, {
            RETURN_DOM_FRAGMENT: true,
            ALLOWED_TAGS: [
              ...inline,
              "table",
              "thead",
              "tbody",
              "tr",
              "th",
              "td",
            ],
            ALLOWED_ATTR: ["href", "data-kb-image"],
            ADD_URI_SAFE_ATTR: ["data-kb-image"],
            ALLOWED_URI_REGEXP: links,
          }),
        )
      }
      const code = block.type === "code"
      slot.setAttribute("tabindex", "0")
      slot.setAttribute("aria-label", code ? "代码块" : "表格")
      const bar = document.createElement("div")
      bar.className = "sticky start-0 flex items-center justify-between gap-2 py-1 text-xs text-muted-foreground select-none"
      slot.prepend(bar)
      // 富文本只取净化后的表格，不把原始 HTML 或操作栏写入剪贴板。
      const table = code ? undefined : slot.querySelector("table")?.outerHTML
      actions.push(createPortal(
        <>
          <span className="min-w-0 flex-1 truncate" dir="auto">{code ? block.language || "代码" : "表格"}</span>
          {code && <CodeWrapButton />}
          <CopyText
            markdown
            action={code ? "复制代码" : "复制表格"}
            text={block.text}
            html={table}
          />
        </>,
        bar,
        String(index),
      ))
    }
    for (const slot of root.querySelectorAll("span[data-kb-image]")) {
      const index = Number(slot.getAttribute("data-kb-image"))
      const image = images[index]
      if (!image) continue
      slot.replaceChildren()
      actions.push(createPortal(
        <DocumentImage {...image} kb={kb} client={client} linked={Boolean(slot.closest("a[href]"))} />,
        slot,
        "image-" + index,
      ))
    }
    for (const link of root.querySelectorAll("a[href]")) {
      link.setAttribute("target", "_blank")
      link.setAttribute("rel", "noopener noreferrer")
    }
    // 保留原节点，使复制按钮的挂载点与可见正文始终是同一份 DOM。
    const content = document.createElement("div")
    content.className = "kb-markdown"
    content.append(root)
    return { content, actions }
  } catch {
    return null
  }
}

type Body = ReturnType<typeof render>

function Formatted({ body, text }: { body: Body; text: string }) {
  if (!body) return (
    <>
      <p role="status" className="mb-2 text-sm text-muted-foreground">未能完成排版，以下显示原文。</p>
      <div className="whitespace-pre-wrap"><PlainText text={text} /></div>
    </>
  )
  return (
    <>
      <div ref={(el) => {
        if (el) el.replaceChildren(body.content)
      }} />
      {body.actions}
    </>
  )
}

type MarkdownProps = ImageScope & { text: string }

function LongMarkdown({ text, kb, client }: MarkdownProps) {
  const [result, setResult] = useState<MarkdownProps & { body: Body }>()
  useEffect(() => {
    let worker: Worker | undefined
    let stopped = false
    function stop() {
      stopped = true
      worker?.terminate()
    }
    function finish(parsed: Parsed | null) {
      if (stopped) return
      stop()
      setResult({ text, kb, client, body: parsed && render(parsed, kb, client) })
    }
    try {
      worker = new Worker(new URL("./markdown.worker.ts", import.meta.url), { type: "module" })
      worker.onmessage = (event: MessageEvent<Parsed | null>) => finish(event.data)
      worker.onmessageerror = () => finish(null)
      worker.onerror = (event) => {
        event.preventDefault()
        finish(null)
      }
      worker.postMessage({ text, kb })
    } catch {
      finish(null)
    }
    return stop
  }, [text, kb, client])
  if (result?.text !== text || result.kb !== kb || result.client !== client)
    return <p role="status" className="text-sm text-muted-foreground">正在排版长文…</p>
  return <Formatted body={result.body} text={text} />
}

export const Markdown = memo(function Markdown({ text, kb, client }: MarkdownProps) {
  const body = useMemo(() => text.length <= autoPreviewLength ? render(text, kb, client) : undefined, [text, kb, client])
  return body === undefined ? <LongMarkdown text={text} kb={kb} client={client} /> : <Formatted body={body} text={text} />
})

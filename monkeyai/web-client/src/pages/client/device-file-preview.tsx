import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, Copy01Icon, File01Icon, HorizontalResizeIcon, Maximize01Icon, RefreshIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import DOMPurify from "dompurify"
import hljs from "highlight.js/lib/common"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { fileDocument } from "@/lib/canvas-page-document"
import { writeClipboard } from "@/lib/clipboard"
import type { DeviceChannel } from "@/lib/device-connection"
import { markdownImages, previewUrl, readFilePreview, type FilePreview } from "@/lib/device-file-preview"
import type { ChatFileActions } from "./device-chat-files"
import { ChatMarkdownBody, MarkdownFileOpen, MarkdownImage } from "./device-chat-message"

type Props = {
  channel: DeviceChannel
  session: string
  path: string
  line?: number
  actions?: ChatFileActions
  back: ReactNode
  save: ReactNode
}

function FileSource({ path, content, line, plain }: { path: string; content: string; line?: number; plain?: boolean }) {
  const selected = useRef<HTMLElement>(null)
  const [copy, setCopy] = useState<"done" | "failed">()
  useEffect(() => {
    if (!copy) return
    const timer = window.setTimeout(() => setCopy(undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [copy])
  const language = path.split("/").at(-1)!.split(".").at(-1)!.toLowerCase()
  const source = useMemo(() => {
    const text = content.replaceAll("\r\n", "\n")
    const count = (text.match(/\n/g)?.length ?? 0) + 1
    const numbers = count <= 20_000 ? Array.from({ length: count }, (_, i) => i + 1).join("\n") : null
    if (line && line <= count) {
      const lines = text.split("\n")
      return { count, numbers, code: <pre>{lines.slice(0, line - 1).join("\n")}{line > 1 && "\n"}
        <mark ref={selected}>{lines[line - 1]}</mark>{line < count && "\n"}{lines.slice(line).join("\n")}</pre> }
    }
    const html = !plain && text.length <= 64 * 1024 && hljs.getLanguage(language)
      ? DOMPurify.sanitize(hljs.highlight(text, { language }).value, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"] }) : ""
    return { count, numbers, code: html ? <pre dangerouslySetInnerHTML={{ __html: html }} /> : <pre>{text}</pre> }
  }, [content, language, line, plain])
  useEffect(() => {
    const mark = selected.current
    const scroller = mark?.closest(".df-source-scroll")
    if (mark && scroller) scroller.scrollTop += mark.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2
  }, [source])
  return <div className="df-source">
    <div className="df-source-bar"><span>{language.toUpperCase()}</span>{source.count} 行
      <Button className="ml-auto" variant="ghost" size="icon-xs" aria-label="复制内容"
        onClick={() => void writeClipboard(content).then(() => setCopy("done"), () => setCopy("failed"))}>
        <HugeiconsIcon icon={copy === "done" ? Tick02Icon : copy === "failed" ? Alert02Icon : Copy01Icon} size={14} />
      </Button>
    </div>
    <div className="df-source-scroll" tabIndex={0} dir="ltr">
      {source.numbers && <pre aria-hidden="true">{source.numbers}</pre>}{source.code}
    </div>
  </div>
}

function HtmlFile({ channel, session, path, content }: Pick<Props, "channel" | "session" | "path"> & { content: string }) {
  const [page, setPage] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void fileDocument(channel, session, path, content, signal).then(
      value => { if (!signal.aborted) setPage(value) },
      () => { if (!signal.aborted) setPage("") },
    )
    return () => controller.abort()
  }, [channel, session, path, content])
  if (page === "") return <FileSource path={path} content={content} />
  return page ? <iframe className="df-document" sandbox="" referrerPolicy="no-referrer" title={path} srcDoc={page} /> : null
}

function ImageFile({ url, name, widthFit, onError }: { url: string; name: string; widthFit: boolean; onError(): void }) {
  return <div className="df-image" data-fit={widthFit ? "width" : "window"}>
    <Dialog>
      <DialogTrigger className="cursor-zoom-in"><img alt={name} src={url} onError={onError} /></DialogTrigger>
      <DialogContent className="w-auto max-w-[95vw] overflow-auto p-0 sm:max-w-[95vw]">
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <img alt={name} src={url} className="max-w-none" />
      </DialogContent>
    </Dialog>
  </div>
}

function useFilePreview(channel: DeviceChannel, session: string, path: string, revision = 0) {
  const [loaded, setLoaded] = useState<{ channel: DeviceChannel; path: string; data: FilePreview; url?: string }>()
  const failed = () => setLoaded({ channel, path, data: { kind: "unavailable" } })
  useEffect(() => {
    setLoaded(undefined)
    if (!path || !channel.download) return
    const controller = new AbortController()
    const { signal } = controller
    void readFilePreview(channel.download, session, path, signal).then(async data => {
      const url = "blob" in data ? await previewUrl(data.blob, signal) : undefined
      if (!signal.aborted) setLoaded({ channel, path, data, url })
    }).catch(() => { if (!signal.aborted) failed() })
    return () => controller.abort()
  }, [channel, session, path, revision])
  const current = loaded?.channel === channel && loaded.path === path ? loaded : undefined
  return { data: current?.data, url: current?.url, failed }
}

function DocumentImage({ read, path, alt }: { read: ReturnType<typeof markdownImages>; path: string; alt: string }) {
  const element = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!active || !entry.isIntersecting) return
      observer.disconnect()
      void read(path).then(value => { if (active) setUrl(value) })
    })
    if (element.current) observer.observe(element.current)
    return () => { active = false; observer.disconnect() }
  }, [read, path])
  return <span ref={element} className="inline-block max-w-full">{url ? <img alt={alt} src={url} /> : alt}</span>
}

// 下载完成后，解析、公式和代码块仍可能在 React 渲染期间抛错。仅降级当前这次读取。
class MarkdownBoundary extends Component<{ children: ReactNode; onFailure(): void }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onFailure() }
  render() { return this.state.failed ? null : this.props.children }
}

function MarkdownImages({ channel, session, children }: Pick<Props, "channel" | "session"> & { children: ReactNode }) {
  const [read, setRead] = useState<ReturnType<typeof markdownImages>>()
  useEffect(() => {
    if (!channel.download) return
    const controller = new AbortController()
    const load = markdownImages(channel.download, session, controller.signal)
    setRead(() => load)
    return () => controller.abort()
  }, [channel, session])
  return <MarkdownImage.Provider value={read && ((path, alt) => <DocumentImage read={read} path={path} alt={alt} />)}>
    {children}
  </MarkdownImage.Provider>
}

export function DeviceFilePreview({ channel, session, path, line, actions, back, save }: Props) {
  const [revision, refresh] = useState(0)
  const [widthFit, setWidthFit] = useState(false)
  const [mode, setMode] = useState(line ? "content" : "preview")
  const [brokenMarkdown, setBrokenMarkdown] = useState<FilePreview>()
  const { data, url, failed } = useFilePreview(channel, session, path, revision)
  const name = path.split("/").at(-1)!
  const plain = data?.kind === "markdown" && data === brokenMarkdown
  const modes = !plain && (data?.kind === "markdown" || data?.kind === "html")
  return <Tabs value={mode} onValueChange={value => setMode(String(value))} className="min-h-0 flex-1 flex-col gap-0">
    <div className="df-toolbar" aria-busy={!data}>
      {back}<strong title={path} className="flex-1">{name}</strong>
      {modes && <TabsList aria-label="文件查看方式" className="df-modes">
        <TabsTrigger value="preview">预览</TabsTrigger><TabsTrigger value="content">内容</TabsTrigger>
      </TabsList>}
      {data?.kind === "image" && <Button variant="ghost" size="icon-xs" aria-label={widthFit ? "适应窗口" : "适应宽度"} onClick={() => setWidthFit(value => !value)}>
        <HugeiconsIcon icon={widthFit ? Maximize01Icon : HorizontalResizeIcon} size={15} />
      </Button>}
      <Button variant="ghost" size="icon-xs" aria-label="刷新文件" disabled={!data} onClick={() => refresh(n => n + 1)}>
        <HugeiconsIcon icon={RefreshIcon} size={15} className={data ? undefined : "animate-spin motion-reduce:animate-none"} />
      </Button>
      {save}
    </div>
    {modes && <>
      <TabsContent value="preview" className="min-h-0 overflow-auto">
        {data.kind === "html" ? <HtmlFile channel={channel} path={path} session={session} content={data.content} /> :
          <div className="df-markdown">
            <MarkdownFileOpen.Provider value={actions && (file => {
              const relative = !/^(?:[\\/]|~[\\/]|file:|[a-z]:[\\/])/i.test(file.target)
              return actions.open(relative ? { ...file, target: path.slice(0, path.lastIndexOf("/") + 1) + file.target } : file)
            })}>
              <MarkdownBoundary onFailure={() => setBrokenMarkdown(data)}>
                <MarkdownImages channel={channel} session={session}>
                  <ChatMarkdownBody text={data.content} source={path} />
                </MarkdownImages>
              </MarkdownBoundary>
            </MarkdownFileOpen.Provider>
          </div>}
      </TabsContent>
      <TabsContent value="content" className="min-h-0"><FileSource path={path} content={data.content} line={line} /></TabsContent>
    </>}
    {(plain || data?.kind === "text") && <FileSource path={path} content={data.content} line={line} plain={plain} />}
    {data?.kind === "unavailable" && <HugeiconsIcon className="m-auto text-muted-foreground" icon={File01Icon} size={28} aria-hidden="true" />}
    {data?.kind === "image" && url && <ImageFile url={url} name={name} widthFit={widthFit} onError={failed} />}
    {data?.kind === "video" && <video controls playsInline src={url} className="min-h-0 flex-1 object-contain" onError={failed} />}
    {data?.kind === "audio" && <audio controls src={url} className="m-auto max-w-full" onError={failed} />}
    {data?.kind === "pdf" && <iframe className="df-document min-h-0 flex-1" title={name} src={url} />}
  </Tabs>
}

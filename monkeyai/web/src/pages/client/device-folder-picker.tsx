import { useEffect, useRef, useState, type RefObject } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { FolderPage } from "@/lib/device-sidebar-actions"
import type { ReadFolder } from "./device-sidebar-dialog"

export function DeviceFolderPicker({
  device,
  initial,
  read,
  onFinish,
  returnFocus,
}: {
  device: string
  initial: string
  read: ReadFolder
  onFinish: (path: string | null) => void
  returnFocus?: RefObject<HTMLButtonElement | null>
}) {
  const [open, setOpen] = useState(true)
  const selection = useRef<string | null>(null)
  const [input, setInput] = useState(initial)
  const [query, setQuery] = useState<{
    path: string
    offsets: number[]
    revision?: string
  }>({ path: initial, offsets: [0] })
  const [page, setPage] = useState<FolderPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    void read(query.path, query.offsets.at(-1), query.revision)
      .then((next) => {
        if (!active) return
        setPage(next)
        setInput(next.path)
      })
      .catch((e: unknown) => {
        if (active)
          setError(e instanceof Error ? e.message : "无法读取设备目录。")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [read, query])
  function browse(path: string, offsets = [0], revision?: string) {
    setLoading(true)
    setPage(null)
    setInput(path)
    setError("")
    setQuery({ path, offsets, revision })
  }
  function finish(path: string | null) {
    selection.current = path
    setOpen(false)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setOpen(false)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onFinish(selection.current)
      }}
    >
      <DialogContent className="sm:max-w-xl" finalFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle>选择文件夹</DialogTitle>
          <DialogDescription>
            在 {device} 上选择任务的工作目录。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (input && !loading) browse(input)
          }}
        >
          <Input
            aria-label="设备文件夹路径"
            placeholder="输入设备上的文件夹路径"
            autoComplete="off"
            spellCheck={false}
            disabled={loading}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={loading || !input}>
            打开
          </Button>
        </form>
        <nav aria-label="目录位置" className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => browse("")}
          >
            用户目录
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || !page?.parent}
            onClick={() => page?.parent && browse(page.parent)}
          >
            上一级
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => browse(page?.path ?? query.path)}
          >
            刷新
          </Button>
        </nav>
        <div
          className="h-64 overflow-y-auto rounded-md border"
          aria-busy={loading}
        >
          {loading ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              正在读取目录…
            </p>
          ) : error ? (
            <p role="alert" className="p-4 text-sm text-destructive">
              {error}
            </p>
          ) : (
            <ul aria-label="文件夹">
              {page?.entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="w-full truncate px-3 py-2 text-left hover:bg-accent"
                    title={entry.path}
                    onClick={() => browse(entry.path)}
                  >
                    {entry.name}
                  </button>
                </li>
              ))}
              {!page?.entries.length && (
                <li className="p-4 text-sm text-muted-foreground">
                  此目录没有子文件夹。
                </li>
              )}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || query.offsets.length < 2}
            onClick={() =>
              browse(query.path, query.offsets.slice(0, -1), query.revision)
            }
          >
            上一页
          </Button>
          <span className="text-sm text-muted-foreground">
            第 {query.offsets.length} 页
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || page?.nextOffset == null}
            onClick={() => {
              if (page?.nextOffset != null)
                browse(
                  page.path,
                  [...query.offsets, page.nextOffset],
                  page.revision
                )
            }}
          >
            下一页
          </Button>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => finish(null)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={loading || !page || input !== page.path}
            onClick={() => {
              if (page && input === page.path) finish(page.path)
            }}
          >
            选择此文件夹
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

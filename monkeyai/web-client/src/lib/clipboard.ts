export async function writeClipboard(text: string, html?: string): Promise<void> {
  const clipboard = navigator.clipboard
  if (html && typeof ClipboardItem === "function" && clipboard?.write) {
    try {
      await clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      })])
      return
    } catch {
      // 不支持 HTML 写入时仍可复制原文。
    }
  }
  if (clipboard?.writeText) return clipboard.writeText(text)

  // 普通 HTTP 没有异步剪贴板。仅在本次点击内同步处理 copy，不移动焦点或改变选区。
  let written = false
  function onCopy(event: ClipboardEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.clipboardData) return
    event.clipboardData.setData("text/plain", text)
    written = true
  }
  document.addEventListener("copy", onCopy, { capture: true })
  try {
    if (!document.execCommand?.("copy") || !written) throw new Error("复制失败")
  } finally {
    document.removeEventListener("copy", onCopy, { capture: true })
  }
}

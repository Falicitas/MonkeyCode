import type { CanvasSnapshot } from "./device-canvas"
import type { DeviceChannel } from "./device-connection"
import { isRecord } from "./device-models.ts"

export const presentationFile = "presentation.pptx"

// 与执行端的清单规则一致：只取已编页的可见 HTML，不按画布坐标推测顺序。
export function slideDeck(snapshot: CanvasSnapshot) {
  const slides = snapshot.items.filter(node => node.type === "html" && node.slideIndex !== undefined)
    .sort((a, b) => a.slideIndex! - b.slideIndex!)
  const ready = slides.length > 0 && slides.every((node, index) => {
    const raw = snapshot.rawNodes?.get(node.id)
    return node.slideIndex === index + 1 && !node.busy && !node.empty && !!node.source && !!raw && raw.draft !== true
  })
  return { count: slides.length, ready, revision: snapshot.revision }
}

export type DeckReport = {
  status: "passed" | "warning" | "failed" | "unavailable"
  count: number
  checked: number
  digest: string
  issues: { slide: number; message: string }[]
}

export function deckReport(result: unknown, count: number): DeckReport {
  if (!isRecord(result) || result.workspacePath !== presentationFile || result.slideCount !== count ||
    !Number.isSafeInteger(count) || count < 1 || !isRecord(result.validation)) throw new Error("演示文稿回执无效")
  const { version, status, checkedSlides, totalSlides, outputDigest, issues } = result.validation
  if (version !== 1 || (status !== "passed" && status !== "warning" && status !== "failed" && status !== "unavailable") ||
    totalSlides !== count || typeof checkedSlides !== "number" || !Number.isSafeInteger(checkedSlides) || checkedSlides < 0 || checkedSlides > count ||
    typeof outputDigest !== "string" || !/^[0-9a-f]{64}$/.test(outputDigest) || !Array.isArray(issues) ||
    (status === "passed" && (checkedSlides !== count || result.validationAccepted !== true)) ||
    (status === "warning" && checkedSlides !== count)) throw new Error("排版校验未确认")
  return {
    status, count, checked: checkedSlides, digest: outputDigest,
    issues: issues.filter(isRecord).flatMap(issue => typeof issue.message === "string" && typeof issue.slide === "number" &&
      Number.isSafeInteger(issue.slide) && issue.slide >= 0 && issue.slide <= count
      ? [{ slide: issue.slide, message: issue.message }] : []),
  }
}

export async function readPresentation(channel: DeviceChannel, session: string, signal: AbortSignal, report?: DeckReport) {
  signal.throwIfAborted()
  if (!session || !channel.download) throw new Error("当前会话无法下载")
  if (report && report.status !== "passed" && report.status !== "warning") throw new Error("排版校验未通过")
  // 只下载当前会话固定交付路径。找不到文件时不触发导出或读取其他路径。
  const blob = await channel.download(session, presentationFile, undefined, signal)
  signal.throwIfAborted()
  if (!blob.size) throw new Error("演示文稿为空")
  if (report) {
    const data = await blob.arrayBuffer()
    const bytes = crypto.subtle ? new Uint8Array(await crypto.subtle.digest("SHA-256", data))
      : (await import("@noble/hashes/sha2.js")).sha256(new Uint8Array(data))
    const digest = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")
    if (digest !== report.digest) throw new Error("交付文件已变化")
  }
  signal.throwIfAborted()
  channel.connectionSignal?.throwIfAborted()
  return blob
}

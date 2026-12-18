import type { DeviceChannel } from "./device-connection"
import { designTypes, type DesignCategory } from "./device-design.ts"
import { isRecord } from "./device-models.ts"
import { designResource, zh, type DesignResource } from "./design-resources.ts"

type Read = NonNullable<DeviceChannel["readDesign"]>
export type DesignTemplate = DesignResource<"template"> & {
  description: string
  previewUrl?: string
  previewVideoUrl?: string
  examplePrompt?: string
}
const queries = {
  poster: { mode: "image", category: "posters-typography" },
  logo: { mode: "image", category: "logo" },
  image: { mode: "image", category: "products-ecommerce" },
  prototype: { mode: "prototype" }, pptx: { mode: "deck" }, video: { mode: "video" },
}

function template(raw: unknown): DesignTemplate | undefined {
  if (!isRecord(raw)) return
  const name = zh(raw.localizedTitle) || zh(raw.localizedLabel) || raw.name
  const item = designResource({ ...raw, name }, "template")
  if (!item) return
  return {
    ...item,
    description: zh(raw.localizedDescription) || (typeof raw.description === "string" ? raw.description : ""),
    previewUrl: typeof raw.previewUrl === "string" ? raw.previewUrl : undefined,
    previewVideoUrl: typeof raw.previewVideoUrl === "string" ? raw.previewVideoUrl : undefined,
    examplePrompt: typeof raw.examplePrompt === "string" ? raw.examplePrompt : undefined,
  }
}

export async function templatePage(read: Read, category: DesignCategory, page: number, prior: DesignTemplate[], signal: AbortSignal) {
  const result = await read("design_catalog", {
    designType: designTypes[category], resource: "template", ...queries[category], query: "", pageSize: 5, page,
  }, signal)
  signal.throwIfAborted()
  if (result.error || !Array.isArray(result.templates)) throw new Error("案例加载失败")
  const items = [...prior]
  for (const raw of result.templates) {
    const item = template(raw)
    if (item && !items.some(t => t.ref.id === item.ref.id)) items.push(item)
    if (items.length >= 20) break
  }
  return { items, done: page >= 4 || result.templates.length < 5 || items.length === prior.length || items.length >= 20 }
}

// 部分媒体模板的示例是嵌套 JSON，优先取可编辑的正文，不把序列化对象塞进输入框。
function templateText(text: string) {
  if (!/^[\[{]/.test(text)) return text
  try {
    const stack: unknown[] = [JSON.parse(text)]
    const lines: string[] = []
    while (stack.length) {
      const value = stack.pop()
      if (!value || typeof value !== "object") continue
      for (const [key, part] of Object.entries(value)) {
        if (/^(prompt|text_prompt|image_prompt)$/i.test(key) && typeof part === "string" && part.trim()) return part.trim()
        if (part && typeof part === "object") stack.push(part)
        else if (part != null) lines.push(key.replaceAll("_", " ") + ": " + part)
      }
    }
    return lines.join("\n") || text
  } catch { return text }
}

export async function templateDetail(read: Read, selected: DesignTemplate, signal: AbortSignal) {
  const result = await read("design_catalog_detail", { id: selected.ref.id }, signal)
  signal.throwIfAborted()
  const item = template({ ...selected, ...result, ref: result.ref })
  if (!item || item.ref.id !== selected.ref.id || item.ref.digest !== selected.ref.digest || item.ref.publisherId !== selected.ref.publisherId)
    throw new Error("模板已变更")
  item.examplePrompt = templateText(item.examplePrompt?.trim() || item.description.trim())
  return item
}

export function templateDraft(category: DesignCategory, item: DesignTemplate) {
  const text = item.examplePrompt || item.description
  if (category === "prototype" || category === "pptx") {
    const target = category === "prototype" ? "网页原型" : "PPTX 演示文稿"
    return "请基于已选「" + item.name + "」模板包中的文件和素材，制作" + target + "。" + (text ? "\n\n模板样式与要求：" + text : "")
  }
  // 目录文本不应被当作工作台命令执行。
  return text.startsWith("/") ? "设计要求：" + text : text
}

import { archive, checksum } from "./manual-skill-package.ts"
import type { ExpertClient, ExpertForm, CatalogItem } from "./workspace-experts.ts"
import { RefreshRequired } from "./workspace-experts.ts"
const MiB = 1024 * 1024
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
function check(condition: unknown, message = "专家 ZIP 损坏或格式不受支持。"): asserts condition {
  if (!condition) throw new Error(message)
}
function safe(path: string) {
  return !!path && !/[\\:\x00-\x1f\x7f]/.test(path) && path.split("/").every((s) => s && s !== "." && s !== "..")
}
// 不向磁盘解压。按声明大小限制每个流，提前拒绝超限、链接、加密和异常路径。
async function unpack(file: File, signal: AbortSignal) {
  check(
    /\.zip$/i.test(file.name) && file.size >= 22 && file.size <= 100 * MiB,
    "请选择一个不超过 100 MiB 的专家 ZIP。"
  )
  const buffer = await file.arrayBuffer(),
    bytes = new Uint8Array(buffer),
    view = new DataView(buffer)
  const u16 = (i: number) => view.getUint16(i, true),
    u32 = (i: number) => view.getUint32(i, true)
  let end = bytes.length - 22
  while (
    end >= Math.max(0, bytes.length - 65557) &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)
  )
    end--
  check(end >= Math.max(0, bytes.length - 65557) && !u32(end + 4) && u16(end + 8) === u16(end + 10))
  const count = u16(end + 10),
    files = new Map<string, Uint8Array<ArrayBuffer>>(),
    names = new Set<string>()
  let pos = u32(end + 16),
    total = 0
  const limit = pos
  check(count > 0 && count <= 20000 && pos + u32(end + 12) === end)
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted()
    check(pos + 46 <= end && u32(pos) === 0x02014b50)
    const method = u16(pos + 10),
      size = u32(pos + 24),
      packed = u32(pos + 20),
      crc = u32(pos + 16),
      local = u32(pos + 42),
      length = u16(pos + 28),
      flags = u16(pos + 8)
    const name = decode.decode(bytes.subarray(pos + 46, pos + 46 + length)),
      type = u32(pos + 38) >>> 28
    check(!(flags & 1) && [0, 8].includes(method) && [0, 4, 8].includes(type) && !u16(pos + 34))
    const key = name.endsWith("/") ? name.slice(0, -1) : name
    check(safe(key) && !names.has(key), "ZIP 含有不安全或重复的路径。")
    names.add(key)
    pos += 46 + length + u16(pos + 30) + u16(pos + 32)
    check(
      pos <= end &&
        local + 30 <= limit &&
        u32(local) === 0x04034b50 &&
        u16(local + 8) === method &&
        u16(local + 6) === flags
    )
    const start = local + 30 + u16(local + 26) + u16(local + 28)
    check(
      start + packed <= limit && decode.decode(bytes.subarray(local + 30, local + 30 + u16(local + 26))) === name
    )
    total += size
    check(total <= 200 * MiB, "专家 ZIP 展开后不能超过 200 MiB。")
    if (name.endsWith("/")) {
      check(!size)
      continue
    }
    const part = bytes.subarray(start, start + packed)
    let result = part
    if (method === 8) {
      let stream: DecompressionStream
      try {
        stream = new DecompressionStream("deflate-raw")
      } catch {
        throw new Error("当前浏览器不支持解压此 ZIP，请升级浏览器或使用无压缩 ZIP。")
      }
      const reader = new Blob([part]).stream().pipeThrough(stream).getReader()
      result = new Uint8Array(size)
      let written = 0
      try {
        while (true) {
          signal.throwIfAborted()
          const { done, value } = await reader.read()
          if (done) break
          check(value.length <= size - written)
          result.set(value, written)
          written += value.length
        }
        check(written === size)
      } finally {
        await reader.cancel().catch(() => {})
      }
    }
    check(result.length === size && checksum(result) >>> 0 === crc, "专家 ZIP 校验失败，请重新选择文件。")
    files.set(name, result)
  }
  check(pos === end)
  return files
}
function keys(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => allowed.includes(k)),
    "expert.json 存在不支持的字段。"
  )
}
function list(value: unknown, names = false): string[] {
  check(
    Array.isArray(value) &&
      value.every(
        (v) =>
          typeof v === "string" && !!v && v.trim() === v && !/[\x00-\x1f\x7f]/.test(v) && (!names || slug.test(v))
      ) &&
      new Set(value).size === value.length,
    "专家包的依赖声明无效或重复。"
  )
  return value
}
function manifest(source: string): unknown {
  const value: unknown = JSON.parse(source)
  // JSON.parse 会覆盖重复键；在已通过语法检查的原文中逐层检查键名。
  const stack: Set<string>[] = []
  for (const match of source.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    const token = match[0]
    if (token === "{") stack.push(new Set())
    else if (token === "}") stack.pop()
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)),
        layer = stack.at(-1)!
      check(!layer.has(key), "expert.json 含有重复字段。")
      layer.add(key)
    }
  }
  return value
}
async function avatar(data: Uint8Array<ArrayBuffer>) {
  check(data.length <= 256 * 1024, "包内头像超过 256 KiB。")
  const type =
    data[0] === 137
      ? "image/png"
      : data[0] === 255
        ? "image/jpeg"
        : decode.decode(data.subarray(0, 4)) === "RIFF"
          ? "image/webp"
          : ""
  check(type, "包内头像格式无效。")
  const blob = new Blob([data], { type }),
    image = await createImageBitmap(blob).catch(() => { throw new Error("包内头像无法解码，请检查图片。") })
  try {
    check(image.width <= 512 && image.height <= 512, "包内头像尺寸不能超过 512 像素。")
  } finally {
    image.close()
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error("无法读取头像。"))
    reader.readAsDataURL(blob)
  })
}
export type Step =
  | { kind: "skill"; name: string; description: string; file: File; hash: string; count: number }
  | { kind: "rule"; name: string; content: string }
export type ExpertPackage = {
  name: string
  description: string
  prompt: string
  avatar?: string
  books: string[]
  connectors: string[]
  steps: Step[]
}
export async function parseExpertPackage(file: File, signal: AbortSignal): Promise<ExpertPackage> {
  const files = await unpack(file, signal)
  function get(path: unknown) {
    check(typeof path === "string" && safe(path) && files.has(path), "专家包缺少必需文件：" + String(path))
    return files.get(path)!
  }
  const json = get("expert.json")
  check(json.length <= MiB, "expert.json 超过 1 MiB。")
  const meta = manifest(decode.decode(json))
  keys(meta, ["name", "slug", "description", "tags", "avatar", "prompt_path", "depends_on"])
  check(
    typeof meta.slug === "string" &&
      slug.test(meta.slug) &&
      typeof meta.name === "string" &&
      meta.name.trim() &&
      meta.name.length <= 200,
    "专家名称或标识无效。"
  )
  check(meta.description === undefined || typeof meta.description === "string", "专家描述格式无效。")
  if (meta.tags !== undefined) list(meta.tags)
  const prompt = decode.decode(get(meta.prompt_path))
  check(prompt.trim(), "角色设定为空。")
  const deps = meta.depends_on
  keys(deps, ["skills", "rules", "connectors", "knowledge_bases"])
  const skills = list(deps.skills, true),
    rules = list(deps.rules === undefined ? [] : deps.rules, true),
    connectors = list(deps.connectors),
    books = list(deps.knowledge_bases === undefined ? [] : deps.knowledge_bases)
  check(books.length <= 50, "关联知识库超过 50 个。")
  const skillFiles = new Map(skills.map((name) => [name, [] as { path: string; file: Blob; crc: number }[]]))
  for (const [path, data] of files) {
    if (path.startsWith("skills/")) {
      const [, name, ...segments] = path.split("/")
      const entries = skillFiles.get(name)
      check(entries && segments.length, "专家包包含未声明的技能。")
      entries.push({ path: segments.join("/"), file: new Blob([data]), crc: checksum(data) })
    }
    if (path.startsWith("rules/"))
      check(
        rules.some((name) => path === "rules/" + name + ".md"),
        "专家包包含未声明的规则。"
      )
  }
  const steps: Step[] = []
  for (const [name, entries] of skillFiles) {
    signal.throwIfAborted()
    const body = get("skills/" + name + "/SKILL.md")
    check(
      body.length <= 512 * 1024 && entries.reduce((sum, e) => sum + e.file.size, 0) <= 50 * MiB,
      "技能超过大小限制：" + name
    )
    // 与服务端技能包解析一致，避免正则把块标记、注释或重复键当成可提交的字段。
    const attrs = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(decode.decode(body))?.[1]
    const invalid = "请检查技能 " + name + " 的 SKILL.md 元信息、名称与描述。"
    check(attrs, invalid)
    const { parse } = await import("yaml")
    let fields: unknown
    try {
      fields = parse(attrs, { maxAliasCount: 50, logLevel: "error" })
    } catch {
      throw new Error(invalid)
    }
    check(fields && typeof fields === "object" && "name" in fields && fields.name === name && "description" in fields, invalid)
    const desc = fields.description
    check(typeof desc === "string" && desc.trim(), invalid)
    const zip = archive(name, entries),
      digest = await crypto.subtle.digest("SHA-256", await zip.arrayBuffer())
    steps.push({
      kind: "skill",
      name,
      description: desc,
      count: entries.length,
      file: zip,
      hash: Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join(""),
    })
  }
  for (const name of rules) {
    const content = decode.decode(get("rules/" + name + ".md"))
    check(content.trim(), "规则正文为空：" + name)
    steps.push({ kind: "rule", name, content })
  }
  return {
    name: meta.name,
    description: meta.description ?? "",
    prompt,
    steps,
    books,
    connectors,
    avatar: meta.avatar !== undefined ? await avatar(get(meta.avatar)) : undefined,
  }
}
export function reusable(step: Step, rows: CatalogItem[]) {
  const candidates = rows.filter((r) => r.name.trim().toLowerCase() === step.name.toLowerCase())
  if (!candidates.length) return
  const row = candidates[0]
  check(
    candidates.length === 1 &&
      row.name === step.name &&
      row.enabled !== false &&
      row.has_effective_content !== false &&
      (step.kind === "skill" ? row.package_sha256 === step.hash : row.content === step.content),
    "同名资源内容不同或尚未发布：" + step.name + "。未覆盖已有资源。"
  )
  return row.id
}
export function bindings(
  pkg: ExpertPackage,
  books: string[],
  connectors: string[],
  choices: { kb: CatalogItem[]; connectors: CatalogItem[] }
): ExpertForm {
  for (const [refs, ids, items] of [
    [pkg.books, books, choices.kb],
    [pkg.connectors, connectors, choices.connectors],
  ] as const) {
    check(
      ids.length === refs.length &&
        new Set(ids).size === refs.length &&
        refs.every((_, i) => items.some((v) => v.id === ids[i])),
      "请逐项选择不同的关联资源。"
    )
  }
  return {
    name: pkg.name,
    description: pkg.description,
    prompt: pkg.prompt,
    avatar: pkg.avatar,
    skill_ids: [],
    rule_ids: [],
    knowledge_base_ids: books,
    connectors: connectors.map((connector_id) => ({
      connector_id,
      required: true,
      tool_allowlist: [],
      tool_denylist: [],
    })),
  }
}
export async function prepareImport(client: ExpertClient, pkg: ExpertPackage, signal: AbortSignal) {
  const [policy, skills, rules, kb, connectors, avatarSupport, kbSupport, experts] = await Promise.all([
    client.importPolicies(signal),
    pkg.steps.some((s) => s.kind === "skill") ? client.catalog("skills", signal, true) : [],
    pkg.steps.some((s) => s.kind === "rule") ? client.catalog("rules", signal, true) : [],
    pkg.books.length ? client.catalog("kb", signal) : [],
    pkg.connectors.length ? client.catalog("connectors", signal) : [],
    pkg.avatar ? client.support("avatar", signal) : true,
    pkg.books.length ? client.support("knowledge", signal) : true,
    client.catalog("experts", signal, true),
  ])
  signal.throwIfAborted()
  check(!experts.some(item => item.name.trim().toLowerCase() === pkg.name.trim().toLowerCase()),
    "「我创建的」已有同名专家，请先核对已有专家或修改包内名称。")
  check(avatarSupport && kbSupport, "当前服务不支持包内的头像或知识库。")
  check(["allow", "approval"].includes(policy.expert), "未获得创建专家权限。")
  const plan = pkg.steps.map((step) => {
    const reused = reusable(step, step.kind === "skill" ? skills : rules)
    check(reused || ["allow", "approval"].includes(policy[step.kind]), "没有创建依赖的权限：" + step.name)
    return { step, reused }
  })
  return {
    plan,
    kb,
    connectors,
    approval: policy.expert === "approval" || plan.some((p) => !p.reused && policy[p.step.kind] === "approval"),
  }
}

export type Progress = { name: string; completed: number; total: number; ready: string[] }
export type ImportOutcome = {
  ready: string[]
  created: boolean
  pending?: string
  approval?: string
  failure?: string
  canResume?: boolean
}
export async function importExpert(
  client: ExpertClient,
  pkg: ExpertPackage,
  books: string[],
  connectors: string[],
  signal: AbortSignal,
  progress: (value: Progress) => void
): Promise<ImportOutcome> {
  const ready: string[] = []
  let current = "检查关联资源",
    writing = false
  try {
    const fresh = await prepareImport(client, pkg, signal)
    const form = bindings(pkg, books, connectors, fresh)
    const report = (name: string) => {
      signal.throwIfAborted()
      current = name
      progress({ name, completed: ready.length, total: fresh.plan.length + 1, ready: [...ready] })
    }
    for (const { step, reused } of fresh.plan) {
      report((step.kind === "skill" ? "技能：" : "规则：") + step.name)
      writing = !reused
      const result = reused ? { id: reused } : await client.createDependency(step, signal)
      if (result.approval) return { ready, created: false, pending: current, approval: result.approval }
      check(result.id, "未能确认关联资源。")
      if (step.kind === "skill") form.skill_ids.push(result.id)
      else form.rule_ids.push(result.id)
      ready.push(current + (reused ? "（已复用）" : "（已创建）"))
      writing = false
    }
    report("专家：" + pkg.name)
    writing = true
    const result = await client.save(form, signal)
    return { ready, created: true, pending: result.pending ? current : undefined, approval: result.approval }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "导入未完成。"
    return {
      ready,
      created: false,
      failure: current + " · " + (signal.aborted && writing ? "结果未确认，请先核对个人目录。" : reason),
      canResume: !signal.aborted && !(error instanceof RefreshRequired) && !writing,
    }
  }
}

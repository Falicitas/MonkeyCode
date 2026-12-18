import type { DeviceChannel } from "./device-connection.ts"
import type { Project } from "./device-workspace.ts"

export const projectNameLimit = 80

function folderName(path: string) {
  const segment = path.trim().replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? ""
  return Array.from(segment).slice(0, projectNameLimit).join("")
}

export function nameForProjectFolder(name: string, previous: string, next: string) {
  return !name || name === folderName(previous) ? folderName(next) : name
}

export function projectFields(name: string, cwd: string, picked: boolean) {
  const length = Array.from(name.trim()).length
  return {
    name: name.trim(), cwd: picked ? cwd : cwd.trim(), length,
    valid: !!cwd.trim() && length > 0 && length <= projectNameLimit,
  }
}

type Review = { kind: "exists" | "unconfirmed"; cwd: string }
type ProjectReview = Review & { match?: Project; issue?: "notFound" | "failed" | "changed" }
export type ProjectRegistration =
  | { kind: "created" | "selected"; project: Project }
  | { kind: "invalidName" | "invalidFolder" | "rejected" }
  | ProjectReview

// 创建回执不能用目录替代缺失的名称。设备会解析符号链接，回执里的真实路径可以与输入不同。
function projectRecord(value: unknown): Project | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const { id, name, cwd, missing } = value as Partial<Project>
  if (typeof id !== "string" || !id || id !== id.trim() || typeof name !== "string" || !name.trim() ||
    typeof cwd !== "string" || !cwd.trim() || (missing !== undefined && typeof missing !== "boolean")) return
  return { id, name, cwd, missing: missing === true }
}

function checkedProject(review: Review, values: unknown): ProjectReview {
  if (!Array.isArray(values)) return { ...review, issue: "failed" }
  const ids = new Set<string>()
  let match: Project | undefined
  for (const value of values) {
    const project = projectRecord(value)
    if (!project || ids.has(project.id)) return { ...review, issue: "failed" }
    ids.add(project.id)
    if (project.cwd !== review.cwd) continue
    if (match) return { ...review, issue: "failed" }
    match = project
  }
  return match && !match.missing ? { ...review, match } : { ...review, issue: "notFound" }
}

// 一次弹窗只对应一份草稿。登记没有幂等令牌；回执不明后，即便改变输入也只能查原目录。
export function scheduleProjectCreation(channel: DeviceChannel, active: () => boolean) {
  let review: Review | undefined
  let busy = false
  let finished = false
  const current = () => active() && !channel.connectionSignal?.aborted && channel.canWrite
  async function submit(fields: ReturnType<typeof projectFields>, signal: AbortSignal, use?: Project): Promise<ProjectRegistration | undefined> {
    if (busy || finished || signal.aborted || !current()) return
    const { name, cwd } = fields
    if (use && (!review || use.cwd !== review.cwd || cwd !== review.cwd)) return
    if (review?.kind === "exists" && cwd !== review.cwd) review = undefined
    busy = true
    try {
      if (review) {
        const list = await channel.request("_monkeyai/projects/list", {}, signal)
        if (!current() || signal.aborted) return
        const checked = checkedProject(review, list)
        // 项目可以原地改名、换目录，原路径也可能被另一个项目使用。只接受用户刚看到的那一项。
        if (!use || !checked.match) return checked
        if (checked.match.id !== use.id || checked.match.name !== use.name) return { ...checked, issue: "changed" }
        finished = true
        return { kind: "selected", project: checked.match }
      }
      if (!cwd.trim()) return { kind: "invalidFolder" }
      if (!fields.valid) return { kind: "invalidName" }
      const project = projectRecord(await channel.request("_monkeyai/projects/create", { name, cwd }))
      if (project && !project.missing && project.name === name) {
        finished = true
        if (current() && !signal.aborted) return { kind: "created", project }
        return
      }
    } catch (error) {
      if (review) return current() && !signal.aborted ? { ...review, issue: "failed" } : undefined
      const code = error instanceof Error && "code" in error ? error.code : undefined
      if (code === -32602 && error instanceof Error) {
        if (!current() || signal.aborted) return
        if (error.message === "project_name_invalid") return { kind: "invalidName" }
        if (error.message === "project_folder_invalid") return { kind: "invalidFolder" }
        if (error.message === "project_folder_exists") {
          review = { kind: "exists", cwd }
          return review
        }
      }
      if (code === -32600 || code === -32601) {
        finished = true
        return current() && !signal.aborted ? { kind: "rejected" } : undefined
      }
    } finally {
      busy = false
    }
    review = { kind: "unconfirmed", cwd }
    if (current() && !signal.aborted) return review
  }
  return { current, submit }
}

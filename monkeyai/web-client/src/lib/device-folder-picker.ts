import { folderChild, type FolderPage } from "./device-sidebar-actions.ts"

export type ReadFolder = (path: string, offset?: number, revision?: string, signal?: AbortSignal) => Promise<FolderPage>
export type CreateFolder = (path: string, name: string) => Promise<string>
export type FolderView = { page: FolderPage; offsets: number[] }
export type FolderQuery = { path: string; offsets: number[]; revision?: string; fromPage?: FolderPage }

export function turnFolderPage({ page, offsets }: FolderView, forward: boolean): FolderQuery | undefined {
  const { path, revision, nextOffset } = page
  if (!forward) return offsets.length > 1 ? { path, revision, offsets: offsets.slice(0, -1) } : undefined
  if (nextOffset !== null) return { path, revision, offsets: [...offsets, nextOffset], fromPage: page }
}

// 设备按文件系统枚举位置返回游标，而不是按可见文件夹数计页。满页后可能只有文件。
export async function readFolderView(read: ReadFolder, query: FolderQuery, signal: AbortSignal): Promise<FolderView> {
  const { path, revision, offsets, fromPage } = query
  const page = await read(path, offsets.at(-1), revision, signal)
  signal.throwIfAborted()
  if (revision !== undefined && (page.path !== path || page.revision !== revision)) throw new Error("directory_changed")
  if (fromPage && page.entries.length === 0 && page.nextOffset === null)
    return { page: { ...fromPage, nextOffset: null }, offsets: offsets.slice(0, -1) }
  return { page, offsets }
}

export async function readFolderBranch(read: ReadFolder, path: string, previous: FolderPage | undefined, signal: AbortSignal) {
  if (previous && (previous.path !== path || previous.nextOffset === null)) throw new Error("directory_changed")
  const page = await read(path, previous?.nextOffset ?? 0, previous?.revision, signal)
  signal.throwIfAborted()
  if (page.path !== path || (previous && page.revision !== previous.revision)) throw new Error("directory_changed")
  if (!previous) return page
  const entries = [...previous.entries, ...page.entries]
  if (new Set(entries.map(entry => entry.path)).size !== entries.length) throw new Error("directory_changed")
  return { ...page, entries }
}

export function folderReadIssue(error: unknown) {
  switch (error instanceof Error && error.message) {
    case "directory_changed": return "changed"
    case "directory_permission_denied":
    case "permission_denied": return "denied"
    case "directory_path_invalid":
    case "directory_unavailable": return "unavailable"
    case "directory_busy": return "busy"
    default: return "readFailed"
  }
}

function rejectedCreation(error: unknown) {
  if (!(error instanceof Error) || !("code" in error)) return
  if (error.code === -32600 && error.message === "permission_denied") return "denied"
  if (error.code === -32601) return "createFailed"
  if (error.code !== -32602) return
  switch (error.message) {
    case "directory_name_invalid": return "invalidName"
    case "directory_exists": return "exists"
    case "directory_create_failed": return "createFailed"
    case "directory_permission_denied":
    case "directory_path_invalid":
    case "directory_unavailable":
    case "directory_busy": return folderReadIssue(error)
  }
}

export type FolderIssue = ReturnType<typeof folderReadIssue> | NonNullable<ReturnType<typeof rejectedCreation>> | "unconfirmed"
type Creation = { issue: FolderIssue } | { path: string } | { page: FolderPage }

// directory_timeout 也可能在 Mkdir 后返回。当前弹窗中即使切换目录或改回原名，也只核对这条路径。
export function folderCreation() {
  const checks = new Map<string, "unconfirmed" | "exists">()
  let busy = false
  async function submit(parent: string, name: string, create: CreateFolder, read: ReadFolder, signal: AbortSignal): Promise<Creation | undefined> {
    if (busy || signal.aborted) return
    const path = folderChild(parent, name)
    if (!path) return { issue: "invalidName" }
    const checking = checks.has(path)
    busy = true
    try {
      if (checking) {
        const page = await read(path, 0, undefined, signal)
        if (signal.aborted) return
        return page.path === path && page.parent === parent ? { page } : { issue: "changed" }
      }
      checks.set(path, "unconfirmed")
      const created = await create(parent, name)
      if (signal.aborted) return
      if (created !== path) return { issue: "unconfirmed" }
      checks.set(path, "exists")
      return { path }
    } catch (error) {
      if (signal.aborted) return
      if (checking) return { issue: folderReadIssue(error) }
      const issue = rejectedCreation(error)
      if (issue === "exists") checks.set(path, issue)
      else if (issue) checks.delete(path)
      return { issue: issue ?? "unconfirmed" }
    } finally {
      busy = false
    }
  }
  return { submit, review: (path: string) => checks.get(path) }
}

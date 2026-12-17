import { recipientRows, searchRecipients, type Recipient } from "./workspace-skill-sharing.ts"
export type Access = "read_only" | "read_write"
type PolicyMode = "allow" | "approval" | "deny"
const policyPath = "/api/v1/settings/member_resource_policy"
export function expandsGrant(saved: Access | undefined, requested: Access) {
  return !saved || (saved === "read_only" && requested === "read_write")
}
export type Grant = Recipient & { level: Access; deleted?: true }
export const everyone = "00000000-0000-0000-0000-000000000000"
export const grantKey = (r: Recipient) => r.type + ":" + r.id
export const grantName = (r: Recipient) =>
  r.type === "group"
    ? r.id === everyone
      ? "全体成员"
      : "分组 · " + r.name
    : r.name + (r.email ? " · " + r.email : "")
export type GroupBranch = { group: Recipient; children: GroupBranch[] }
export function groupTree(groups: Recipient[]) {
  const roots: GroupBranch[] = []
  const branches = [roots]
  // 复用共享目录的前序排列和去重，缺失父级的分组也保留在列表里。
  for (const { recipient, depth } of recipientRows(groups, [])) {
    const node: GroupBranch = { group: recipient, children: [] }
    branches[depth].push(node)
    branches[depth + 1] = node.children
  }
  return roots
}
export function inheritedGrantLookup(grants: Grant[], directory: Recipient[]) {
  const groups = new Map(grants.filter((g) => g.type === "group").map((g) => [g.id, g]))
  const parents = new Map<string, string | undefined>()
  for (const r of [...grants, ...directory]) {
    if (r.type === "group") parents.set(r.id, r.parentId)
  }
  const groupCount = groups.size - Number(groups.has(everyone))
  return (subject: Recipient) => {
    let inherited = groups.get(everyone)
    // 成员搜索不返回所属分组，只能确认全体成员这一项。
    if (subject.type === "user") return inherited
    if (subject.id === everyone) return undefined
    if (groupCount === Number(groups.has(subject.id))) return inherited
    const seen = new Set([subject.id])
    let parent = parents.get(subject.id) ?? subject.parentId
    while (parent && parent !== everyone) {
      // 祖先链不完整时不能把全员只读误报成最终权限。
      if (seen.has(parent) || !parents.has(parent)) return null
      seen.add(parent)
      const grant = groups.get(parent)
      if (grant?.level === "read_write") return grant
      inherited ??= grant
      parent = parents.get(parent)
    }
    return inherited
  }
}
type PendingShare = {
  name: string
  subject_id: string
  subject_type: Recipient["type"]
  requested_access_level: Access
  approval_id: string
  status: "pending" | "waiting_for_content"
}
type ShareSubject = { id: string; name: string; email?: string; parent_id?: string | null }
type DirectGrant = {
  user_id?: string
  group_id?: string
  user?: ShareSubject | null
  group?: ShareSubject
  access_level: Access
}
function directGrant(g: DirectGrant): Grant {
  const invalid = new Error("授权对象信息不完整，无法安全修改。")
  if (Boolean(g.user_id) === Boolean(g.group_id) || !["read_only", "read_write"].includes(g.access_level))
    throw invalid
  // 软删除后授权仍在，服务端保留 user_id 并显式返回 user: null。
  if (g.user_id && g.user === null) {
    if (typeof g.user_id !== "string" || g.user_id === everyone || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(g.user_id))
      throw invalid
    return { type: "user", id: g.user_id, name: "已删除成员 · " + g.user_id, level: g.access_level, deleted: true }
  }
  const subject = g.user_id ? g.user : g.group
  if (!subject?.id || subject.id !== (g.user_id || g.group_id)) throw invalid
  return {
    ...subject,
    type: g.user_id ? "user" : "group",
    parentId: g.group?.parent_id ?? undefined,
    level: g.access_level,
  }
}
type ShareReview = {
  id: string
  action: "share" | "permissions"
  status: "pending" | "approved" | "rejected"
  reason: string
  created_at: string
  summary: { items: {
    type: string
    id: string
    subject_type: Recipient["type"]
    subject_id: string
    access_level: Access
    withdrawn: boolean
  }[] }
}

function shareRecords(kb: string, data: { requests: ShareReview[]; grants: DirectGrant[]; pending_shares: PendingShare[] }) {
  const invalid = new Error("共享审批记录不完整，请重新读取。")
  if (!Array.isArray(data?.requests) || !Array.isArray(data.grants) || !Array.isArray(data.pending_shares)) throw invalid
  const direct = new Map(data.grants.map(directGrant).map(g => [grantKey(g), g]))
  const pending = new Map(data.pending_shares.map(p => [p.approval_id + ":" + p.subject_type + ":" + p.subject_id, p]))
  return data.requests.flatMap(review => {
    // 一张申请单可能涉及多个库和其他资源。顶层资源和待发布标记不能代表本库的每个对象。
    if (!Array.isArray(review?.summary?.items)) throw invalid
    const items = review.summary.items.filter(item => item?.type === "kb" && item.id === kb)
    if (!items.length) return []
    if (typeof review.id !== "string" || !review.id.trim() || !["share", "permissions"].includes(review.action) ||
      !["pending", "approved", "rejected"].includes(review.status)) throw invalid
    const targets = items.map(item => {
      const { subject_type: type, subject_id: id, access_level: requested, withdrawn } = item
      if (typeof id !== "string" || !id.trim() || !["user", "group"].includes(type) ||
        !["read_only", "read_write"].includes(requested) || typeof withdrawn !== "boolean") throw invalid
      const key = type + ":" + id
      const grant = direct.get(key)
      const current = pending.get(review.id + ":" + key)
      const label = current?.name || grant?.name
      return {
        key, requested, direct: grant?.level, withdrawn,
        name: grantName({ type, id, name: typeof label === "string" && label.trim() ? label : type === "user" ? "成员 · " + id : id }),
        waiting: !withdrawn && current?.status === "waiting_for_content",
      }
    })
    return [{
      id: review.id, action: review.action, status: review.status, targets,
      reason: typeof review.reason === "string" ? review.reason.trim() : "",
      created: typeof review.created_at === "string" ? review.created_at : undefined,
    }]
  })
}
type ShareResult = {
  resource_type: string
  resource_id: string
  subject_type: Recipient["type"]
  subject_id: string
  access_level: Access
  status: "effective" | "revoked" | "denied" | PendingShare["status"]
  approval_id?: string
}
export type Book = {
  id: string
  name: string
  enabled?: boolean
  sharingSummary?: string
  avatar_path?: string | null
  description?: string
  revision: number
  ownership_type: "user" | "system"
  user?: { id: string; name: string }
  shared_users?: { id: string }[]
  shared_groups?: { id: string }[]
  document_count: number
  learned_count: number
  index_job_summary?: { pending: number; running: number; failed: number }
  updated_at?: string
  review_status?: string
  approval_id?: string
  draft?: { name: string; description?: string | null }
  reason?: string
  has_effective_content?: boolean
  permissions?: {
    can_read: boolean
    can_write_content: boolean
    can_manage_permissions: boolean
    can_manage_knowledge_base: boolean
    can_delete_knowledge_base: boolean
  }
  tags?: { id: string; name: string }[]
}
export function bookAvatarVersion(book: Book) {
  if (!book.permissions?.can_read || book.has_effective_content === false || typeof book.avatar_path !== "string") return
  const path = "/api/v1/kb/" + encodeURIComponent(book.id) + "/avatar"
  if (book.avatar_path === path) return path
  const prefix = path + "?v="
  if (!book.avatar_path.startsWith(prefix)) return
  // 服务端的版本为 sha256: 加 64 位十六进制摘要。只保留单个版本，不带入其他查询参数。
  const version = book.avatar_path.slice(prefix.length)
  if (/^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9_-]+)$/.test(version)) return book.avatar_path
}
export const bookAvatarAccept = "image/png,image/jpeg,image/webp"
const avatarDraftLimit = 256 * 1024

export async function prepareBookAvatar(file: File) {
  if (!bookAvatarAccept.split(",").includes(file.type)) throw new Error("请选择 PNG、JPG 或 WebP 图片。")
  if (!file.size) throw new Error("图片文件为空。")
  if (file.size > 5 * 1024 * 1024) throw new Error("图片不能超过 5 MiB。")
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error("无法读取图片，请换一张图片。")
  }
  try {
    const { width, height } = bitmap
    if (!width || !height) throw new Error("图片尺寸无效。")
    if (width * height > 25_000_000) throw new Error("图片分辨率过高，请缩小后重试。")
    // 只提交重新绘制的缩略图，不上传源文件、文件名和照片元数据。
    const scale = Math.min(1, 256 / Math.max(width, height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext("2d")
    if (!context) throw new Error("当前浏览器无法处理图片。")
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.9))
    if (!blob?.size || blob.type !== "image/webp") throw new Error("无法生成 WebP 图标，请更换图片或浏览器。")
    if (blob.size > avatarDraftLimit) throw new Error("处理后的图标仍超过 256 KiB，请换一张图片。")
    return blob
  } finally {
    bitmap.close()
  }
}

export function activeLearningJobs(book: Book) {
  if (book.has_effective_content === false || !book.permissions?.can_read) return 0
  const jobs = book.index_job_summary
  return (jobs?.pending ?? 0) + (jobs?.running ?? 0)
}
export function bookSharingSummary(book: Book, viewer: string) {
  if (
    book.ownership_type !== "user" || book.user?.id !== viewer ||
    book.has_effective_content === false || !book.permissions?.can_manage_permissions
  ) return ""
  if (book.sharingSummary !== undefined) return book.sharingSummary
  const users = book.shared_users?.length ?? 0
  const groups = book.shared_groups ?? []
  if (groups.some((g) => g.id === everyone)) return "已共享给全体成员"
  const targets = [users && users + " 人", groups.length && groups.length + " 个分组"]
    .filter(Boolean).join("、")
  return targets ? "已共享给 " + targets : ""
}
export type DocumentNode = {
  id: string
  kb_id: string
  parent_id?: string | null
  position?: number
  revision: number
  title: string
  node_type: "folder" | "document"
  content?: string
  content_editable?: boolean
  has_original?: boolean
  source_type?: "text" | "file" | "url"
  mime_type?: string
  file_type?: string
  file_name?: string
  status: "pending" | "learning" | "learned" | "failed"
  error_message?: string
  chunk_count: number
  updated_at?: string
}
export type DocumentLearning = Pick<DocumentNode,
  "id" | "kb_id" | "node_type" | "revision" | "status" | "chunk_count" | "error_message">
export type Owner = "all" | "team" | "mine" | "shared"
export const knowledgePageSize = 20
export type Operation = "move" | "delete" | "restudy"
export const documentPageSize = 100
export const batchLimit = 200

export function matchesLearningStatus(node: DocumentLearning, filter: DocumentNode["status"] | "processing") {
  if (node.node_type !== "document") return false
  return filter === "processing"
    ? node.status === "pending" || node.status === "learning"
    : node.status === filter
}

// 只同步目录的学习标记。不能用新摘要的版本为旧标题、位置或正文背书。
export function reflectLearning(rows: DocumentNode[], learning: DocumentLearning) {
  const index = rows.findIndex(row => row.id === learning.id && row.kb_id === learning.kb_id)
  const row = rows[index]
  if (!row || row.node_type !== "document" || learning.node_type !== "document" ||
    row.revision > learning.revision) return rows
  const { status, error_message, chunk_count } = learning
  if (row.status === status && row.error_message === error_message && row.chunk_count === chunk_count) return rows
  const next = rows.slice()
  next[index] = { ...row, status, error_message, chunk_count }
  return next
}

export function directoryCounts(rows: DocumentNode[]) {
  const children = new Map<string, number>()
  let failed = 0, processing = 0
  for (const row of rows) {
    if (row.parent_id) children.set(row.parent_id, (children.get(row.parent_id) ?? 0) + 1)
    if (matchesLearningStatus(row, "failed")) failed++
    else if (matchesLearningStatus(row, "processing")) processing++
  }
  return { children, failed, processing }
}

export function directoryFileName(node: DocumentNode) {
  return node.node_type === "document" && node.file_name ? originalFileName(node) : ""
}

export function directoryRows(
  rows: DocumentNode[],
  folder: string | null,
  query = "",
  filter: DocumentNode["status"] | "processing" | null = null,
) {
  const needle = query.trim().toLocaleLowerCase()
  const matches = rows.filter((row) => {
    if (!needle && !filter) return (row.parent_id || null) === folder
    if (filter && !matchesLearningStatus(row, filter)) return false
    return !needle || [row.title, row.file_name, directoryFileName(row)].some((text) =>
      text?.toLocaleLowerCase().includes(needle),
    )
  })
  return sortDirectoryItems(matches, !needle && !filter)
}

function sortDirectoryItems(items: DocumentNode[], usePosition: boolean) {
  // 同级目录按服务端位置混排；搜索结果和缺少位置的目录仍优先展示文件夹。
  if (usePosition && items.every((row) => Number.isFinite(row.position)))
    return items.sort((a, b) => a.position! - b.position!)
  return items.sort((a, b) => Number(b.node_type === "folder") - Number(a.node_type === "folder"))
}

type TreeEntry = {
  node: DocumentNode
  level: number
  index: number
  size: number
  expanded?: boolean
}

export function directoryTreeRows(
  byId: ReadonlyMap<string, DocumentNode>,
  collapsed: ReadonlySet<string>,
  matches?: DocumentNode[],
) {
  // 搜索时只补全命中项的祖先，不把同目录下未命中的内容混入结果。
  const included = matches && new Set<string>()
  if (matches && included) {
    for (const match of matches) {
      let node: DocumentNode | undefined = match
      while (node && !included.has(node.id)) {
        included.add(node.id)
        node = node.parent_id ? byId.get(node.parent_id) : undefined
      }
    }
  }
  const groups = new Map<string | null, DocumentNode[]>()
  for (const node of byId.values()) {
    if (included && !included.has(node.id)) continue
    const parent = node.parent_id || null
    const items = groups.get(parent)
    if (items) items.push(node)
    else groups.set(parent, [node])
  }
  const stack: TreeEntry[] = [], result: TreeEntry[] = []
  function pushLevel(parent: string | null, level: number) {
    const items = sortDirectoryItems(groups.get(parent) ?? [], true)
    for (let index = items.length - 1; index >= 0; index--) {
      const node = items[index]
      const open = node.node_type === "folder" && groups.has(node.id)
        ? Boolean(matches) || !collapsed.has(node.id) : undefined
      stack.push({ node, level, index, size: items.length, expanded: open })
    }
  }
  pushLevel(null, 1)
  while (stack.length) {
    const entry = stack.pop()!
    result.push(entry)
    if (entry.expanded) pushLevel(entry.node.id, entry.level + 1)
  }
  return result
}

export function directoryPageFor(rows: DocumentNode[], folder: string | null, id: string) {
  return directoryResultPage(directoryRows(rows, folder), id)
}

export function directoryResultPage(results: DocumentNode[], id: string) {
  const index = results.findIndex((row) => row.id === id)
  return index < 0 ? null : Math.floor(index / documentPageSize) + 1
}

function sameDirectoryEntry(row: DocumentNode, next: DocumentNode | undefined) {
  return next !== undefined &&
    next.id === row.id &&
    next.kb_id === row.kb_id &&
    next.revision === row.revision &&
    next.node_type === row.node_type &&
    next.title === row.title &&
    (next.parent_id ?? null) === (row.parent_id ?? null)
}

export type DirectoryOrder = {
  node: DocumentNode
  from: number
  to: number
  previous?: DocumentNode
  next?: DocumentNode
}

// from 和 to 是整个同级目录中的原下标和最终下标，不是当前页中的行号。
export function directoryOrder(siblings: DocumentNode[], from: number, to: number): DirectoryOrder | null {
  const node = siblings[from]
  if (!node || !siblings[to] || from === to || !Number.isFinite(node.position)) return null
  // 向下移动时，移除源项后插入点会向前收缩一位。
  const gap = from < to ? to + 1 : to
  const previous = siblings[gap - 1], next = siblings[gap]
  for (const sibling of [previous, next]) {
    if (sibling && (sibling.id === node.id || sibling.kb_id !== node.kb_id ||
      (sibling.parent_id ?? null) !== (node.parent_id ?? null) || !Number.isFinite(sibling.position))) return null
  }
  // 服务端取两项位置的中点；相同位置或浮点精度耗尽时不能保证插入顺序。
  if (previous && next) {
    const middle = (previous.position! + next.position!) / 2
    if (!(previous.position! < middle && middle < next.position!)) return null
  }
  return { node, from, to, previous, next }
}

function sameOrderEntry(before?: DocumentNode, latest?: DocumentNode) {
  return before ? sameDirectoryEntry(before, latest) && before.position === latest?.position : !latest
}

export function orderApplied(rows: DocumentNode[], order: DirectoryOrder) {
  const siblings = directoryRows(rows, order.node.parent_id ?? null)
  const item = siblings[order.to]
  return item?.id === order.node.id && item.revision > order.node.revision &&
    siblings[order.to - 1]?.id === order.previous?.id && siblings[order.to + 1]?.id === order.next?.id
}

// 在分页前核对勾选快照，批量操作只使用最新目录中仍匹配的条目。
export function reconcileSelection(visible: DocumentNode[], selection: DocumentNode[]) {
  if (!selection.length) return []
  const checked = new Map(selection.map((row) => [row.id, row]))
  return visible.filter((row) => sameDirectoryEntry(row, checked.get(row.id)))
}

export function canDropIntoFolder(
  source: DocumentNode,
  target: string | null,
  byId: ReadonlyMap<string, DocumentNode>,
) {
  if (!sameDirectoryEntry(source, byId.get(source.id)) || (source.parent_id ?? null) === target)
    return false
  const seen = new Set([source.id])
  while (target !== null) {
    const folder = byId.get(target)
    if (seen.has(target) || folder?.node_type !== "folder" || folder.kb_id !== source.kb_id)
      return false
    seen.add(target)
    target = folder.parent_id ?? null
  }
  return true
}

export function planDirectoryMove(
  nodes: DocumentNode[],
  target: string | null,
  byId: ReadonlyMap<string, DocumentNode>,
) {
  const selected = new Set(nodes.map(node => node.id))
  const nested = new Set<string>(), unchanged = new Set<string>()
  const moving: DocumentNode[] = []
  for (const node of nodes) {
    if (!sameDirectoryEntry(node, byId.get(node.id))) return null
    // 先按完整目录识别祖先。即使父文件夹已在目标位置，也不能把勾选的子项单独移出。
    const seen = new Set([node.id])
    let parent = node.parent_id
    while (parent) {
      const folder = byId.get(parent)
      if (seen.has(parent) || folder?.node_type !== "folder" || folder.kb_id !== node.kb_id) return null
      if (selected.has(parent)) nested.add(node.id)
      seen.add(parent)
      parent = folder.parent_id
    }
    if (nested.has(node.id)) continue
    // 同目录移动会被服务端当作排到末尾，并增加版本号。
    if ((node.parent_id ?? null) === target) unchanged.add(node.id)
    else if (canDropIntoFolder(node, target, byId)) moving.push(node)
    else return null
  }
  return { moving, nested, unchanged }
}

// 只向接口提交勾选项。显示影响范围时按后端规则递归计入子项，父子同时勾选只算一次。
export function deletionScope(rows: DocumentNode[], selected?: DocumentNode[]) {
  function collect(source: DocumentNode[]) {
    if (!selected) return source
    const children = new Map<string, string[]>()
    for (const row of source) {
      if (!row.parent_id) continue
      const ids = children.get(row.parent_id) ?? []
      ids.push(row.id)
      children.set(row.parent_id, ids)
    }
    const included = new Set(selected.map((row) => row.id))
    for (const id of included) {
      for (const child of children.get(id) ?? []) included.add(child)
    }
    return source.filter((row) => included.has(row.id))
  }
  const affected = collect(rows)
  const folders = affected.filter((row) => row.node_type === "folder").length
  const documents = affected.length - folders
  return {
    affected,
    summary: [
      folders && folders + " 个文件夹",
      documents && documents + " 篇文档",
    ]
      .filter(Boolean)
      .join("和 "),
    matches(latest: DocumentNode[]) {
      const current = new Map(collect(latest).map((row) => [row.id, row]))
      return (
        affected.length === current.size &&
        affected.every((row) => sameDirectoryEntry(row, current.get(row.id)))
      )
    },
  }
}

export const nameLimit = 200
export const nameBytes = (name: string) =>
  new TextEncoder().encode(name.trim()).length
const documentTitleLimit = 200
// 标题按保存时的值比较，避免仅首尾空白不同的草稿覆盖他人的改名。正文不做此处理。
export function documentTitleChange(title: string, base = "", latest = base) {
  const draft = title.trim()
  const original = base.trim()
  const incoming = latest.trim()
  const changed = draft !== original
  return {
    changed,
    conflict: changed && incoming !== original && draft !== incoming,
    merged: changed && draft !== incoming ? title : latest,
  }
}
export function documentTitleIssue(title: string, originalTitle?: string) {
  const name = title.trim()
  if (!name) return "请填写名称。"
  // 只编辑正文时保留旧标题。新名称按 Unicode 码点计数，不用输入框的 UTF-16 长度。
  if (name === originalTitle?.trim() || name.length <= documentTitleLimit) return ""
  if (name.length > 2 * documentTitleLimit || Array.from(name).length > documentTitleLimit)
    return "名称不能超过 " + documentTitleLimit + " 个字符。"
  return ""
}
export const documentByteLimit = 16 * 1024 * 1024
const assetByteLimit = 100 * 1024 * 1024
// 正文插图只认当前库的哈希资源，不接受原件地址、外链或带参数的路径。
export function documentImageName(kb: string, path: string) {
  const match = /^\/api\/kb\/([a-zA-Z0-9_-]+)\/assets\/([a-f0-9]{64}\.(?:png|jpg|gif|webp))$/.exec(path)
  return match && match[1] === kb ? match[2] : undefined
}

// 与客户端一致，以 UTF-16 长度决定是否自动排版，不影响正文保存的字节上限。
export const autoPreviewLength = 128 * 1024
export function initialDocumentView(text: string, kind: "markdown" | "markup") {
  if (text.length <= autoPreviewLength) return "preview"
  return kind === "markdown" ? "source" : "pending"
}

export function documentUsage(content: string) {
  const bytes = new TextEncoder().encode(content).length
  return {
    bytes,
    error: bytes > documentByteLimit
      ? "正文超过 16 MiB，请精简或拆分为多篇文档后再保存。"
      : undefined,
  }
}

export function markdownInlineEdit(text: string, start: number, end: number, mark: "**" | "*" | "~~") {
  const selected = text.slice(start, end)
  const inner = selected.trim()
  // 空白留在标记外，否则 Markdown 会把紧贴空格的星号当作普通文本。
  const left = start + selected.length - selected.trimStart().length
  const right = left + inner.length
  const surrounds = (token: string) =>
    left >= token.length && text.startsWith(token, left - token.length) && text.startsWith(token, right)
  // 两颗星只代表加粗；三颗星同时包含加粗和斜体。
  const remove = surrounds(mark) && (mark !== "*" || !surrounds("**") || surrounds("***"))
  const from = remove ? left - mark.length : left
  const caret = remove ? from : left + mark.length
  return {
    from,
    to: remove ? right + mark.length : right,
    insert: remove ? inner : mark + inner + mark,
    start: caret,
    end: caret + inner.length,
  }
}

export type HeadingLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6

export function markdownLineEdit(text: string, start: number, end: number, format: HeadingLevel | "bullet" | "ordered" | "task") {
  const from = start ? text.lastIndexOf("\n", start - 1) + 1 : 0
  // 选区止于下一行的行首时，不修改下一行。
  const newline = text.indexOf("\n", Math.max(start, end - 1))
  const to = newline < 0 ? text.length : newline
  const block = text.slice(from, to)
  const editableLine = (line: string) =>
    (start === end || Boolean(line.trim())) && !/^(?: {4}| {0,3}\t)/.test(line)
  // 与预览解析器一致：列表符后允许 1–4 个空白，更多空格可能是缩进代码。
  const taskMarker = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(\[[ xX]\][ \t])/
  let removeList = false
  if (typeof format !== "number") {
    // 仅当所有目标行都已是同一种列表时才取消，否则统一格式。
    const marker = format === "task"
      ? taskMarker
      : format === "bullet" ? /^ {0,3}[-+*][ \t]/ : /^ {0,3}\d{1,9}[.)][ \t]/
    for (const [line] of block.matchAll(/^[^\r\n]+/gm)) {
      if (!editableLine(line)) continue
      removeList = marker.test(line)
      if (!removeList) break
    }
  }
  let ordinal = 0
  let anchor = start, focus = end
  function rewrite(line: string, offset: number) {
    if (!editableLine(line)) return line
    const indent = /^ */.exec(line)![0]
    const content = line.slice(indent.length)
    const heading = typeof format === "number"
    let old = (heading ? /^#{1,6}(?:[ \t]|$)/ : /^(?:[-+*]|\d{1,9}[.)])[ \t]/).exec(content)?.[0] ?? ""
    let prefix = ""
    if (heading) {
      if (format) prefix = "#".repeat(format) + " "
    } else if (format === "task") {
      const task = taskMarker.exec(content) ?? /^(\[[ xX]\][ \t])/.exec(content)
      old = task?.[0] ?? old
      if (!removeList) prefix = "- " + (task?.[1] ?? "[ ] ")
    } else if (!removeList) {
      prefix = format === "bullet" ? "- " : ++ordinal + ". "
    }
    const at = from + offset + indent.length
    const shift = (pos: number) => pos < at ? 0 : prefix.length - Math.min(old.length, pos - at)
    anchor += shift(start)
    focus += shift(end)
    return indent + prefix + content.slice(old.length)
  }
  const insert = start === end ? rewrite(block, 0) : block.replace(/^[^\r\n]+/gm, rewrite)
  return { from, to, insert, start: anchor, end: focus }
}

export function documentTextChunks(text: string) {
  const size = 4096
  if (text.length <= size * 4) return [text]

  const chunks: string[] = []
  let start = 0
  while (start + size < text.length) {
    // 只在后半段回看，避免超长单行反复扫描整个前缀。
    const tail = text.slice(start + size / 2, start + size)
    const line = Math.max(tail.lastIndexOf("\n"), tail.lastIndexOf("\r"))
    const cut = line >= 0 ? line : Math.max(tail.lastIndexOf(" "), tail.lastIndexOf("\t"))
    let end = start + (cut < 0 ? size : size / 2 + cut + 1)
    if ((text[end - 1] === "\r" && text[end] === "\n") || text.codePointAt(end - 1)! > 0xffff)
      end++
    chunks.push(text.slice(start, end))
    start = end
  }
  if (start < text.length) chunks.push(text.slice(start))
  return chunks
}

export type ImportJob = {
  file: File
  key: string
  title: string
  submittedTitle?: string
  receipt?: string
  task?: string
  restart?: boolean
  unverified?: boolean
}
function fileTitle(name: string) {
  return Array.from(name.replace(/[\r\n]+/g, " ")).slice(0, documentTitleLimit).join("")
}
function newUploadKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("")
}
export function newImport(file: File): ImportJob {
  return { file, key: newUploadKey(), title: fileTitle(file.name) }
}
const draftExtensions = ["txt", "md", "markdown"]
export const draftFileAccept = draftExtensions.map((ext) => "." + ext).join(",")
export async function readDraftFile(file: File) {
  if (!draftExtensions.some((ext) => file.name.toLowerCase().endsWith("." + ext)))
    throw new Error("请选择 Markdown 或 TXT 文件。")
  if (file.size > 1024 * 1024) throw new Error("填入草稿的文件不能超过 1 MiB。")
  const bytes = await file.arrayBuffer().catch(() => {
    throw new Error("无法读取文件，请重新选择。")
  })
  let content: string
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new Error("文件编码不是 UTF-8，请转换后再选择。")
  }
  if (content.includes("\0")) throw new Error("文件含有空字符，请选择 UTF-8 纯文本文件。")
  if (!content.trim()) throw new Error("文件没有可填入的正文。")
  return { title: fileTitle(file.name), content }
}

const textExtensions = [...draftExtensions, "html", "htm", "svg", "csv"]
const conversionExtensions = ["pdf", "docx", "pptx", "xlsx"]
const imageExtensions = ["jpg", "jpeg", "webp", "png"]
const binaryExtensions = [...conversionExtensions, ...imageExtensions]
export const knowledgeImportAccept = [...textExtensions, ...binaryExtensions]
  .map((extension) => "." + extension)
  .join(",")

const mimeFormats = new Map([
  ["text/plain", "txt"], ["text/markdown", "md"], ["text/html", "html"], ["text/csv", "csv"],
  ["image/svg+xml", "svg"], ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
  ["application/pdf", "pdf"], ["application/vnd.ms-excel", "xls"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
])

// 旧资料可能缺少 file_type。格式只决定展示方式，不能据此推断可编辑或有原件。
export function documentFormat(node: DocumentNode) {
  if (node.node_type === "folder") return ""
  let format = node.file_type?.trim().toLowerCase()
  if (!format) {
    const name = node.file_name || (node.source_type === "file" ? node.title : "")
    const ext = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? ""
    if (textExtensions.includes(ext) || binaryExtensions.includes(ext) || ext === "xls") format = ext
    else if (node.source_type === "text") return "md"
    else if (node.source_type === "url") return ""
    else return mimeFormats.get(node.mime_type?.split(";", 1)[0].trim().toLowerCase() ?? "") ?? ""
  }
  return format === "jpeg" ? "jpg" : format === "markdown" ? "md" : format === "htm" ? "html" : format
}

export function originalFileName(node: Pick<DocumentNode, "title" | "file_type" | "file_name">) {
  const name = node.file_name || node.title
  const type = node.file_type?.toLowerCase()
  if (!type || !(binaryExtensions.includes(type) || type === "xls")) return name

  const matches = (value: string) => {
    const ext = value.toLowerCase().match(/\.([^.]+)$/)?.[1]
    return ext === type || (type === "jpg" && ext === "jpeg")
  }
  if (matches(name)) return name
  // 二进制原件导入后，file_name 可能是转换产生的同名 Markdown。
  const stem = node.file_name?.replace(/\.md$/i, "") || node.title
  if (matches(node.title) && node.title.slice(0, node.title.lastIndexOf(".")) === stem)
    return node.title
  return stem + "." + type
}

export function importFileFormat(file: File) {
  const extension = file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? ""
  if (!textExtensions.includes(extension) && !binaryExtensions.includes(extension)) return ""
  return extension === "markdown" ? "md" : extension
}

async function checkTextHeader(file: File) {
  try {
    const bytes = new Uint8Array(await file.slice(0, 3).arrayBuffer())
    return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "" : "正文超过 16 MiB"
  } catch {
    return "无法读取文件头，请重新选择文件。"
  }
}

export function fileIssue(file: File): string | Promise<string> {
  const format = importFileFormat(file)
  if (!format) return "格式不支持，请转换后再导入"
  if (!file.size) return "文件为空"
  if (!textExtensions.includes(format)) return file.size > assetByteLimit ? "文件超过 100 MiB" : ""
  if (file.size <= documentByteLimit) return ""
  // 服务端只去掉开头的一份 UTF-8 BOM。仅临界文件需要读取前三个字节，上传仍使用原件。
  return file.size > documentByteLimit + 3 ? "正文超过 16 MiB" : checkTextHeader(file)
}
export class Unconfirmed extends Error {
  constructor(options?: ErrorOptions) {
    super("未能确认操作结果，请刷新核对，避免重复提交。", options)
  }
}
function importedDocumentId(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim())
    throw new Unconfirmed()
  return value
}
export class RevisionConflict extends Error {
  constructor() {
    super("内容已更新，请复制未保存的内容，刷新后核对最新版本。")
  }
}
function validDetail(item: DocumentNode, kb: string) {
  return Boolean(
    item &&
    typeof item.id === "string" &&
    item.id.trim() &&
    item.kb_id === kb &&
    Number.isSafeInteger(item.revision) &&
    item.revision > 0 &&
    (item.node_type === "document" || item.node_type === "folder") &&
    typeof item.title === "string" &&
    typeof item.content_editable === "boolean" &&
    (!item.content_editable || typeof item.content === "string"),
  )
}
function id(value: string) {
  if (!value || value === "." || value === "..") throw new Error("资源标识无效")
  return encodeURIComponent(value)
}
function version(revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw new Error("请刷新后核对最新版本。")
  return { "If-Match": '"' + revision + '"' }
}
export class KnowledgeReadInterrupted extends Error {}
export const knowledgeUnavailable = "当前工作台暂不支持知识库。"
export class KnowledgeListAccessError extends Error {
  readonly status: 403 | 404
  constructor(status: 403 | 404) {
    super(status === 404 ? knowledgeUnavailable : "当前账号没有知识库访问权限。")
    this.status = status
  }
}
export class KnowledgeAuthorizationError extends Error {
  constructor() {
    super("请先授权工作台。如有未保存的修改，请复制后再返回知识库列表授权。")
  }
}

function matchesImageHeader(type: string, header: string) {
  switch (type) {
    case "image/png": return header.startsWith("\x89PNG\r\n\x1a\n")
    case "image/jpeg": return header.startsWith("\xff\xd8\xff")
    case "image/gif": return header.startsWith("GIF87a") || header.startsWith("GIF89a")
    case "image/webp": return header.startsWith("RIFF") && header.slice(8, 15) === "WEBPVP8"
    default: return false
  }
}

async function readAsset(response: Response, signal: AbortSignal, imageName?: string) {
  const { headers, body } = response
  const type = headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() || "application/octet-stream"
  const declared = headers.get("Content-Length")
  const length = declared === null ? undefined : Number(declared)
  const label = imageName ? "正文图片" : "原件"
  const tooLarge = label + "超过 100 MiB，无法读取。"
  const incomplete = label + "为空或传输不完整，请重新读取。"
  const expected = imageName && (imageName.endsWith(".jpg") ? "image/jpeg" : "image/" + imageName.split(".")[1])
  // HTML 本身也可能是合法原件；该接口只会以附件返回它，不接收登录页或接口错误信息。
  const invalidType = expected ? type !== expected : type === "application/json" || type.endsWith("+json") ||
    (type === "text/html" && headers.get("Content-Disposition")?.split(";", 1)[0].trim().toLowerCase() !== "attachment")
  if (!body || response.status !== 200 || headers.has("Content-Range") || invalidType ||
    (length !== undefined && (!Number.isSafeInteger(length) || length < 1 || length > assetByteLimit))) {
    await body?.cancel().catch(() => {})
    if (invalidType) throw new Error(imageName ? "正文图片格式不符合要求。" : "未收到原件，请检查访问权限后重试。")
    throw new Error(length !== undefined && length > assetByteLimit ? tooLarge : incomplete)
  }
  // 服务端流式输出通常没有长度。先限流再交给浏览器生成 Blob，不能等整份原件进内存后再判断。
  let received = 0
  const stream = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      if (received > assetByteLimit) throw new Error(tooLarge)
      controller.enqueue(chunk)
    },
  }), { signal })
  const blob = await new Response(stream, { headers: { "Content-Type": type } }).blob().catch(() => {
    signal.throwIfAborted()
    throw new Error(received > assetByteLimit ? tooLarge : incomplete)
  })
  // 浏览器会解压响应，压缩传输的 Content-Length 不是解压后的原件大小。
  const encoding = headers.get("Content-Encoding")?.trim().toLowerCase()
  if (!blob.size || (length !== undefined && (!encoding || encoding === "identity") && length !== blob.size))
    throw new Error(incomplete)
  if (imageName) {
    const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
    signal.throwIfAborted()
    if (!matchesImageHeader(type, String.fromCharCode(...header))) throw new Error("正文图片内容与格式不符。")
  }
  return blob
}

export function knowledgeClient(getToken: () => string | undefined, invalidate?: (reason: "change" | "access" | "authorization") => void) {
  function currentToken() {
    const token = getToken()
    if (!token) throw new KnowledgeAuthorizationError()
    return token
  }
  // 仅用于已有账号资源接口，不向 Agent API 或原件外链发送授权。
  async function request(path: string | { kb: string; image: string } | { history: string }, init: RequestInit = {}) {
    const token = currentToken()
    // 导入的 upload、query 都可能落库，由导入回执判断，不因每次 pending 而刷新目录。
    const mutation = init.method && typeof path === "string" && !path.includes("/imports/")
    const listing = typeof path === "string" && path.startsWith("?")
    const url = typeof path === "string"
      ? path === policyPath ? policyPath : "/api/v1/kb" + path
      : "history" in path
        ? "/api/v1/resources/shares?resource_type=kb&resource_id=" + id(path.history)
        : "/api/kb/" + id(path.kb) + "/assets/" + id(path.image)
    let response: Response
    try {
      response = await fetch(url, {
        ...init,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + token,
          ...(typeof init.body === "string"
            ? { "Content-Type": "application/json" }
            : {}),
          ...init.headers,
        },
      })
    } catch (error) {
      if (mutation) invalidate?.("change")
      if (init.signal?.aborted) throw error
      if (init.method) throw new Unconfirmed()
      throw new KnowledgeReadInterrupted("连接中断，请检查网络后重试。")
    }
    // 已超时或切换搜索词的旧响应不能再清除新首页的权限和缓存。
    if (listing) init.signal?.throwIfAborted()
    if (mutation && (response.ok || response.status >= 500 || response.status === 412)) invalidate?.("change")
    if (response.ok) return response
    if (response.status === 401) {
      if (invalidate && token === getToken()) invalidate("authorization")
      throw new KnowledgeAuthorizationError()
    }
    if (response.status === 403 || response.status === 404) {
      if (invalidate && typeof path === "string" && (init.method || listing || path.lastIndexOf("/") === 0) && token === getToken())
        invalidate("access")
      if (listing) throw new KnowledgeListAccessError(response.status)
      throw new Error("资源已移除或你没有访问权限。")
    }
    if (response.status === 412) throw new RevisionConflict()
    if (response.status === 428)
      throw new Error("缺少版本信息，请先核对最新版本。")
    if (init.method && response.status >= 500) throw new Unconfirmed()
    const data = await response.json().catch(() => null)
    if (response.status >= 500)
      throw new KnowledgeReadInterrupted(data?.error?.message || "服务暂时不可用，请稍后重试。")
    throw new Error(data?.error?.message || "操作失败，请重试。")
  }
  async function download(path: string | { kb: string; image: string }, signal: AbortSignal) {
    signal.throwIfAborted()
    const timeout = AbortSignal.timeout(120_000)
    const reading = AbortSignal.any([signal, timeout])
    const imageName = typeof path === "string" ? undefined : path.image
    try {
      const response = await request(path, { signal: reading })
      return await readAsset(response, reading, imageName)
    } catch (cause) {
      signal.throwIfAborted()
      if (timeout.aborted) throw new Error((imageName ? "读取正文图片" : "读取原件") + "超时，请检查网络后重试。")
      throw cause
    }
  }
  async function read<T>(path: string, signal: AbortSignal): Promise<T> {
    return (await request(path, { signal })).json()
  }
  async function readList(path: string, caller: AbortSignal) {
    caller.throwIfAborted()
    // 不取消其他分类共用的信号。即使底层请求或正文读取忽略取消，也要结束本次等待。
    const timeout = new AbortController()
    const signal = AbortSignal.any([caller, timeout.signal])
    const timer = setTimeout(() => timeout.abort(new KnowledgeReadInterrupted("读取知识库列表超时，请检查网络后重试。")), 15_000)
    let stop: () => void
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener("abort", stop, { once: true })
    })
    try {
      const result = read<{ knowledge_bases: Book[]; total_count: number; page?: number; page_size?: number }>(path, signal)
      return await Promise.race([stopped, result])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", stop!)
    }
  }
  async function policy(action: "write" | "share", signal: AbortSignal): Promise<PolicyMode> {
    const data = await read<{ value?: { kb?: { write?: unknown; share?: unknown } } }>(policyPath, signal)
    const mode = data?.value?.kb?.[action]
    if (mode === "allow" || mode === "approval" || mode === "deny") return mode
    throw new Error(action === "share" ? "未能读取知识库共享策略。" : "未能读取知识库写入策略。")
  }
  async function write<T>(
    path: string,
    body: unknown,
    existing?: DocumentNode,
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await request(path, {
      method: existing ? "PUT" : "POST",
      headers: existing ? version(existing.revision) : {},
      body: body instanceof FormData ? body : JSON.stringify(body),
      signal,
    })
    return response.json().catch(() => {
      throw new Unconfirmed()
    })
  }
  const base = (kb: string) => "/" + id(kb)
  const docs = (kb: string) => base(kb) + "/documents"
  const directoryChanged = () => new Error("目录已变化，请刷新后再操作。")
  async function documentPage(kb: string, page: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const result = await read<{
      items: DocumentNode[]
      total_count: number
      page: number
      page_size: number
    }>(docs(kb) + "?page_size=" + documentPageSize + "&page=" + page, signal)
    const offset = (page - 1) * documentPageSize
    if (
      !Array.isArray(result?.items) ||
      result.page !== page || result.page_size !== documentPageSize ||
      !Number.isSafeInteger(result.total_count) || result.total_count < 0 ||
      result.items.length !== Math.min(documentPageSize, Math.max(0, result.total_count - offset)) ||
      result.items.some(row => !row?.id || row.kb_id !== kb || !Number.isSafeInteger(row.revision) || row.revision < 1) ||
      new Set(result.items.map(row => row.id)).size !== result.items.length
    ) throw directoryChanged()
    return result
  }
  async function bookDetail(kb: string, signal?: AbortSignal) {
    const item = (await (await request(base(kb), { signal })).json()) as Book
    if (item?.id !== kb) throw new Error("知识库信息不匹配，请重新读取。")
    return item
  }
  return {
    async list(owner: Owner, q: string, page: number, signal: AbortSignal) {
      const result = await readList(
        "?" +
          new URLSearchParams({
            owner,
            q: q.trim(),
            page: String(page),
            page_size: String(knowledgePageSize),
          }),
        signal,
      )
      signal.throwIfAborted()
      const books = result?.knowledge_bases
      if (!Array.isArray(books) || !Number.isSafeInteger(result.total_count) || result.total_count < 0 ||
        (result.page !== undefined && result.page !== page) || (result.page_size !== undefined && result.page_size !== knowledgePageSize) ||
        books.length !== Math.min(knowledgePageSize, Math.max(0, result.total_count - (page - 1) * knowledgePageSize)) ||
        books.some(book => typeof book?.id !== "string" || !book.id || typeof book.name !== "string") ||
        new Set(books.map(book => book.id)).size !== books.length) throw new Error("知识库列表不完整，请刷新后重试。")
      return result
    },
    async recipients(type: Recipient["type"], q: string, signal: AbortSignal) {
      return searchRecipients(currentToken(), type, q, signal)
    },
    sharePolicy: (signal: AbortSignal) => policy("share", signal),
    writePolicy: (signal: AbortSignal) => policy("write", signal),
    async shareHistory(kb: string, signal: AbortSignal) {
      const response = await request({ history: kb }, { signal })
      return shareRecords(kb, await response.json())
    },
    async permissions(kb: string, signal: AbortSignal) {
      const data = await read<{
        revision: number
        grants: DirectGrant[]
        pending_shares: PendingShare[]
      }>("/permissions/list?kb_id=" + id(kb), signal)
      version(data.revision)
      return {
        revision: data.revision,
        grants: data.grants.map(directGrant),
        pending: (data.pending_shares ?? []).map((p) => {
          if (
            !p.subject_id ||
            !p.approval_id ||
            !["group", "user"].includes(p.subject_type) ||
            !["read_only", "read_write"].includes(p.requested_access_level) ||
            !["pending", "waiting_for_content"].includes(p.status)
          )
            throw new Error("未生效申请信息不完整，请重新核对后再修改。")
          return {
            id: p.subject_id,
            type: p.subject_type,
            name: p.name || p.subject_id,
            level: p.requested_access_level,
            status: p.status,
            approval: p.approval_id,
          }
        }),
      }
    },
    async share(
      kb: string,
      revision: number,
      rows: Grant[],
      previous: Grant[],
    ) {
      const grants = rows.map((r) => ({
        [r.type + "_id"]: r.id,
        access_level: r.level,
      }))
      const response = await request("/permissions/update", {
        method: "PUT",
        headers: version(revision),
        body: JSON.stringify({ kb_id: kb, grants }),
      })
      const data: {
        results?: ShareResult[]
        grants?: unknown[]
        revision?: number
      } = await response.json().catch(() => {
        throw new Unconfirmed()
      })
      // 全量保存的回执包括仍有效的对象和被移除的对象，不能用顶层审批单推断整批结果。
      const before = new Map(previous.map((g) => [grantKey(g), g]))
      const after = new Map(rows.map((g) => [grantKey(g), g]))
      const expected = new Map([...before, ...after])
      // 仅撤回申请且没有直接授权时，后端只返回空授权清单与新版本。
      if (
        !expected.size &&
        response.status === 200 &&
        Array.isArray(data?.grants) &&
        !data.grants.length &&
        data.revision &&
        data.revision > revision &&
        data.results === undefined
      )
        return "共享权限已更新。"
      if (!Array.isArray(data?.results)) throw new Unconfirmed()
      const messages: string[] = []
      let delayed = false
      let mixed = false
      for (const r of data.results) {
        const key = r?.subject_type + ":" + r?.subject_id
        const subject = expected.get(key)
        if (
          !subject ||
          r.resource_type !== "kb" ||
          r.resource_id !== kb ||
          r.access_level !== subject.level ||
          (after.has(key)
            ? ![
                "effective",
                "pending",
                "waiting_for_content",
                "denied",
              ].includes(r.status)
            : r.status !== "revoked")
        )
          throw new Unconfirmed()
        expected.delete(key)
        if (
          before.get(key)?.level === subject.level &&
          after.has(key) &&
          r.status !== "effective"
        )
          throw new Unconfirmed()
        if (r.status === "pending" || r.status === "waiting_for_content") {
          if (!r.approval_id) throw new Unconfirmed()
          delayed = true
        }
        if (r.status !== "effective" && r.status !== "revoked") mixed = true
        if (
          r.status === "effective" &&
          before.get(key)?.level === subject.level
        )
          continue
        const status = {
          effective: "已生效",
          revoked: "已移除直接授权",
          denied: "被拒绝",
          pending: "待审批",
          waiting_for_content: "待内容发布",
        }[r.status]
        messages.push(grantName(subject) + "：" + status)
      }
      if (
        expected.size ||
        delayed !== (response.status === 202) ||
        (!delayed && !data.revision)
      )
        throw new Unconfirmed()
      return mixed ? messages.join("；") + "。" : "共享权限已更新。"
    },
    book: bookDetail,
    async avatar(kb: string, signal: AbortSignal) {
      // avatar_path 只标识版本；读取始终按当前库 ID 构造固定的账号接口。
      const response = await request(base(kb) + "/avatar", { signal })
      const type = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase()
      const limit = 2 * 1024 * 1024
      if (response.status !== 200 || !type || !["image/png", "image/jpeg", "image/webp"].includes(type) ||
        Number(response.headers.get("Content-Length")) >= limit) {
        await response.body?.cancel()
        throw new Error("知识库图标不可用。")
      }
      const blob = await response.blob()
      if (!blob.size || blob.size >= limit) throw new Error("知识库图标不可用。")
      return blob
    },
    async save(name: string, description: string, book?: Book, avatar?: Blob) {
      if (!name.trim() || nameBytes(name) > nameLimit)
        throw new Error("知识库名称不能为空且不能超过 200 字节。")
      if (avatar !== undefined && (!(avatar instanceof Blob) || avatar.type !== "image/webp" || !avatar.size || avatar.size > avatarDraftLimit))
        throw new Error("图标无效，请重新选择图片。")
      const unpublished = book?.has_effective_content === false
      if (book && (book.review_status || unpublished)) {
        if (
          book.review_status !== "rejected" ||
          !book.approval_id ||
          !book.draft?.name
        )
          throw new Error("请核对申请状态后再修改。")
        // 未发布的创建申请没有资源版本。重提前核对原审批单，避免把已变化的申请当成旧草稿。
        const latest = await bookDetail(book.id)
        if (
          latest.review_status !== "rejected" ||
          latest.approval_id !== book.approval_id ||
          latest.has_effective_content !== book.has_effective_content ||
          latest.draft?.name !== book.draft.name ||
          latest.draft.description !== book.draft.description
        )
          throw new Error("申请已变化，请保留修改并刷新后核对。")
      }
      const payload = {
        name: name.trim(),
        description: description.trim(),
        ...(book?.tags && !book.draft
          ? { tag_ids: book.tags.map((t) => t.id) }
          : {}),
      }
      let body: string | FormData = JSON.stringify(payload)
      if (avatar) {
        const form = new FormData()
        form.set("metadata", body)
        form.set("avatar", avatar, "avatar.webp")
        body = form
      }
      const response = await request(book ? base(book.id) : "", {
        method: book ? "PUT" : "POST",
        headers: book && !unpublished ? version(book.revision) : {},
        body,
      })
      const result = await response.json().catch(() => null)
      if (
        typeof result?.id !== "string" ||
        !result.id.trim() ||
        (book && result.id !== book.id)
      )
        throw new Unconfirmed()
      if (response.status === 202) {
        if (
          result.review_status !== "pending" ||
          typeof result.approval_id !== "string" ||
          !result.approval_id.trim() ||
          result.resource_id !== result.id ||
          result.has_effective_content !== Boolean(book && !unpublished)
        )
          throw new Unconfirmed()
        return null
      }
      if (
        response.status !== (book ? 200 : 201) ||
        result.review_status ||
        !Number.isSafeInteger(result.revision) ||
        result.revision <= (book && !unpublished ? book.revision : 0) ||
        result.name !== payload.name ||
        (avatar && (!bookAvatarVersion(result) || result.avatar_path === book?.avatar_path)) ||
        (result.description ?? "") !== payload.description
      )
        throw new Unconfirmed()
      return result.id as string
    },
    async remove(book: Book) {
      const response = await request(base(book.id), {
        method: "DELETE",
        headers: version(book.revision),
      })
      if (response.status !== 204) throw new Unconfirmed()
    },
    async documents(kb: string, signal: AbortSignal) {
      const rows: DocumentNode[] = []
      const seen = new Set<string>()
      let total: number | undefined
      for (let page = 1; ; page++) {
        const result = await documentPage(kb, page, signal)
        if (total !== undefined && result.total_count !== total) throw directoryChanged()
        total = result.total_count
        for (const row of result.items) {
          if (seen.has(row.id)) throw directoryChanged()
          seen.add(row.id)
          rows.push(row)
        }
        if (rows.length === total) {
          if (rows.some((row) => row.parent_id && !seen.has(row.parent_id)))
            throw directoryChanged()
          return rows
        }
      }
    },
    async documentLearning(previous: DocumentLearning, page: number, signal: AbortSignal, submitted = false) {
      // 原始目录页按位置排序，通常一次即可命中。跨页移动后重新定位，不按标题猜测。
      const { kb_id, id } = previous
      const result = await documentPage(kb_id, page, signal)
      let row = result.items.find(item => item.id === id)
      if (!row && result.items.length < result.total_count) {
        const rows = await this.documents(kb_id, signal)
        row = rows.find(item => item.id === id)
        page = directoryResultPage(rows, id) ?? page
      }
      if (!row || row.node_type !== "document") throw new Error("文档已移除或不可访问，请返回目录核对。")
      const { node_type, revision, status, chunk_count, error_message } = row
      // 进入学习和普通失败可能不升版，但重新学习成功入队一定会升版。
      if (revision < previous.revision || (submitted && revision === previous.revision) ||
        !["pending", "learning", "learned", "failed"].includes(status) ||
        !Number.isSafeInteger(chunk_count) || chunk_count < 0 ||
        (error_message != null && typeof error_message !== "string"))
        throw new KnowledgeReadInterrupted("未能核对最新学习状态，请重试。")
      return { page, summary: { kb_id, id, node_type, revision, status, chunk_count, error_message } }
    },
    async document(kb: string, node: string, signal: AbortSignal) {
      const item = await read<DocumentNode>(docs(kb) + "/" + id(node), signal)
      if (!validDetail(item, kb) || item.id !== node)
        throw new Error("文档信息不完整或不匹配，请重新读取。")
      return item
    },
    async readerTarget(opened: DocumentNode, revision: number, signal: AbortSignal) {
      // 进度更新后只能使用重新核对过的完整文档，不能拿新版本操作阅读时未见过的内容。
      const latest = await this.document(opened.kb_id, opened.id, signal)
      if (latest.revision < revision || latest.node_type !== "document" ||
        latest.title !== opened.title || (latest.parent_id ?? null) !== (opened.parent_id ?? null) ||
        latest.content !== opened.content || latest.content_editable !== opened.content_editable ||
        latest.has_original !== opened.has_original || latest.file_name !== opened.file_name)
        throw new Error("文档已变化，请返回列表重新打开，核对内容和位置后再操作。")
      return latest
    },
    async image(kb: string, path: string, signal: AbortSignal) {
      const name = documentImageName(kb, path)
      if (!name) throw new Error("不是当前知识库的正文图片。")
      return { name, blob: await download({ kb, image: name }, signal) }
    },
    async original(kb: string, node: string, signal: AbortSignal) {
      return download(docs(kb) + "/" + id(node) + "/file/detail?preview=true", signal)
    },
    async saveDocument(
      kb: string,
      parent: string | null,
      folder: boolean,
      title: string,
      content: string | undefined,
      node?: DocumentNode,
    ) {
      // 目录摘要没有正文。重命名只发送标题，冲突后也不回写读取到的正文。
      if (content === undefined && (!node || node.kb_id !== kb || node.node_type !== (folder ? "folder" : "document")))
        throw new Error("无法确认要重命名的项目，请刷新目录。")
      const issue = documentTitleIssue(title, !folder && node?.content_editable && content !== undefined ? node.title : undefined)
      if (issue) throw new Error(issue)
      const body = node
        ? { title: title.trim(), ...(node.content_editable && content !== undefined ? { content } : {}) }
        : {
            title: title.trim(),
            content,
            parent_id: parent,
            node_type: folder ? "folder" : "document",
            source_type: "text",
          }
      if (!folder && body.content !== undefined) {
        const { error } = documentUsage(body.content)
        if (error) throw new Error(error)
      }
      const saved = await write<DocumentNode>(
        docs(kb) + (node ? "/" + id(node.id) : ""),
        body,
        node,
      )
      if (
        !validDetail(saved, kb) ||
        saved.node_type !== (folder ? "folder" : "document") ||
        (!node && (saved.parent_id ?? null) !== parent) ||
        (node && (saved.id !== node.id || saved.revision <= node.revision)) ||
        saved.title !== body.title ||
        (body.content !== undefined &&
          !folder &&
          saved.content !== body.content)
      )
        throw new Unconfirmed()
      return saved
    },
    async reorder(kb: string, order: DirectoryOrder, signal: AbortSignal): Promise<void> {
      const { node, from, to } = order
      const parent = node.parent_id ?? null
      // 接口只锁定源项版本，提交前另行核对用户确认过的相邻项。
      const rows = await this.documents(kb, signal)
      if (signal.aborted) throw new DOMException("已取消", "AbortError")
      const latest = directoryOrder(directoryRows(rows, parent), from, to)
      if (!latest || !sameOrderEntry(node, latest.node) ||
        !sameOrderEntry(order.previous, latest.previous) || !sameOrderEntry(order.next, latest.next))
        throw new RevisionConflict()
      const result = await write<{ succeeded: string[]; failed: unknown[] }>(docs(kb) + "/move", {
        ids: [node.id],
        parent_id: parent,
        expected_revisions: { [node.id]: node.revision },
        prev_id: latest.previous?.id,
        next_id: latest.next?.id,
      })
      if (!Array.isArray(result?.succeeded) || result.succeeded.length !== 1 || result.succeeded[0] !== node.id ||
        !Array.isArray(result.failed) || result.failed.length) throw new Unconfirmed()
    },
    async batch(
      kb: string,
      op: Operation,
      nodes: DocumentNode[],
      parent: string | null,
    ) {
      const ids = nodes.map((n) => n.id)
      if (
        !ids.length ||
        ids.length > batchLimit ||
        new Set(ids).size !== ids.length
      )
        throw new Error(
          "请重新选择要操作的项目，单次最多 " + batchLimit + " 项。",
        )
      const body =
        op === "restudy"
          ? { kb_id: kb, ids }
          : {
              ids,
              parent_id: parent,
              expected_revisions: Object.fromEntries(
                nodes.map((n) => [n.id, n.revision]),
              ),
            }
      const result = await write<{
        failed: { id: string; reason: string }[]
        succeeded: string[]
      }>(op === "restudy" ? "/documents/restudy" : docs(kb) + "/" + op, body)
      if (!Array.isArray(result?.succeeded) || !Array.isArray(result.failed))
        throw new Unconfirmed()
      const reported = [...result.succeeded, ...result.failed.map((f) => f?.id)]
      const unique = new Set(reported)
      if (reported.length !== ids.length || !ids.every((i) => unique.has(i)))
        throw new Unconfirmed()
      // 失败回执可能乱序；不同目录中也可能有同名项目。
      const reasons = new Map(result.failed.map(({ id, reason }) => [
        id, (typeof reason === "string" && reason.trim()) || "未提供失败原因",
      ]))
      const remaining = nodes.filter((n) => reasons.has(n.id))
      return {
        remaining,
        reasons,
        summary: remaining.length === 1 ? remaining[0].title + "：" + reasons.get(remaining[0].id)
          : remaining.length ? remaining.length + " 项失败" : "",
      }
    },
    async importFile(
      kb: string,
      parent: string | null,
      job: ImportJob,
      signal: AbortSignal,
      progress: (state: string) => void,
    ) {
      const path = base(kb) + "/imports/"
      const title = job.submittedTitle ?? job.title.trim()
      const format = importFileFormat(job.file)
      const conversion = conversionExtensions.includes(format)
      signal.throwIfAborted()
      // 首次提交才检查本地原件，不能因原件已不可读而阻止核对先前的导入回执。
      const issue = (job.submittedTitle === undefined && await fileIssue(job.file)) || documentTitleIssue(title)
      signal.throwIfAborted()
      if (issue) throw new Error(issue)
      // 首次提交后，重试沿用与上传标识绑定的名称，即使上次响应丢失。
      job.submittedTitle = title
      const uploadTimeout = imageExtensions.includes(format) ? 180_000 : 15 * 60_000
      const processing = AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)])
      function interrupted() {
        if (signal.aborted) return signal.reason
        job.unverified = true
        return new Unconfirmed({ cause: new Error("等待文件处理超时。") })
      }
      function wait(ms: number) {
        return new Promise<void>((resolve, reject) => {
          if (processing.aborted) return reject(interrupted())
          const cancel = () => {
            clearTimeout(timer)
            reject(interrupted())
          }
          const timer = setTimeout(() => {
            processing.removeEventListener("abort", cancel)
            resolve()
          }, ms)
          processing.addEventListener("abort", cancel, { once: true })
        })
      }
      // 核对被拒绝不能证明先前的提交失败。即使首次回执丢失、没有上下文，也保留待核对状态。
      async function send<T extends { status?: string; exists?: boolean }>(step: "upload" | "query" | "result", body: unknown) {
        const timeout = AbortSignal.timeout(step === "upload" ? uploadTimeout : 120_000)
        const requestSignal = AbortSignal.any([processing, timeout])
        try {
          requestSignal.throwIfAborted()
          const data = await write<T>(path + step, body, undefined, requestSignal)
          requestSignal.throwIfAborted()
          if (step === "result" ? data?.exists === true : data?.status !== "pending" && data?.status !== "failed")
            invalidate?.("change")
          job.unverified = true
          return data
        } catch (cause) {
          if (step !== "result" && (cause instanceof Unconfirmed || requestSignal.aborted)) invalidate?.("change")
          if (requestSignal.aborted) throw interrupted()
          if (step === "upload" && !job.unverified && !(cause instanceof Unconfirmed)) throw cause
          job.unverified = true
          throw cause instanceof Unconfirmed ? cause : new Unconfirmed({ cause })
        }
      }
      function complete(id: unknown) {
        const verified = importedDocumentId(id)
        job.unverified = false
        return verified
      }
      if (job.receipt) {
        progress("核对结果")
        const result = await send<{ exists: boolean; document_id?: string }>("result", { import_context: job.receipt })
        if (result?.exists === true) return complete(result.document_id)
        if (result?.exists !== false || result.document_id != null) throw new Unconfirmed()
        job.unverified = false
      }
      // 终态转换任务不能复用原 ID。仅在用户明确重试并核对旧回执后换一次键。
      if (job.restart && conversion) {
        job.key = newUploadKey()
        job.receipt = undefined
        job.task = undefined
        job.restart = false
      }
      const form = new FormData()
      form.set("file", job.file)
      form.set("upload_key", job.key)
      if (title !== job.file.name) form.set("title", title)
      if (parent) form.set("parent_id", parent)
      let retries = 0
      for (;;) {
        if (processing.aborted) throw interrupted()
        progress(job.task ? "正在解析" : "正在导入")
        const payload = job.task
          ? { task_context: job.task }
          : job.receipt
            ? { import_context: job.receipt }
            : form
        const data = await send<{
          status: string
          error?: string
          retryable?: boolean
          restart_required?: boolean
          task_context?: string
          import_context?: string
          document_id?: string
          poll_after_seconds?: number
        }>(job.task ? "query" : "upload", payload)
        if (!data || (data.status !== "completed" && data.document_id != null)) throw new Unconfirmed()
        if (data.import_context != null && (typeof data.import_context !== "string" || !data.import_context.trim()))
          throw new Unconfirmed()
        job.receipt = data.import_context ?? job.receipt
        if (data.status === "completed") return complete(data.document_id)
        if (data.status === "failed") {
          job.restart = conversion && data.restart_required === true
          // 只用已签发的上下文重试转换，不自动重传文件或重放付费识图。
          const retryable = conversion && !job.restart && data.retryable === true && job.receipt
          if (retryable && retries < 5) {
            const delay = Math.min(27_000, 3_000 * 2 ** retries) + Math.random() * 3_000
            retries++
            progress("等待重试 " + retries + "/5")
            await wait(delay)
            continue
          }
          if (!retryable) job.task = undefined
          job.unverified = false
          throw new Error(data.error || "文件处理失败")
        }
        const task = data.task_context ?? job.task
        if (data.status !== "pending" || typeof task !== "string" || !task.trim()) throw new Unconfirmed()
        job.task = task
        await wait(Math.max(1, data.poll_after_seconds || 3) * 1000)
      }
    },
  }
}
export type KnowledgeClient = ReturnType<typeof knowledgeClient>

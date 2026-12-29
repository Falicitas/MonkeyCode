import { fileSha256 } from "./file-sha256.ts"

export type UploadLimits = { maxFileBytes: number; maxChunkBytes: number }
export type UploadedFile = { uploadId: string; name: string }
export type DraftFile = { id: string; name: string; size: number; file?: File }
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0
export function uploadLimits(handshake: unknown): UploadLimits | undefined {
  const caps = obj(handshake) && handshake.agentCapabilities,
    meta = obj(caps) && caps._meta,
    u = obj(meta) && meta.uploads
  if (
    obj(u) &&
    u.version === 1 &&
    positive(u.maxFileBytes) &&
    positive(u.maxChunkBytes)
  )
    return {
      maxFileBytes: Math.min(u.maxFileBytes, 64 * 1024 * 1024),
      maxChunkBytes: Math.min(u.maxChunkBytes, 1024 * 1024),
    }
}
export function validateFile(file: File, limits: UploadLimits) {
  if (
    !file.name ||
    file.name === "." ||
    file.name === ".." ||
    [...file.name].length > 255 ||
    /[/\\\p{Cc}\ud800-\udfff]/u.test(file.name)
  )
    throw new Error("附件名无效，请重命名后再添加。")
  if (file.size > limits.maxFileBytes)
    throw new Error(
      "「" +
        file.name +
        "」超过设备的单文件上限（" +
        Math.ceil(limits.maxFileBytes / 1024) +
        " KB）。"
    )
}
type Transport = {
  user: string
  machine: string
  limits: UploadLimits
  rpc: (method: string, params: Record<string, unknown>) => Promise<unknown>
  chunk: (
    id: string,
    session: string,
    offset: number,
    body: Blob
  ) => Promise<Response>
}
export async function uploadFile(
  transport: Transport,
  sessionId: string,
  file: File,
  progress: (offset: number) => void
): Promise<UploadedFile> {
  validateFile(file, transport.limits)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(sessionId))
    throw new Error("上传目标会话无效。")
  const sha256 = await fileSha256(file)
  const uploadId = crypto.randomUUID(),
    ident = { sessionId, uploadId },
    request = { ...ident, name: file.name, size: file.size, sha256 }
  function checked(v: unknown, completed: boolean) {
    if (
      !obj(v) ||
      !obj(v.target) ||
      v.target.userId !== transport.user ||
      v.target.machineId !== transport.machine ||
      Object.entries(request).some(([k, x]) => v[k] !== x) ||
      v.purpose != null ||
      v.state !== (completed ? "completed" : "uploading") ||
      v.offset !== (completed ? file.size : 0)
    )
      throw new Error("设备上传回执与文件或会话不匹配。")
  }
  try {
    checked(await transport.rpc("_monkeyai/uploads/create", request), false)
    for (let offset = 0; offset < file.size;) {
      const end = Math.min(file.size, offset + transport.limits.maxChunkBytes)
      const result = await transport.chunk(
        uploadId,
        sessionId,
        offset,
        file.slice(offset, end)
      )
      if (
        result.status !== 204 ||
        result.headers.get("Upload-Offset") !== String(end) ||
        result.headers.get("Upload-Length") !== String(file.size)
      )
        throw new Error("附件分块未获设备确认（HTTP " + result.status + "）。")
      progress(end)
      offset = end
    }
    checked(
      await transport.rpc("_monkeyai/uploads/complete", {
        ...ident,
        _meta: { operationId: crypto.randomUUID() },
      }),
      true
    )
    return { uploadId, name: file.name }
  } catch (e) {
    void transport.rpc("_monkeyai/uploads/cancel", ident).catch(() => {})
    throw e
  }
}

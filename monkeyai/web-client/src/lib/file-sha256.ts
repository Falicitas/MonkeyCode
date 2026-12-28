import { bytesToHex } from "@noble/hashes/utils.js"

export async function fileSha256(file: Blob): Promise<string> {
  const data = new Uint8Array(await file.arrayBuffer())
  // 普通 HTTP 页面可能没有 WebCrypto，仍按同一份文件字节计算摘要。
  const subtle = globalThis.crypto?.subtle
  const digest = typeof subtle?.digest === "function"
    ? new Uint8Array(await subtle.digest("SHA-256", data))
    : (await import("@noble/hashes/sha2.js")).sha256(data)
  return bytesToHex(digest)
}

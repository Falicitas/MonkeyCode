// 成员接口只接受 ZIP；手动创建和目录导入使用相同的无压缩条目格式。
export function manualSkillPackage(name: string, description: string, instructions: string) {
  name = name.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) throw new Error("名称须以字母或数字开头，可包含连字符和下划线，最多 64 个字符。")
  if (!description.replaceAll("", "").trim() || !instructions.replaceAll("", "").trim()) throw new Error("请填写描述和技能指令。")
  const encode = new TextEncoder()
  const data = encode.encode(["---", "name: " + JSON.stringify(name), "description: " + JSON.stringify(description), "---", "", instructions, ""].join("\n"))
  if (data.length > 512 * 1024) throw new Error("技能正文不能超过 512 KiB。")
  return archive(name, [{ path: "SKILL.md", file: new Blob([data]), crc: checksum(data) }])
}

export function checksum(data: Uint8Array) {
  let crc = -1
  for (const octet of data) { crc ^= octet; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (-(crc & 1) & 0xedb88320) }
  return ~crc
}

export function archive(name: string, entries: { path: string; file: Blob; crc: number }[]) {
  const parts: BlobPart[] = [], headers: Blob[] = []
  let offset = 0, directorySize = 0
  for (const { path, file, crc } of entries) {
    const filename = new TextEncoder().encode(path)
    const local = new Uint8Array(30), h = new DataView(local.buffer)
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(12, 33, true)
    h.setUint32(14, crc, true); h.setUint32(18, file.size, true); h.setUint32(22, file.size, true); h.setUint16(26, filename.length, true)
    const central = new Uint8Array(46), c = new DataView(central.buffer)
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); central.set(local.subarray(4, 28), 6); c.setUint32(42, offset, true)
    headers.push(new Blob([central, filename])); parts.push(local, filename, file)
    offset += 30 + filename.length + file.size; directorySize += 46 + filename.length
  }
  const end = new Uint8Array(22), e = new DataView(end.buffer)
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true)
  e.setUint32(12, directorySize, true); e.setUint32(16, offset, true)
  return new File([...parts, ...headers, end], name + ".zip", { type: "application/zip" })
}

export async function folderSkillPackage(files: File[]) {
  const paths = new Set<string>(), root = files[0]?.webkitRelativePath.split("/")[0]
  if (!root || files.length >= 65535) throw new Error("请选择一个包含 SKILL.md 的技能文件夹。")
  let total = 22
  const entries = files.map(file => {
    const [base, ...segments] = file.webkitRelativePath.split("/")
    const path = segments.join("/"), length = new TextEncoder().encode(path).length
    if (base !== root || !path || length > 65535 || segments.some(s => !s || s === "." || s === ".." || s.includes(String.fromCharCode(92))) || paths.has(path)) throw new Error("文件夹中存在无效或重复的路径。")
    if (segments.some(s => s.startsWith("."))) throw new Error("文件夹包含隐藏文件，请选择仅含技能内容的目录。")
    paths.add(path); total += 76 + length * 2 + file.size
    return { path, file, crc: 0 }
  })
  if (!paths.has("SKILL.md")) throw new Error("所选文件夹根目录中没有 SKILL.md。")
  if (total > 500 * 1024 * 1024) throw new Error("技能包不能超过 500 MiB。")
  for (const entry of entries) entry.crc = checksum(new Uint8Array(await entry.file.arrayBuffer()))
  return archive(root, entries)
}

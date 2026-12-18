import type { ChatModel } from "./device-models"

// Redux 和持久化共用这份白名单，不保存目录原文、凭证绑定、会话选择或设备版本。
export type ResourceSummary = { id: string; name: string }
export type ModelSummary = Pick<ChatModel, "id" | "name" | "kind" | "group">
export type DisplayPreferences = { tool_summaries?: boolean; tool_use_summaries?: boolean; auto_title?: boolean }
export type DeviceConfigPreview = {
  budget?: number | null
  display?: DisplayPreferences
  skills?: string[]
  connectors?: string[]
  rules?: { available: string[]; values: string[] }
  experts?: ResourceSummary[]
  skillRows?: ResourceSummary[]
  connectorRows?: ResourceSummary[]
  counts: { skills?: number; connectors?: number; rules?: number }
}

export const previewLimit = 100
const database = "monkeyai.web.device-preview.v1"
const store = "previews"
const maxAge = 30 * 60_000
let generation = 0

const count = (n: unknown) => n === undefined || (typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
const label = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 256
const ids = (v: unknown) => Array.isArray(v) && v.length <= 10_000 && v.every(label)
const only = (v: unknown, keys: string[]) => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).every(key => keys.includes(key))
const summaries = (rows?: ResourceSummary[], limit = previewLimit) => rows === undefined ||
  (Array.isArray(rows) && rows.length <= limit && rows.every(row => only(row, ["id", "name"]) && label(row.id) && label(row.name)))

function validModels(rows: ModelSummary[]) {
  return Array.isArray(rows) && rows.length <= previewLimit && rows.every(row =>
    only(row, ["id", "name", "kind", "group"]) && label(row.id) && label(row.name) &&
    ["text", "image", "video"].includes(row.kind) && ["系统模型", "我的模型", "分享给我"].includes(row.group))
}

function valid(value: DeviceConfigPreview) {
  return only(value, ["budget", "display", "skills", "connectors", "rules", "experts", "counts", "skillRows", "connectorRows"]) &&
    (value.budget === null || (count(value.budget) && value.budget !== 0)) &&
    (value.skills === undefined || ids(value.skills)) && (value.connectors === undefined || ids(value.connectors)) &&
    (value.rules === undefined || (only(value.rules, ["available", "values"]) && ids(value.rules.available) && ids(value.rules.values))) &&
    (value.display === undefined || (only(value.display, ["tool_summaries", "tool_use_summaries", "auto_title"]) &&
      Object.values(value.display).every(flag => typeof flag === "boolean"))) &&
    summaries(value.experts, 2000) && summaries(value.skillRows) && summaries(value.connectorRows) &&
    only(value.counts, ["skills", "connectors", "rules"]) && count(value.counts.skills) && count(value.counts.rules) && count(value.counts.connectors)
}

// 每次只做一笔短事务。隐私模式、配额不足或升级被阻塞时退回纯内存，不阻塞设备读取。
function transact<T>(epoch: number, mode: IDBTransactionMode, run: (records: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T | undefined>(resolve => {
    if (epoch !== generation) return resolve(undefined)
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(store)
    open.onerror = open.onblocked = () => resolve(undefined)
    open.onsuccess = () => {
      const db = open.result
      try {
        if (epoch !== generation) return resolve(undefined)
        const tx = db.transaction(store, mode)
        tx.onabort = () => resolve(undefined)
        const request = run(tx.objectStore(store))
        tx.oncomplete = () => resolve(epoch === generation ? request.result : undefined)
      } catch {
        resolve(undefined)
      } finally {
        db.close()
      }
    }
  }).catch(() => undefined)
}

export function clearDeviceConfigCache() {
  generation++
  try { indexedDB.deleteDatabase(database) } catch { /* 浏览器禁用存储 */ }
}

export function deviceConfigCache(user: string, machine: string) {
  const epoch = generation
  // 模型来自独立的账号接口，刷新配置不能延长模型的有效期，反之亦然。
  const key = [user, machine], models = [user, machine, "models"]
  async function read<T>(key: string[], validate: (value: T) => boolean): Promise<T | undefined> {
    const entry = await transact(epoch, "readonly", records => records.get(key))
    if (epoch !== generation || !Number.isSafeInteger(entry?.savedAt)) return
    const age = Date.now() - entry.savedAt
    if (age >= 0 && age < maxAge && validate(entry.preview)) return entry.preview
  }
  function save(key: string[], preview: DeviceConfigPreview | ModelSummary[]) {
    const savedAt = Date.now()
    void transact(epoch, "readwrite", records => records.put({ savedAt, preview }, key))
  }
  return {
    read: () => read(key, valid),
    readModels: () => read(models, validModels),
    save(preview: DeviceConfigPreview) {
      if (valid(preview)) save(key, preview)
    },
    saveModels(items: ChatModel[]) {
      const rows = items.filter(item => item.ready).slice(0, previewLimit).map(({ id, name, kind, group }) => ({ id, name, kind, group }))
      if (validModels(rows)) save(models, rows)
    },
    removeModels() {
      void transact(epoch, "readwrite", records => records.delete(models))
    },
    remove() {
      void transact(epoch, "readwrite", records => {
        records.delete(models)
        return records.delete(key)
      })
    },
  }
}

export type DeviceConfigCache = ReturnType<typeof deviceConfigCache>

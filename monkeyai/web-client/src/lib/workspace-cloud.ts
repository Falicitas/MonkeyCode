import { deviceStatus, endpointAvailability, endpointStatus, type WorkspaceDevice } from "./workspace-devices.ts"
import type { DeviceGrant } from "./workspace-oauth.ts"

export type Environment = {
  id: string
  name: string
  phase: string
  reason?: string
  connectable: boolean
  machine_id: string | null
  desired: string
  generation: number
  observed_generation: number
  spec?: { runtime_package?: { architecture?: string }; resource?: { cpu_millis: number; memory_bytes: number } }
  runtime_version?: string
  usage?: { cpu_cores?: number; memory_bytes?: number }
  usage_stale?: boolean
  creationFailed?: boolean
  billing_stop_reason?: string
  billing?: {
    state: string; hourly_credits: string; settled_credits?: string; prepaid_until?: string; stop_reason?: string
    budget?: { low_balance: boolean; balance: string }
  }
}
export type Specification = {
  id: string
  version: number
  cpu_millis: number
  memory_bytes: number
}

export function environmentState(env: Environment) {
  if (env.observed_generation === env.generation && (env.phase === env.desired || env.phase === "failed")) return env.phase
  return env.desired === "running" ? "starting" : env.desired === "stopped" ? "stopping" : "deleting"
}

function runningCloudStatus(env: Environment, device?: WorkspaceDevice) {
  const status = device && endpointStatus(device)
  if (status && status !== "online") {
    // 两个目录不是同一时刻的快照；结论相反时等待下次刷新，不开放连接。
    return status === "offline" && env.connectable === true ? "waiting" : status
  }
  return env.connectable === true && env.machine_id ? "online" : "waiting"
}

export function cloudAvailability(env: Environment, device?: WorkspaceDevice) {
  const state = environmentState(env)
  if (state !== "running") return { status: state, label: deviceStatus(state), canConnect: false }
  const status = runningCloudStatus(env, device)
  return { status, label: deviceStatus(status), canConnect: status === "online" }
}

export type CloudMenuAction = "details" | "runtime" | "stop" | "delete"
export type PowerAction = "start" | "stop"

export function canPowerChange(env: Environment, action: PowerAction) {
  const state = environmentState(env)
  return action === "start" ? state === "stopped" : env.desired === "running" || (env.desired === "stopped" && state === "failed")
}

function canDeleteEnvironment(env: Environment) {
  return Number.isSafeInteger(env.generation) && env.generation >= 1 && (
    env.desired === "running" || env.desired === "stopped" || (env.desired === "deleted" && environmentState(env) === "failed")
  )
}

export function sameDeleteTarget(confirmed: Environment, latest?: Environment) {
  return !!latest && latest.id === confirmed.id && latest.generation === confirmed.generation && latest.name === confirmed.name &&
    latest.desired === confirmed.desired && canDeleteEnvironment(latest) && canDeleteEnvironment(confirmed)
}

export function cloudMenuItems(env: Environment, canChange: boolean, canDelete = canChange) {
  const state = environmentState(env)
  const removed = env.desired === "deleted"
  const items: { action: CloudMenuAction; disabled: boolean }[] = []
  if (state === "deleted") return items
  items.push({ action: "details", disabled: false })
  if (!removed) {
    items.push({ action: "runtime", disabled: false })
    if (state !== "stopped") items.push({ action: "stop", disabled: !canChange || !canPowerChange(env, "stop") })
  }
  if (canDeleteEnvironment(env)) items.push({ action: "delete", disabled: !canChange || !canDelete })
  return items
}
type Image = {
  id: string
  display_name: string
  architectures: string[]
  is_default: boolean
}
type Host = {
  id: string
  name: string
  architecture: string
  available: boolean
  billing: {
    cpu_credits_per_core_hour: string
    memory_credits_per_gib_hour: string
  }
}
export type Application = {
  name: string
  specification_id: string
  specification_version: number
  image_id: string
  host_id?: string
  request_key: string
}

export const cloudApplicationKey = (user: string) => "monkeyai.web.cloud-application:" + user

const messages: Record<string, string> = {
  generation_conflict: "云电脑状态已变化，请关闭窗口，核对最新状态后重新操作。",
  environment_must_stop: "请等待宿主确认停止后再启动。",
  idempotency_conflict: "操作请求与已有记录冲突，请刷新确认设备状态。",
  insufficient_credits:
    "积分不足，无法预付一小时。请联系管理员补充积分后重试。",
  specification_changed: "规格已变更，请重新选择。",
  specification_unavailable: "规格已下架，请重新选择。",
  image_unavailable: "系统镜像已下架，请刷新配置后重选。",
  image_architecture_mismatch: "镜像与宿主机架构不匹配。",
  host_access_denied: "当前账号没有该宿主机的使用权限，请联系管理员。",
  host_unavailable: "宿主机不可用，请刷新配置。",
  capacity_unavailable: "当前没有可用容量，请稍后重试或联系管理员。",
  configuration_unavailable: "云电脑配置未就绪，请联系管理员。",
}
export class CloudError extends Error {
  status: number
  code: string
  authorization: boolean
  constructor(status: number, code: string) {
    const authorization =
      status === 401 || (status === 403 && code !== "host_access_denied")
    super(
      authorization
        ? "当前授权缺少云电脑权限或已过期，请重新授权。"
        : messages[code] || "无法完成云电脑请求，请重试。"
    )
    this.status = status
    this.code = code
    this.authorization = authorization
  }
}
async function request(
  token: string,
  path: string,
  signal?: AbortSignal,
  body?: Application | { generation: number; request_key: string; version?: string },
  method: "POST" | "DELETE" = "POST"
) {
  const r = await fetch("/api/v1/" + path, {
    signal,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: {
      Authorization: "Bearer " + token,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { method, body: JSON.stringify(body) } : {}),
  })
  if (!r.ok) {
    const e = await r.json().catch(() => null)
    throw new CloudError(r.status, e?.error?.code || e?.code || "")
  }
  return r.json()
}

export async function changeEnvironmentPower(token: string, env: Environment, action: PowerAction): Promise<Environment> {
  if (!canPowerChange(env, action)) throw new Error("云电脑状态已变化，请刷新后重新确认。")
  const result = await request(token, "environments/" + encodeURIComponent(env.id) + "/" + action, undefined, {
    // 接受变更后代次递增；同一代的同一操作在回执丢失、重开页面后仍以原键重试。
    generation: env.generation, request_key: "web-" + action + "-" + env.id + "-" + env.generation,
  })
  const updated = result?.environment
  const op = result?.operation
  if (!updated || updated.id !== env.id || !Number.isSafeInteger(updated.generation) || updated.generation < env.generation ||
    typeof updated.phase !== "string" || !Number.isSafeInteger(updated.observed_generation) || !op?.id || op.environment_id !== env.id ||
    op.desired !== (action === "start" ? "running" : "stopped")) {
    throw new Error("未能确认启停回执，请刷新设备状态。")
  }
  return updated
}

export async function deleteEnvironment(grant: DeviceGrant | null, confirmed: Environment, latest?: Environment): Promise<Environment> {
  if (!grant?.token || grant.canManageEnvironments !== true || !(grant.expiresAt > Date.now())) {
    throw new Error("当前授权不能删除云电脑，请重新授权。")
  }
  if (!sameDeleteTarget(confirmed, latest) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(confirmed.id)) {
    throw new Error("云电脑状态已变化，请刷新后重新确认。")
  }
  const { id, generation } = confirmed
  const result = await request(grant.token, "environments/" + encodeURIComponent(id), undefined, {
    generation, request_key: "web-delete-" + id + "-" + generation,
  }, "DELETE")
  const env = result?.environment, op = result?.operation
  if (env?.id !== id || env.desired !== "deleted" || env.generation !== generation + 1 ||
    typeof env.phase !== "string" || !Number.isSafeInteger(env.observed_generation) || env.observed_generation < 0 || env.observed_generation > env.generation ||
    !op?.id || op.environment_id !== id || op.desired !== "deleted" || op.generation !== env.generation || (op.kind != null && op.kind !== "lifecycle")) {
    throw new Error("未能确认删除回执，请刷新设备状态。")
  }
  return env
}
async function items<T extends { id: string }>(
  token: string,
  path: string,
  signal: AbortSignal,
  paged = false
) {
  const result = new Map<string, T>()
  for (let page = 1; ; page++) {
    const data = await request(
      token,
      path + (paged ? "?page=" + page + "&page_size=100" : ""),
      signal
    )
    if (!Array.isArray(data.items) || (paged && data.page !== page))
      throw new Error("目录响应无效，请重试。")
    for (const row of data.items) {
      if (!row?.id) throw new Error("目录记录无效，请重试。")
      result.set(row.id, row)
    }
    if (!paged || data.items.length < 100) return [...result.values()]
  }
}
export async function getEnvironment(token: string, id: string, signal: AbortSignal): Promise<Environment> {
  const env = await request(token, "environments/" + encodeURIComponent(id), signal)
  if (env?.id !== id || typeof env.phase !== "string" || typeof env.desired !== "string" ||
      !Number.isSafeInteger(env.generation) || !Number.isSafeInteger(env.observed_generation)) {
    throw new Error("无法确认这台云电脑的详情。")
  }
  return env
}

export type CloudOperation = { id: string; desired: string; kind?: string; status: string; reason?: string; created_at: string; target_version?: string }
export const cloudOperationPageSize = 20
export async function cloudOperations(token: string, id: string, page: number, signal: AbortSignal): Promise<CloudOperation[]> {
  const data = await request(token, "environments/" + encodeURIComponent(id) + "/operations?page=" + page + "&page_size=" + cloudOperationPageSize, signal)
  if (data.page !== page || !Array.isArray(data.items)) throw new Error("无法读取操作记录，请重试。")
  return data.items
}

export type CloudRuntime = {
  current_version: string; latest_version: string; update_available: boolean; can_update: boolean; reason?: string; operation?: CloudOperation
}
export function cloudRuntime(token: string, id: string, signal: AbortSignal): Promise<CloudRuntime> {
  return request(token, "environments/" + encodeURIComponent(id) + "/runtime", signal)
}

export async function upgradeCloudRuntime(token: string, env: Environment, version: string) {
  if (env.desired !== "stopped" || !["stopped", "failed"].includes(environmentState(env)) || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)) {
    throw new Error("请先确认云电脑状态和目标版本。")
  }
  const result = await request(token, "environments/" + encodeURIComponent(env.id) + "/runtime/upgrade", undefined, {
    generation: env.generation, version, request_key: "web-upgrade-" + env.id + "-" + env.generation + "-" + version,
  })
  const op = result?.operation
  if (result?.environment?.id !== env.id || !op?.id || op.environment_id !== env.id || op.desired !== "stopped" || op.kind !== "runtime_upgrade" || op.target_version !== version) {
    throw new Error("未能确认更新回执，请核对操作记录。")
  }
}

export function listEnvironments(token: string, signal: AbortSignal) {
  return items<Environment>(token, "environments", signal, true)
}

export type CloudEntryStatus = "checking" | "not-enabled" | "no-visible-hosts" | "hosts-unavailable" | "available" | "unknown"

export async function readCloudEntry(token: string, inspectHosts: boolean, signal: AbortSignal): Promise<CloudEntryStatus> {
  const capabilities = await fetch("/api/auth/v1/capabilities", {
    signal, credentials: "omit", redirect: "error", cache: "no-store",
  })
  if (!capabilities.ok) return "unknown"
  const flag = (await capabilities.json())?.allow_cloud_computer
  if (flag === false) return "not-enabled"
  if (flag !== true) return "unknown"
  if (!inspectHosts) return "available"

  // 成员目录只含已配置且已授权的宿主。空目录不说明团队没有宿主或成员未获授权。
  const pageSize = 100
  for (let page = 1; ; page++) {
    const hosts = await request(token, "environment-hosts?page=" + page + "&page_size=" + pageSize, signal)
    if (hosts?.page !== page || !Array.isArray(hosts.items)) return "unknown"
    const rows: { available?: boolean }[] = hosts.items
    if (rows.some(row => row?.available === true)) return "available"
    if (rows.some(row => row?.available !== false)) return "unknown"
    if (rows.length < pageSize) return page === 1 && !rows.length ? "no-visible-hosts" : "hosts-unavailable"
  }
}

export const cloudAdminPath = "管理平台 → 资源管理 → 云电脑"

export function cloudEntryPolicy(status: CloudEntryStatus, hasPending: boolean) {
  const hint = status === "not-enabled" ? "当前团队空间未开放云电脑申请。"
    : status === "no-visible-hosts" ? "暂无可申请的云电脑资源。"
    : status === "hosts-unavailable" ? "云电脑资源暂不可用，可稍后刷新。"
    : status === "checking" ? "正在确认云电脑配置…" : null
  const notice = hint && status !== "checking" ? hint + "请联系管理员：" + cloudAdminPath + "。" : hint
  // 许可限制新申请，不应挡住对原请求的幂等确认。旧服务没有能力接口时保留原流程。
  return { status, hint, notice, hasPending, action: hasPending ? "恢复原申请" : notice ? null : "申请云电脑" } as const
}

export async function environments(
  token: string,
  signal: AbortSignal,
  failedCreates: Set<string>
) {
  const result = await listEnvironments(token, signal)
  return Promise.all(
    result.map(async (env) => {
      // 初次启动后发生的运行故障也可能处于第一代；只有创建操作失败才移除卡片。
      if (
        env.phase !== "failed" ||
        env.desired !== "running" ||
        env.generation !== 1 ||
        env.observed_generation !== env.generation
      )
        return env
      if (failedCreates.has(env.id)) return { ...env, creationFailed: true }
      const ops = await items<{
        id: string
        kind?: string
        generation: number
        desired: string
        status: string
      }>(
        token,
        "environments/" + encodeURIComponent(env.id) + "/operations",
        signal,
        true
      ).catch((error: unknown) => {
        if (signal.aborted) throw error
        return null
      })
      if (!ops) return env
      const creationFailed = ops.some(
        (op) =>
          (!op.kind || op.kind === "create") &&
          op.generation === 1 &&
          op.desired === "running" &&
          op.status === "failed"
      )
      if (creationFailed) failedCreates.add(env.id)
      return { ...env, creationFailed }
    })
  )
}

export function isDeviceTransitioning(status: string) {
  return ["applying", "starting", "stopping", "deleting"].includes(status)
}

export function workspaceDeviceList(
  devices: WorkspaceDevice[],
  clouds: Environment[]
) {
  const byMachine = new Map(
    clouds.filter((c) => c.machine_id).map((c) => [c.machine_id, c])
  )
  const registered = new Set(devices.map((d) => d.machine_id))
  const visible = (c: Environment) => !c.creationFailed && environmentState(c) !== "deleted"
  function cloudRow(c: Environment, d?: WorkspaceDevice) {
    const availability = cloudAvailability(c, d)
    const pending = c.generation === 1 && (availability.status === "starting" || (availability.status === "waiting" && !c.connectable))
    const status = pending ? "applying" : availability.status
    return {
      key: "cloud:" + c.id,
      machine_id: c.machine_id || "",
      display_name: d?.display_name || c.name,
      platform: d?.platform || "linux",
      arch: d?.arch || c.spec?.runtime_package?.architecture || "",
      status,
      availability,
      cloud: true,
      startTarget: canPowerChange(c, "start") ? c : null,
    }
  }
  const rows = devices.flatMap((d) => {
    const c = byMachine.get(d.machine_id)
    if (!c) {
      const availability = endpointAvailability(d)
      return [{ ...d, status: availability.status, availability, key: "device:" + d.machine_id, cloud: false, startTarget: null }]
    }
    return visible(c) ? [cloudRow(c, d)] : []
  })
  for (const c of clouds)
    if (visible(c) && (!c.machine_id || !registered.has(c.machine_id)))
      rows.push(cloudRow(c))
  const applying = rows.filter((d) => d.status === "applying").length
  return { rows, applying }
}
export async function cloudCatalog(token: string, signal: AbortSignal) {
  const [specs, images, hosts] = await Promise.all([
    items<Specification>(token, "environment-specifications", signal),
    items<Image>(token, "system-images", signal),
    items<Host>(token, "environment-hosts", signal, true),
  ])
  return { specs, images: images.filter((i) => i.architectures?.length), hosts }
}
export function estimate(spec: Specification, host: Host) {
  const cpu = host.billing?.cpu_credits_per_core_hour,
    mem = host.billing?.memory_credits_per_gib_hour
  if (
    ![cpu, mem].every(
      (v) => typeof v === "string" && /^\d+(\.\d{1,6})?$/.test(v)
    )
  )
    return null
  const rate =
    (Number(cpu) * spec.cpu_millis) / 1000 +
    (Number(mem) * spec.memory_bytes) / 1024 ** 3
  return Number.isFinite(rate) ? rate : null
}
export async function createEnvironment(token: string, body: Application) {
  const data = await request(token, "environments", undefined, body)
  if (
    !data.environment?.id ||
    !data.operation?.id ||
    data.operation.environment_id !== data.environment.id
  )
    throw new Error("未能确认申请结果。")
  return data.environment as Environment
}

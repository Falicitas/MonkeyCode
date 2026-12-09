import { CloudError, getEnvironment, cloudOperations, cloudRuntime, environmentState, type Environment, type CloudOperation, type CloudRuntime } from "./workspace-cloud.ts"

const failureReasons: Record<string, string> = {
  apply_failed: "操作未完成，请停止或删除这台云电脑后查看结果。",
  inspect_failed: "暂时无法确认云电脑状态，请联系管理员。",
  process_exited: "云电脑已意外停止。",
  local_state_conflict: "云电脑状态异常，请联系管理员。",
  runtime_failed: "云电脑未能完成启动，请联系管理员。",
  runtime_upgrade_failed: "更新失败，请在详情中重试。",
}

export function cloudFailureReason(reason?: string) {
  if (!reason) return null
  return Object.hasOwn(failureReasons, reason) ? failureReasons[reason] : "操作失败"
}

const billingStates: Record<string, string> = {
  free: "当前免费", disabled: "未启用计费", waiting: "等待计费", running: "按小时计费中", stopped: "计费已停止", unknown: "计费状态未确认",
}
const stopReasons: Record<string, string> = { insufficient_credits: "余额不足以续费", billing_unavailable: "计费服务暂不可用" }
const outcomes: Record<string, string> = { pending: "进行中", succeeded: "已完成", failed: "失败", superseded: "已被后续操作替代" }

export function cloudOperationOutcome(status: string) {
  return Object.hasOwn(outcomes, status) ? outcomes[status] : "状态未确认"
}

// 积分是最多六位小数的十进制字符串；只格式化，不用浮点数重算账单。
function credits(value?: string) {
  if (typeof value !== "string" || !/^-?\d+(?:\.\d{1,6})?$/.test(value)) return null
  const [whole, fraction] = value.split(".")
  const decimal = fraction?.replace(/0+$/, "")
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (decimal ? "." + decimal : "")
}

export function cloudBillingDetails(env: Environment) {
  const b = env.billing
  const reason = b?.stop_reason || env.billing_stop_reason
  if (!b && !reason) return null
  return {
    state: b ? (Object.hasOwn(billingStates, b.state) ? billingStates[b.state] : billingStates.unknown) : null,
    hourly: b?.state !== "disabled" ? credits(b?.hourly_credits) : null,
    settled: credits(b?.settled_credits),
    paidUntil: b?.prepaid_until && Number.isFinite(Date.parse(b.prepaid_until)) ? b.prepaid_until : null,
    lowBalance: b?.budget?.low_balance ? credits(b.budget.balance) : null,
    stopReason: reason ? (Object.hasOwn(stopReasons, reason) ? stopReasons[reason] : "原因未确认") : null,
  }
}

export type CloudPanelSnapshot = {
  environment: Environment | null; runtime: CloudRuntime | null; operations: CloudOperation[] | null
  page: number | null; error: string; denied: boolean
}

export function cloudVersionAction(env: Environment, runtime: CloudRuntime | null) {
  if (!runtime?.latest_version || !runtime.update_available || runtime.operation?.status === "pending" || env.desired === "deleted") return null
  const stopped = env.desired === "stopped" && ["stopped", "failed"].includes(environmentState(env))
  if (runtime.can_update) return stopped ? "upgrade" : null
  const mustStop = ["environment_must_stop", "请先停止环境并等待宿主确认", "请先确认容器已停止"].includes(runtime.reason ?? "")
  return (mustStop || !runtime.reason) && (env.desired === "running" || (stopped && env.phase === "failed" && mustStop)) ? "stop" : null
}

// 一次只读一轮。切换实例、页码或关闭弹窗后，即使旧请求晚到也不发布。
export function watchCloudPanel(token: string, id: string, page: number | null, publish: (value: CloudPanelSnapshot) => void) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 3000
  async function read() {
    const [detail, runtime, history] = await Promise.allSettled([
      getEnvironment(token, id, signal), cloudRuntime(token, id, signal),
      page === null ? null : cloudOperations(token, id, page, signal),
    ])
    if (signal.aborted) return
    const absentRuntime = runtime.status === "rejected" && runtime.reason instanceof CloudError && runtime.reason.status === 404
    const issues = [detail, history, ...(absentRuntime ? [] : [runtime])].flatMap(r => r.status === "rejected" ? [r.reason] : [])
    const auth = issues.find(e => e instanceof CloudError && e.authorization)
    const error = auth ? auth.message : issues.length ? "暂时无法读取云电脑的完整信息。" : absentRuntime && page === null ? "无法获取这台云电脑的版本信息。" : ""
    publish({
      environment: !auth && detail.status === "fulfilled" ? detail.value : null,
      runtime: !auth && runtime.status === "fulfilled" ? runtime.value : null,
      operations: !auth && history.status === "fulfilled" ? history.value : null,
      page, error, denied: !!auth,
    })
    if (auth || signal.aborted || (absentRuntime && page === null && !issues.length)) return
    delay = issues.length ? Math.min(delay * 2, 30_000) : 3000
    timer = setTimeout(() => void read(), delay)
  }
  void read()
  return () => { controller.abort(); clearTimeout(timer) }
}

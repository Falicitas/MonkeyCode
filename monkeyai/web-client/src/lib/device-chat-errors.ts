import i18n from "i18next"

const reasons = new Map<string, string>([
  ["session_reads_unavailable", "当前设备不支持通过数据通道读取历史，请更新执行端。"],
  ["session_read_failed", "会话正文读取失败，请重试。"],
  ["session_read_too_large", "这次读取超出了正文大小限制。"],
  ["session_read_busy", "正在读取的会话正文较多，请稍后重试。"],
  ["runtime_not_ready", "运行时启动超时，请稍后重试。"],
  ["runtime_exited", "运行时已退出，正在重新启动。"],
  ["runtime_stopped", "运行时已停止。"],
  ["device_offline", "目标设备暂时不可连接，请检查它是否在线并开启远程访问。"],
  ["model_unavailable", "当前模型不可用。请选择其他可用模型，或在设置中刷新模型列表后再试。"],
  ["project_folder_missing", "项目文件夹不见了，可能被改名、移走或删掉了。在侧栏的项目菜单里重新指定文件夹，或把它放回原位。"],
  ["workspace_missing", "这个任务的工作目录不见了，可能被改名、移走或删掉了。"],
  ["invalid_cwd", "这个文件夹不可用，请选择一个已存在的文件夹。"],
  ["engine_cancelled", "已停止回复"],
  ["engine_timeout", "等待上游响应超时，请重试。"],
  ["engine_no_result", "引擎没有返回结果，请重试。"],
  ["engine_internal", "引擎内部出错，请重试；反复出现可在诊断页查看日志。"],
  ["session_running", "任务正在执行，请在结束后修改设置。"],
  ["Session is busy; cannot change thinking while running", "任务正在执行，请在结束后修改设置。"],
  ["Session is not running", "本轮已经结束，这条消息会作为新一轮接着发出。"],
  ["Session is no longer accepting steer messages", "本轮已经结束，这条消息会作为新一轮接着发出。"],
])

// 执行端将模型 401、403 都归为 upstream_unauthorized。只认原因码或旧版完整报错，不匹配日志正文。
export function isModelAuthError(reason: string) {
  const value = reason.trim().replace(/^(?:CodedError|Error): /, "")
  return /^upstream_unauthorized(?::|$)/.test(value) ||
    /^API error (?:401|403)\b/.test(value) ||
    value === "模型服务拒绝了这次请求（鉴权失败），请检查模型配置里的密钥。"
}

export function friendlyError(reason: string) {
  if (isModelAuthError(reason)) return i18n.t("schedule:upstream_unauthorized")
  // 只识别错误开头的目标码，不能把日志正文中提到的 stale_goal 当成本轮原因。
  const code = reason.trim().replace(/^(?:CodedError|Error): /, "").split(":", 1)[0]
  if (/^(stale_goal|goal_mode_unavailable|goal_exists|invalid_limits|owner_changed|invalid_transition|confirmation_required|goal_not_found|session_busy)$/.test(code)) return i18n.t("goal:errors." + code)
  if (/^(usage_unknown|provider_usage_limit|token_budget|auto_turn_budget|active_time_budget|user_paused|resume_confirmation|interrupted_unknown|handoff_recovery_confirmation)$/.test(code)) return i18n.t("goal:stopReasons." + code)
  if (/^(internal error|unknown error)$/i.test(reason)) return "操作失败，未收到具体原因，请重试。"
  return reasons.get(reason) ?? reason
}

export function errorSummary(reason: string) {
  const retry = /^provider retry limit reached after \d+ retries:\s*/i.exec(reason)
  if (retry) {
    const cause = reason.slice(retry[0].length).trim()
    const reset = /^(?:Post|Get) "[^"\r\n]+": (?:read|write) tcp [^\r\n]+: (?:connection reset by peer|(?:wsarecv|wsasend): An existing connection was forcibly closed by the remote host\.?)$/i.test(cause)
    return reset ? "模型服务连接中断，请稍后重试。" : "模型请求多次重试后仍未成功。"
  }
  return friendlyError(reason)
}

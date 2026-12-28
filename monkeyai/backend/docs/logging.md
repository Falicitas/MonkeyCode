# 后端运行日志

后端默认输出 `key=value` 文本日志，也可选择 JSON 格式。每个 HTTP 请求在完整路由入口生成本地 `request_id`，响应头为 `X-Request-ID`；客户端及上游同名头不能覆盖它。审计复用该 ID，模型的上游响应 ID 则写在 `response_id`，数据库中的原有对账 ID 语义不变。

HTTP 运行日志使用 `path` 记录入口请求的实际路径，不再输出模板化的 `route`。例如 `GET /items/42?limit=10` 默认记录为 `method=GET path=/items/42`。路径在路由匹配和代理改写前保存，未匹配请求及沿用请求上下文的异步任务也能按原路径检索。查询参数不写入 `path`；中转链接只遮盖路径中的授权凭证段。

普通请求完成记录为 DEBUG，健康检查成功不逐条记录。`http.request.completed` 表示 HTTP 处理结束；`model.call.completed` 表示上游或流式解析结束，两者可能发生在不同时间。HTTP 200、用量已知均不能单独证明模型调用成功。

业务层记录具体失败原因，HTTP 中间件独立记录请求结果。即使业务层已经打印错误，非预期的 5xx 或中断仍会产生 `http.request.failed`，通过 `request_id` 关联。预期错误和已取消请求不触发这条失败日志，错误响应摘要 `http.response.error` 仍按响应状态和业务码单独记录。

## 配置

以下环境变量由创建根 logger 的独立入口读取；嵌入式 `server.Run` 使用调用方提供的最终 logger，不重新读取配置覆盖它。

| 环境变量 | 默认值 | 约束 |
| --- | --- | --- |
| `MONKEYAI_LOG_LEVEL` | `warn` | 启动参数 `--log-level` 优先 |
| `MONKEYAI_LOG_FORMAT` | `text` | 可选 `text`、`json`，启动参数 `--log-format` 优先 |

设置 `MONKEYAI_LOG_FORMAT=json` 或运行 `monkeyai-server --log-format=json` 可改用 JSON。两种格式共用日志级别和请求关联。未知格式会阻止启动。修改格式需要重启进程，不影响 `log-level` 命令的 JSON 输出或运行时调级。

未设置环境变量和启动参数时，默认级别为 WARN；显式设置 `info` 或 `debug` 仍按指定级别生效。无效日志级别会使入口启动失败，不回显配置值。旧的 `MONKEYAI_LOG_DEDUP_*` 环境变量不再读取。

## 日志规范

- JSON 和文本按 `time → level → msg → error → event → 业务字段 → request_id → trace_id` 输出。字段按需提供，不补空值。
- 有异常：`msg` 说明失败步骤，`error` 保留底层原文。例如 `slog.With("error", err).WarnContext(ctx, "读取模型配置失败")`。
- 纯业务拒绝：`msg` 直接说明原因，必要时包含期望值和实际值，不构造 `error`。正常事件只记关键状态变化。
- 业务字段通常 2～5 个，只留检索、关联或统计需要的值。调用方排除凭据，Logger 不解析内容、不脱敏、不提供备用输出。

`request_id` 和 `trace_id` 由处理器在实际写入时从上下文提取。业务代码不手填这两个字段。宿主的根 logger 与派生实例共享 `slog.LevelVar`。在同一实例运行 `monkeyai-server log-level get`、`monkeyai-server log-level set debug` 或 `monkeyai-server log-level reset` 即可查询、临时修改或恢复启动级别。

## 排障示例

会话上报 403：按 `code=device_identity_required` 查找 `http.response.error`。`phase` 指明校验阶段，`msg` 说明条件，例如“在线摘要的 lease_epoch 必须为正数，实际为 0”。

运行端请求 503：在 `http.response.error` 中查找 `phase=runtime_access`。授权拒绝时 `msg` 说明首个不满足的条件；查询失败时 `error` 保留原始异常。内部详情不写入客户端响应。

```text
level=ERROR msg="云环境代次不匹配，期望 12，实际 11" event=http.response.error status=503 code=authorization_state_unavailable
level=ERROR msg=查询云环境授权状态失败 error="context deadline exceeded" event=http.response.error status=503 code=service_unavailable
```

`internal/upstream` 只读取或提取诊断字段，不输出日志。仅在 WARN 已启用且响应体无需再用时调用 `upstream.Response`，之后仍由调用方关闭响应。即使业务只接受 HTTP 200，其他 2xx 也只记录状态和上游请求编号，不读取正文。认证失败选择 `upstream.AuthAttrs`；代理转发只处理响应副本。业务调用点决定日志级别、事件名和文案。

LDAP 服务账号绑定失败时，按响应中的 `trace_id` 查找 WARN 事件 `ldap.service_bind.failed`。若目录返回 LDAP 结果码，`ldap_result_code` 为其数值（例如 8 表示要求更强的认证方式），`error` 保留具体诊断并遮盖其中回显的服务账号密码。

后台依赖检查每次失败都记录具体错误，实际检查恢复后输出一次恢复事件。默认运行日志不再自动输出 `source`（函数、文件和行号），保留请求 ID、动态日志级别、审计关联及 panic 堆栈。

错误处理遵循“向上返回或记录原始错误”的原则。异步任务、计费补偿、状态更新、事务回滚、流关闭、临时文件清理及响应写入均检查返回值；需要转换为客户端固定提示或继续降级处理时，先记录原始原因。事务已结束后的回滚和已清理的临时文件按正常状态识别。日志写入失败时，Handler 直接返回写入错误，不向 stderr 另写一份。标准库 `slog.Logger` 的打印方法不返回该错误。

转换为 `web.Error` 或 `resource.Error` 时用 `WithCause(err)` 保留原始异常。纯业务拒绝用 `web.Reject`。如内部诊断不同于客户端提示，用 `logging.ResponseDetail(ctx, msg, err)` 单独指定响应日志，业务拒绝传 `nil`。

刷新访问令牌失败时，按 `identity.token.refresh.failed` 检索。`invalid_grant` 的具体原因写入 `msg`，例如 `refresh_replay`（重放）和 `grant_revoked`（授权已撤销）。不记录完整令牌。

## 上游失败诊断

业务码不能替代原始错误。返回通用提示、进入重试或异步结算前，在仍能拿到原始原因的边界记录一次。Go 错误用 `%w` 保留错误链或直接传入 `"error", err`。不得只记录错误类型，不要将唯一的失败原因放在 DEBUG 级别。

HTTP 非成功、200 业务错误、JSON-RPC、SSE 和轮询终态都适用。按 `request_id`、`job_id` 或 `transaction_id` 关联日志，查看 `upstream_status`、`upstream_request_id`、`upstream_error_code` 和 `error`。上游错误和本地读取错误同时发生时，`error` 保留读取错误原文，上游错误正文单独限量保留在 `upstream_body`，超限标记 `upstream_body_truncated`。不要记录请求正文、认证头、成功的生成内容或令牌响应；针对实际密钥值脱敏，不删除整条错误。代理转发、客户端提示和计费语义不因日志改变。

语音识别和管理员「测试识别」共用 `event=upstream.failed module=asr`。按 `request_id` 关联请求，结合 `provider`、`model_id`、`stage` 定位批量提交或实时握手、收发等阶段。HTTP 失败查看 `upstream_status`、`error` 和可用的 `upstream_body`；错误正文最多采集 16 KiB，WebSocket 握手失败时客户端库最多提供前 1024 字节。HTTP 200 业务失败及实时错误事件只提取错误信息，不打印完整识别结果或音频 Data URI。

回归测试使用 `logging.New` 和 WARN 级别，断言最终 JSON 包含上游原因、关联标识，不含凭证，并核对对外响应。

## 部署

Compose 为各服务使用 `json-file` 轮转，默认每文件 20 MiB、保留 5 个文件，可通过 `MONKEYAI_LOG_MAX_SIZE`、`MONKEYAI_LOG_MAX_FILES` 调整。现有容器需要重建才能采用新的 Docker 日志驱动设置。重复故障会逐条写入容器日志，日志保留量由轮转配置控制。

Nginx 日志调整暂缓，沿用本次 PR 之前的 access/error 日志配置；本次后端日志改造不改变 Nginx 的输出格式、开关和日志诊断范围。

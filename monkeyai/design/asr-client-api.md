# 聊天语音输入（ASR）客户端接入指南

本仓提供模型目录和语音识别网关。本文面向桌面客户端开发和联调人员，描述现有服务端的通信约定；麦克风采集、草稿编辑和界面交互由客户端工程负责。本期不提供浏览器录音、文件上传、任务查询或断线续传接口。

**一次录音使用一条 WebSocket 连接。停止录音要发 `input.commit` 并继续接收；取消录音才直接关闭连接。只有 `session.completed` 表示整次识别成功。**

## 1. 最短接入路径

| 顺序 | 客户端动作 | 服务端响应与下一步 |
| --- | --- | --- |
| 1 | 用账号访问令牌请求 `GET /api/v1/models?kind=asr` | 找到可用项，保留其 `model` 原值和 `model_gateway.base_url` |
| 2 | 用同一账号的模型调用密钥连接 `WS /v1/audio/realtime` | HTTP 101 只代表升级成功，还不能发音频 |
| 3 | 升级后 10 秒内发一条 `session.start` 文本消息 | 收到 `session.created` 才开始采集，按返回的时长上限倒计时；首条响应也可能是 `error` |
| 4 | 按采集节奏发 PCM 二进制消息，同时持续读取服务端事件 | 实时模型可返回中间结果；录音期间没有文字也可能正常 |
| 5 | 用户停止时先发完尾帧，再发一次 `input.commit`。若已录满，停止发音频，等待自动提交 | 继续接收分句和终态，不能在提交后立即断开 |
| 6 | 收到 `session.completed` 后用 `text` 一次性回填，或收到 `error` 后提示失败 | 释放麦克风和连接；再次录音必须新建连接，不重放旧音频 |

## 2. 获取模型与建立连接

### 2.1 两种凭据不能互换

| 用途 | 凭据 | 使用位置 |
| --- | --- | --- |
| 查目录 | 登录取得的 OAuth access token | 账号 API 的 `Authorization: Bearer <access_token>` |
| 语音识别 | 具有 `model:invoke` 权限的用户调用密钥 | WS 握手的 `X-Api-Key: <调用密钥>` 或 `Authorization: Bearer <调用密钥>`，二选一；前者优先 |

复用已有的模型调用密钥，不为每段录音新建密钥。账号切换时同步清理旧目录、模型选择和连接。密钥管理见[工作 Agent 登录与设置](agent-auth-settings.md)。供应商凭据、OSS 地址和上游任务 ID 均不由客户端提供。不要把密钥放入 URL、起始消息、日志或错误上报。

### 2.2 查询语音目录

```http
GET /api/v1/models?kind=asr&page=1&page_size=20 HTTP/1.1
Authorization: Bearer <access_token>
```

以下仅展示接入需要的响应字段。域名占位符和示例 ID 不可直接用于请求。

```json
{
  "models": [
    {
      "id": "10111111-1111-4111-8111-111111111111",
      "model": "paraformer-realtime-v2@10111111-1111-4111-8111-111111111111",
      "display_name": "实时语音输入",
      "kind": "asr",
      "protocol": "asr_realtime_ws",
      "provider": "aliyun_dashscope",
      "asr_config": {
        "language": "auto",
        "speaker_diarization": false,
        "max_duration_seconds": 60,
        "supports_stream": true
      },
      "default": true
    },
    {
      "id": "20222222-2222-4222-8222-222222222222",
      "model": "deepseek-asr@20222222-2222-4222-8222-222222222222",
      "display_name": "录完识别",
      "kind": "asr",
      "protocol": "asr_batch_http",
      "provider": "deepseek",
      "asr_config": {
        "language": "auto",
        "speaker_diarization": false,
        "max_duration_seconds": 60,
        "supports_stream": false
      },
      "default": false
    }
  ],
  "total_count": 2,
  "page": 1,
  "page_size": 20,
  "model_gateway": {"base_url": "https://<网关域名>/v1", "authentication": "api_key"},
  "default_asr_model": "paraformer-realtime-v2@10111111-1111-4111-8111-111111111111",
  "default_asr_model_id": "10111111-1111-4111-8111-111111111111"
}
```

- 每页默认 20 条，最多 100 条，从第 1 页起。按 `total_count` 判断是否继续。缓存按账号、实例和完整查询条件隔离；携带 `If-None-Match` 命中 304 时复用对应页，不把空响应当成没有可用模型。
- 目录仅含当前用户可用的系统语音模型。默认引用按全部可用项计算，可能在其他分页；无默认或默认不可见时两个顶层默认字段均为 `null`。建议优先保留仍可用的用户选择，其次预选默认项，否则提示选模。无可用项时禁用录音并提示联系管理员。
- **显式回传 `models[].model`**。网关也接受 UUID 或唯一匹配的裸模型名，但不接受前缀与 UUID 不符的组合标识。同名配置可能价格、地域不同，不能自行拼接或选择第一个。省略模型不会自动使用默认项。目录只供选择，调用时仍校验权限。
- `protocol` 指供应商一侧的接入方式。即使为 `asr_batch_http`，客户端也只能连接同一个 WS 接口。用 `asr_config.supports_stream` 决定是否提示“录完后识别”，不要按供应商名称分支。该字段为真也不保证每帧或每句话有增量。

### 2.3 WebSocket 握手

以目录的 `model_gateway.base_url` 为准，保留网关主机、端口和路径前缀，去掉末尾斜线后追加 `/audio/realtime`，把 `https` 换成 `wss`。例如 `https://<网关域名>/v1` 对应 `wss://<网关域名>/v1/audio/realtime`。不要重复追加 `/v1`，也不要把目录的 `/api` 前缀带到 WS 地址。生产环境使用 TLS 和支持自定义握手头的原生 WS 客户端。

可选的 `X-MAI-Session-ID` 和 `X-MAI-Parent-Session-ID` 用来关联已有聊天。没有聊天 ID 时省略；不要填随机录音号。现有客户端可保留 `X-MAI-Machine-ID`，本接口不要求它。事件中的 `session_id` 是服务端给这一条录音连接分配的标识，不能代替聊天 ID，也不能用来续传。

| 升级前状态 | 含义与处理 |
| --- | --- |
| 401 | 调用密钥缺失、失效或没有调用权限。检查是否误用了 OAuth 访问令牌 |
| 403 | 关联聊天校验未通过。检查当前账号、聊天及父会话归属 |
| 429 | 网关连接名额已满。停止新增连接，稍后由用户重试 |
| 503 | 网关或会话依赖未就绪。检查代理角色与反向代理配置 |

模型在升级后的首条消息才出现，停用或未授权模型返回 **WS 错误事件**，而不是握手 HTTP 403。HTTP 升级失败时不要再等待 WS 事件。

## 3. 上行消息

### 3.1 开始会话

控制消息是 UTF-8 JSON 文本，每条不超过 8,192 字节。第一条只能是 `session.start`，一次连接不能重复开始。最简请求只需两个字段：

```json
{"type":"session.start","model":"paraformer-realtime-v2@10111111-1111-4111-8111-111111111111"}
```

原协议带语言参数的写法仍可使用，以下与最简请求**二选一**：

```json
{"type":"session.start","model":"paraformer-realtime-v2@10111111-1111-4111-8111-111111111111","parameters":{"language":"zh-CN","speaker_diarization":false}}
```

| `parameters` 中的字段 | 约定 |
| --- | --- |
| `language` | 省略表示使用管理员设置的语言；显式 `auto` 表示自动识别。两者并不总是相同 |
| `speaker_diarization` | 省略或 `false`。本期不支持 `true` |
| `prompt`、`hotwords` | 建议省略。仅兼容空字符串和空数组 `[]`，非空不支持 |

建议默认省略整个 `parameters`。不要传 `null`、空语言或未声明的选项。下表中的模型名称是示例，管理员可以修改。客户端应回传目录中的完整标识，不要按示例名称推断协议。以下是网关的语言校验范围，不代表各地域的实际识别质量。

| 模型 | 语言 | 录音中是否预期有文字 |
| --- | --- | --- |
| 百智云 `speech-to-text` | 自动、中、英 | 是 |
| 百炼 `paraformer-realtime-v2` | 自动、中、英及 `ja / ko / yue / de / fr / ru` | 是 |
| 百炼 `fun-asr-realtime-2026-02-28` | 自动、中、英、日（`ja`） | 是 |
| 火山 `bigmodel` | 双向端点仅自动；`bigmodel_nostream` 端点另支持中、英 | 双向端点可有；非实时输出端点不保证 |
| `deepseek-asr` | 仅自动 | 否 |

中文值为 `zh` 或 `zh-CN`，英文值为 `en` 或 `en-US`。遇到 `unsupported_option` 时建议让用户去掉不支持的选项重新开始，不要自动换模型。

### 3.2 发送音频

收到 `session.created` 之前不得发音频。每条 WS **二进制消息**直接承载 PCM S16LE：16,000 Hz、单声道、有符号 16 位小端。无 WAV 文件头，无 Base64，无 JSON 包装。采集设备若输出 48 kHz、浮点或多声道，需要先转换；网关不能可靠地从裸字节判断真实采样率。

| 音频长度 | 样本数 | PCM 字节数 |
| --- | ---: | ---: |
| 100 ms | 1,600 | 3,200 |
| 200 ms | 3,200 | 6,400 |
| 1 秒 | 16,000 | 32,000 |

- 推荐每 100–200 ms 发送一次。末条可短于 100 ms，必须为偶数字节。单条消息上限 32,000 字节；超过 WS 读取上限可能直接断开，不保证收到业务错误。
- 按真实时间发送，不能把事先录好的整段音频快速灌入。网关允许约 1 秒的累计抖动余量。真实静音样本照发；空消息、Ping/Pong 既不计时也不能代替音频续期。
- 就绪后 5 秒内须收到第一条有效音频，录音中连续 5 秒无有效音频会失败。另有“本次上限 + 15 秒”的录音总耗时保护，不能靠零散短帧无限延长连接。
- 目录给出配置上限，默认 60 秒，最长 120 秒。**本次实际可录时长以 `session.created.max_duration_seconds` 为准**，余额不足以覆盖配置时长时可能缩短。录满根据接纳字节数判断，不以界面计时器判断。

### 3.3 停止、录满与取消

用户主动停止时，发送完已采集的最后一个有效样本，再发送一条文本消息：

```json
{"type":"input.commit"}
```

| 情况 | 应做的事 | 不应做的事 |
| --- | --- | --- |
| 未发出任何有效音频 | 关闭连接，保留草稿 | 发送空提交 |
| 手动停止 | 只提交一次，停发音频，继续读结果 | 立即关闭连接，或再次提交 |
| 录满上限 | 停止采集，等待 `duration_limit` 终态。跨界尾帧只计剩余的样本 | 把到限当失败、重发尾帧或开启第二条录音 |
| 本地倒计时结束但实际帧数不足 | 发完已采样的尾帧后按手动停止提交一次 | 只等服务端自动提交，直至触发断流 |
| 用户取消，含提交后等待期间 | 主动关闭 WS 并释放麦克风，丢弃本次预览 | 发自定义 `input.cancel` 或期待取消确认事件 |

服务端先达到上限时，会忽略已在途的音频和迟到的提交；若手动提交先被接受，再发音频或重复提交属于 `client_error`。提交后不再适用 5 秒断流规则。等待结果预算默认实时 15 秒、批量 60 秒，管理员最多可设 120 秒。目录不下发该预算，客户端不要按 5 秒无文字自行断开。没有额外的提交确认消息。

## 4. 下行事件与完整示例

服务端只发 JSON 文本消息。下列 `jsonl` 示例每行代表**一条独立 WS 消息**，不是一个数组，也不是需要客户端发送的换行文本流。

| 事件 | 客户端处理 |
| --- | --- |
| `session.created` | 保存 `session_id` 和有效上限；此时才进入录音态 |
| `transcript.delta` | 以 `segment_id` 为键替换本段预览。`text` 是完整快照，不是新增字符 |
| `transcript.final` | 固定该段，按从 1 开始的 `segment_index` 排序。可能没有先前的 delta。时间戳可缺失，0 是有效起点；不依赖 `speaker_id` |
| `session.completed` | 整次成功，以 `text` 作为唯一完整结果，另有 `duration_ms` 和 `reason`。收到后结束本次处理 |
| `error` | 整次失败，读取 `code` 和 `message` 后结束。可能在 `session.created` 前到达 |

### 4.1 实时：同一分句被修订，第二句直接确认

使用 §3.1 的 Paraformer 请求。前四条事件可在录音过程中收到。共发送 16 条、每条 6,400 字节的音频后，用户停止并发出 `input.commit`，随后收到最后一条分句和完成事件。

```jsonl
{"type":"session.created","session_id":"s1","task":"speech-to-text","max_duration_seconds":60}
{"type":"transcript.delta","session_id":"s1","segment_id":"segment-1","segment_index":1,"text":"会议改到上午"}
{"type":"transcript.delta","session_id":"s1","segment_id":"segment-1","segment_index":1,"text":"会议改到下午"}
{"type":"transcript.final","session_id":"s1","segment_id":"segment-1","segment_index":1,"text":"会议改到下午。","start_time_ms":0,"end_time_ms":2100,"final":true}
{"type":"transcript.final","session_id":"s1","segment_id":"segment-2","segment_index":2,"text":"谢谢。","final":true}
{"type":"session.completed","session_id":"s1","reason":"user_commit","text":"会议改到下午。谢谢。","duration_ms":3200}
```

预览应从“会议改到上午”变成“会议改到下午”，不是把两句话拼在一起。若草稿是“通知：▏”，完成后只插入一次，得到“通知：会议改到下午。谢谢。”。不要把完成文本再追加到已展示的分句后。

### 4.2 非流式：余额缩短本次时长，到限自动提交

新连接选择目录中的 DeepSeek ASR：

```json
{"type":"session.start","model":"deepseek-asr@20222222-2222-4222-8222-222222222222"}
```

示例中配置上限 60 秒，本次只允许 30 秒。收到第一条事件后实时发送 150 条、每条 6,400 字节的 PCM。录音中不返回文字，收满 960,000 字节后由服务端提交，成功时只有一条完整分句和一条完成事件。

```jsonl
{"type":"session.created","session_id":"s2","task":"speech-to-text","max_duration_seconds":30}
{"type":"transcript.final","session_id":"s2","segment_id":"segment-1","segment_index":1,"text":"请把今天讨论的方案整理成一页。","final":true}
{"type":"session.completed","session_id":"s2","reason":"duration_limit","text":"请把今天讨论的方案整理成一页。","duration_ms":30000}
```

### 4.3 空结果与失败

以下是两个不同连接的终态示例。空结果表示识别完成但无可用文字，提示“未识别到语音”，原草稿不变。错误则按错误码处理，不再等待完成事件。

```json
{"type":"session.completed","session_id":"s3","reason":"user_commit","text":"","duration_ms":1800}
```

```json
{"type":"error","session_id":"s4","code":"model_unavailable","message":"模型不可用，请刷新目录"}
```

连接关闭、收到最后一条分句或长时间无新文字都不能替代完成事件。未收到终态就断开时，显示“识别未完成”，允许用户自行保留可见片段或重新录音，不自动重连、补发、切换模型或再次发起计费请求。

## 5. 异常提示与重试

按 `code` 判断行为，不匹配 `message` 的具体文案。识别错误都是终止性的，后续重新录音需建立新连接。

| WS 错误码 | 排查与用户操作 |
| --- | --- |
| `invalid_start` | 首消息超时、格式错误、缺少模型或裸名重名。检查首消息，原样使用目录的 `model` |
| `model_unavailable` | 模型停用、授权变化或标识不匹配。刷新目录，请用户重新选择 |
| `unsupported_option` | 去掉增强参数或选择自动识别 |
| `unsupported_audio` | 检查 PCM 格式、偶数字节长度和是否误传了文件头 |
| `client_error` | 检查是否提前发音频、发送过快、空提交、重复提交或手动提交后继续发送 |
| `audio_idle_timeout` | 检查麦克风权限、设备切换、音频回调及网络延迟 |
| `insufficient_balance` | 可用积分不足，提示查看余额；不要循环发起预留 |
| `wallet_unavailable` | 当前无法完成预留，稍后再试；不能据此断定已扣款 |
| `service_busy` | 检查同账号是否已有录音，或稍后重试 |
| `provider_auth_error` | 管理员检查供应商凭据，不要求用户更换登录令牌 |
| `provider_connection_error`、`provider_timeout` | 检查上游地址、网络或等待预算 |
| `provider_error`、`realtime_interrupted` | 供应商未给出可信的完整结果，不自动回填中间文字 |
| `internal_error` 或未知码 | 保留草稿，记录时间、模型 ID、会话号和错误码供排查 |

## 6. 计费和草稿边界

- 计费依据是**服务端成功写出非空的完成消息**，不是 `transcript.final`、用户按停止、客户端收到文本或聊天消息发送成功。无收件 ACK。取消在完成写出前生效则不扣费；完成写出后断线、删掉文字或关闭聊天不会撤销费用。若网络中断导致客户端未收到终态，不能仅凭断线承诺免费，应查交易记录。
- 实际输入时长为 `floor(服务端接纳的 PCM 总字节数 / 32)` 毫秒，含真实静音，不含被截掉的超限音频。成功且有有效文字时，原始积分为 `每分钟单价 × duration_ms ÷ 60000 × 模型倍率`，按通道精度结算。识别失败、空白结果、完成帧写失败不计用户费用。目录不是价格凭证，完成事件也不是钱包实扣回执。
- 例如单价 6 积分/分钟、倍率 1、余额 3 积分，配置 60 秒时本次最多录 30 秒。§4.1 中 102,400 字节对应 3,200 ms，非空完成扣 0.32 积分，释放其余 2.68 积分。相同音频若为空结果，仍返回实际时长，实扣为 0。
- 建议把预览与真实草稿分开。开始时记录原聊天及插入位置；完成后只在原草稿插入一次，不覆盖已有文字和附件，不自动发送。若用户已切换聊天或原位置失效，提供复制或手动插入，不写入新聊天。用连接和 `session_id` 隔离迟到事件。
- 同一用户一次只开一条活动识别会话。停止或取消及时释放麦克风；不要记录音频、完整识别文本或认证头。向用户说明音频会送往所选服务。批量识别由网关把整段音频直接发送给上游，不经对象存储。

## 7. 联调验收清单

| 场景 | 通过条件 |
| --- | --- |
| 默认项不在第一页、被撤权、列表为空 | 正确处理分页与空默认；不静默选用另一收费模型 |
| 握手密钥错误、已停用模型、首条消息不带模型 | 分别得到 HTTP 401、WS `model_unavailable`、WS `invalid_start` |
| 增量修订、相邻两句内容相同、只有 final 无 delta | 同一段替换，不同段都保留，最终文本只插入一次 |
| DeepSeek ASR | 录音中无文字仍可正常停止；提交后只收到一条 final 和完成事件；客户端无文件上传与轮询请求 |
| 录满前仅剩 50 ms，发送 200 ms 帧，同时点击停止 | 只接纳剩余 1,600 字节，单一完成终态，不重复回填或结算 |
| 仅发心跳、连续发送有效静音、提交后等待超过 5 秒 | 心跳不能续期；静音是有效样本；提交后不因音频断流而超时 |
| 录音中取消、提交后取消、完成后删除文字 | 前两种关闭连接并保留草稿；按服务端完成写出边界核账，第三种不退费 |
| 断网、切换聊天或换号 | 不自动重放，不将旧结果插入新会话，麦克风和连接资源释放 |

联调前请管理员核对模型已启用并授权、网关支持 WS 升级。上述示例是协议样本，不是生产供应商或真实钱包联调记录。

**核对入口**：[目录 OpenAPI](../backend/api/agent.yaml) · [服务端部署说明](../backend/README.md) · [消息定义](../backend/internal/asrproxy/protocol.go) · [录音状态机](../backend/internal/asrproxy/session.go) · [音频边界](../backend/internal/asrproxy/audio.go) · [网关测试](../backend/internal/asrproxy/proxy_test.go) · [计费测试](../backend/internal/billing/asr_test.go)

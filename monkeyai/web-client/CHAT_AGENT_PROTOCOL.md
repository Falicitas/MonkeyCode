# Chat Agent Protocol v1

2026-12-15 · Web Client 与 Server Agent Runtime 的第一期协作契约

**范围：Agent with Session。** 用户完成 OAuth 后默认进入 Chat，无需选择或拥有设备。已有设备入口保留，但不参与 Chat 会话的创建、执行和恢复。CLI 与 Workspace 是以后可以独立增加的能力；v1 不要求设备、沙箱、工作目录或特定存储服务。

**如何使用本文：** 业务行为、职责边界和验收场景是各模块的共同基线。下文给出一套配套的 HTTP 路径、字段、事件和错误码，供前后端对齐；这些是拟议的线上格式，不表示 Server 已实现或 maintainer 已确认。变更格式先更新本文和 Core，不让业务组件各自适配。

## 1. 从一次提问看职责

用户新建对话，选择知识库，发送「年假如何计算？」。Web 在发送前只有草稿。Server 接受首问时一并建立会话、用户消息和本轮工作。Agent 可以检索、询问适用地区、等待用户回答，再给出有出处的回复。用户回答地区仍属原轮；回复完成后追问「入职未满一年呢？」才是下一轮。

| 负责人 | 负责的状态与操作 | 不负责 |
| --- | --- | --- |
| Server Runtime | 持久化用户可见状态，校验身份和能力，执行、停止、续办，提供快照和事件 | 不指定弹窗、卡片、路由或组件 |
| WT-A · Chat Agent Core | 公共类型、请求与重试、唯一的会话订阅、事件归并、恢复、按会话隔离状态 | 不拼装最终模型提示词，不替 Server 授权 |
| WT-B · 工作台 | OAuth 后入口、会话导航与草稿、输入框、时间线、工作过程及各业务组件的公共入口 | 不维护第二份运行状态，不解析原始工具参数 |
| WT-C · 知识库 | 知识库管理、多库选择、检索状态和引用定位组件 | 不自行订阅事件，不让模型决定权限边界 |
| WT-D · 连接器 | 目录、账号、接入、修复、授权及服务交互组件 | 不把授权页返回当成工具已可用，不自行重发原任务 |

**Web 消费边界。** B 从 Core 读取会话摘要、当前快照、有序时间线、待处理交互和独立的连接状态；通过 Core 打开会话、加载历史、发送、停止、响应交互及管理会话。C、D 读取同一份选中范围、生效能力和调用记录，通过 Core 提交对应配置或交互响应。创建前的选择归草稿，创建后以服务端版本为准。规则、专家同样接入配置；各模块自己的资源管理仍走各自业务 API。页面只传业务意图，不传 SSE 游标。这里约定职责，不假定已有可导入的函数。

## 2. 会话、轮次与时间线

- **Session 是协作单位。** 保存当前配置和历史，不等于常驻进程。离开页面、断网、切换会话均不停止执行。不同会话可并行；同一会话最多一个非终态 Turn，Server 原子检查。
- **Turn 是工作单位。** 从一次受理开始，包含用户输入、当轮配置、可见工作过程、消息、交互、证据与终态。同轮可有多条 Agent 消息。第一期不支持排队、Steer、分叉或并行前台轮次。
- **Message 是交流单位。** 文本按有序 Part 增量更新。工具、交互及来源有独立身份，不嵌入 Markdown。记录可见动作和结果，不返回内部推理、原始凭证或未经筛选的工具输入输出。

| 当前状态 | 允许的下一状态 | 语义 |
| --- | --- | --- |
| `accepted` | `running`、`stopping`、`failed` | 已受理，未必开始生成 |
| `running` | `waiting`、`stopping`、`completed`、`failed` | 模型或工具执行中 |
| `waiting` | `running`、`stopping`、`failed` | 持有待处理交互，刷新后仍可处理 |
| `stopping` | `stopped`、`completed`、`failed` | 请求停止，可能与完成或失败竞争 |
| `completed`、`stopped`、`failed` | 无 | 终态不可逆；继续工作必须新建 Turn |

停止必须针对具体 Turn，不能误停下一轮。Server 确认终态时保留已产生的有效内容，结束未完成的消息和交互；停止不是撤销已完成的外部操作。待停止或等待中也占用本轮名额。连接状态（连接中、在线、重连中、需登录）独立于执行状态。

## 3. 配置、权限和引用

会话保存用户意图。建议的 `Configuration` 全量值如下，空值表示通用 Agent、无额外选择：

~~~json
{
  "expertId": null,
  "ruleIds": [],
  "knowledgeBaseIds": [],
  "connectors": [],
  "webSearch": false
}
~~~

| 层次 | 由谁决定 | 何时变化 |
| --- | --- | --- |
| 可用 Available | 账号资源目录、绑定账号及当前权限 | 授权、撤权、过期、服务异常时 |
| 选中 Selected | 会话配置，连接器项为 `{connectorId,accountId}`，未绑定时账号可为空 | 用户修改并保存，默认影响下一轮 |
| 生效 Effective | Runtime 解析专家、规则和授权后确定的当轮范围 | 受理时固定初值；受控接入或撤权另记变化 |
| 使用 Used | 真实 Tool Call 和证据记录 | 实际调用时；选中不等于使用，失败不等于成功读取 |

- **专家与规则。** 专家组合身份、指令和关联资源，不切换 Session。切换不清除独立规则。专家关联的资源可以建议选择，不能绕过用户限定的范围。保存当轮解析出的专家、规则版本或等价的可追溯记录，不用今天的配置重建历史。行为规则不能替代权限校验。
- **知识库。** 会话级多选，Agent 在选定范围内自动检索。未选或有效集合为空时禁用知识工具，绝不把空列表传成全库检索。检索、读取片段和查看原件均在 Server 校验范围与当下权限。部分失权只可缩小范围并明确提示；无结果、权限不足、服务失败和降级分别呈现。移除知识库不改写历史回答，也不保证抹去先前对话中的信息。
- **连接器与搜索。** 只开放可信查询，联网搜索可作为内置 MCP 能力，不要求设备。接入时用户可选择服务和账号、启用、授权、修复或跳过。Runtime 验证实际账号与工具清单后才能续办；本轮授权不自动写入会话配置。未来写操作须先确认具体对象和变更，结果未知不得自动重放。
- **来源与引用。** Source 记录可核验的检索证据；Citation 仅表示回答实际使用了某条证据。先支持回复级关联，有可靠位置才增加正文定位。保留当轮文档版本、片段和原件定位（若可得），重新打开需重新鉴权。权限丧失时返回不可用标记，不下发受限摘录或可绕开鉴权的地址。没有证据时不生成虚假引用。

## 4. HTTP 接口

建议前缀 `/api/agent/v1`。不要复用 [设备会话上报 API](../backend/api/agent.yaml) 的 `/api/v1/sessions`：它查询跨设备摘要，下面的 `/turns` 接收已完成轮次的报告，不是 Chat 执行入口。

HTTP 和 SSE 均用同源登录 Cookie，**不附加 OAuth Token**，不在 URL 放凭证。保留登录 OAuth；第三方服务授权由连接器流程处理。所有资源按当前身份隔离，包括订阅、历史和交互。写请求遵守站点 CSRF 防护。私有响应不进入共享缓存。JSON 使用 UTF-8，带正文请求使用 `application/json`；以下路径参数均为必填的不透明字符串 ID。`?` 后缀表示字段可省略，不是键名的一部分。

| 方法与相对路径 | 输入 | 成功结果 |
| --- | --- | --- |
| `GET /sessions` | 查询 `q?`（标题）、`cursor?`、`limit?` | 200，`Page<SessionSummary>`，最近更新优先 |
| `GET /sessions/{id}` | 会话 ID | 200，`Snapshot`，支持深链进入 |
| `PATCH /sessions/{id}` | `{requestId,expectedVersion,title?,configuration?}`，至少改一项 | 200，更新后的 `Session`；省略项不变，配置传完整值 |
| `DELETE /sessions/{id}` | 会话 ID | 204，无正文；有活动轮次先停止，冲突返回 409 |
| `GET /sessions/{id}/history` | `cursor` 取上页的 `nextCursor`，`limit?` | 200，`Page<Turn>`，更早的已结束轮次 |
| `GET /sessions/{id}/events` | `after` 为已应用序号，不含该序号 | 200，`text/event-stream`，见第 6 节 |
| `POST /turns` | 首问或追问，见下例 | 202，受理回执，不是模型回复 |
| `GET /turns/{id}` | 轮次 ID | 200，`Turn`，含完整当轮记录 |
| `POST /turns/{id}/stop` | `{requestId}` | 202，`{turnId,status}`；已终结返回 200 和真实终态 |
| `POST /interactions/{id}/respond` | `{requestId,action,value?}` | 202，`{turnId,interactionId}`；续办以事件或快照为准 |
| `GET /capabilities` | 无 | 200，`{items:Capability[]}`，账号能力概览，不替代业务目录 |

`Page<T>` 为 `{items:T[],nextCursor:string|null}`；空页用空数组，末页游标为 null。`limit` 为正整数，建议默认 20、最大 100。列表游标绑定搜索条件，历史游标绑定会话和最早轮次边界，均不得用作 SSE 序号。历史按 Turn 整轮分页，页内正序，向前加载时按 ID 去重并前插。首问后异步生成标题，自动标题不能覆盖手动重命名。会话标题和配置共用递增 `version`，普通流式输出不修改该版本。

### 4.1 首次发送与追问

`POST /api/agent/v1/turns` 首问：`sessionId:null`，提供完整草稿配置；输入为至少一个非空文本 Part。由 Server 分配正式对象 ID。

~~~json
{
  "requestId": "r1",
  "sessionId": null,
  "configuration": {
    "expertId": null, "ruleIds": [], "knowledgeBaseIds": ["kb1"],
    "connectors": [], "webSearch": false
  },
  "input": {"parts": [{"type": "text", "text": "年假如何计算？"}]}
}
~~~

~~~json
{"requestId":"r1","sessionId":"s1","turnId":"t1","messageId":"m1","status":"accepted"}
~~~

受理原子创建 Session、Turn 和输入 Message；受理前明确拒绝不留下空会话，受理后执行失败保留本轮。Core 用回执关联本地待发送项，随后取快照再订阅，不能假设第一个事件尚未发生。回执即使晚于事件到达，也不能把运行状态改回 accepted。

上一轮终结后追问：指定 `sessionId` 和用户看到的 `expectedVersion`，不再上传配置。已保存的版本与预期不符时先刷新、确认差异，不能用旧页面静默覆盖新配置。

~~~json
{"requestId":"r2","sessionId":"s1","expectedVersion":1,"input":{"parts":[{"type":"text","text":"入职未满一年呢？"}]}}
~~~

### 4.2 幂等、冲突和错误

所有 POST、PATCH 为每个新意图生成唯一 `requestId`，在结果未知时保留原键和原负载。Server 按认证主体与请求键判重，绑定方法、目标和负载；重试先查原受理结果，再做版本和忙碌检查，不得再创建或再次执行。相同键换内容返回冲突。检查当前访问权限后才能返回原回执。DELETE 重试不重复产生副作用。超过服务端承诺的去重窗口或丢失原键时先核对状态，不自动以新键重发。

~~~json
{"error":{"code":"TURN_IN_PROGRESS","message":"当前会话还有一轮工作未结束","retryable":false,"turnId":"t1"}}
~~~

| HTTP | 建议错误码 | Core 行为 |
| --- | --- | --- |
| 400 | `INVALID_ARGUMENT` | 修正输入，不自动重试 |
| 401 / 403 / 404 | `LOGIN_REQUIRED` / `FORBIDDEN` / `NOT_FOUND` | 重新登录、提示受限或移除不可见项；不泄露他人资源是否存在 |
| 409 | `TURN_IN_PROGRESS` / `CONFIG_VERSION_CONFLICT` | 恢复活动轮次或重新读取配置，不覆盖 |
| 409 | `REQUEST_ID_CONFLICT` / `INTERACTION_RESOLVED` | 检查请求或刷新已有处理结果 |
| 410 | `INTERACTION_EXPIRED` / `CURSOR_EXPIRED` | 过期交互不再提交；游标过期重新取快照 |
| 429 / 503 | `RATE_LIMITED` / `UNAVAILABLE` | 遵守退避提示；结果未知时只按原键核对 |

`error` 必含 `code:string,message:string,retryable:boolean`，可附 `turnId`。受理后的执行错误写入当轮或工具状态，不改写原 HTTP 受理结果。`KNOWLEDGE_ACCESS_CHANGED`、`CONNECTOR_AUTH_REQUIRED` 等可恢复问题可以先缩小能力或发起交互，不一律判定 Turn 失败。`retryable` 不代表可以重复外部副作用。

## 5. 快照和记录格式

以下结构定义 Web 可见状态，**不是引擎执行快照或数据库表**。时间为 RFC 3339 字符串，顺序和版本为非负安全整数；集合无项返回 `[]`。同一对象在历史、详情、快照和事件中使用同一 ID。

| 类型 | 字段与约定 |
| --- | --- |
| SessionSummary | `id,title,updatedAt,activeTurnId,activeStatus`；无活动轮次时最后两项为 null |
| Session | 摘要加 `version,configuration` |
| Snapshot | `session,recentHistory:Page<Turn>,activeTurn:Turn|null,eventSeq`；历史不重复活动轮次 |
| Turn | `id,sessionId,number,status,startedAt,endedAt,context,timeline,sources,citations,error`；轮号递增，尚未开始、结束或无错误时对应值为 null |
| Context | `version,selected,initialEffective,effective,changes`；受理时的配置版本、配置值、初始与当前 Capability 数组、变更记录数组 |
| Capability | `kind,id,name,state,accountId?,revision?,reason?`；种类为 `expert / rule / knowledge / connector / web_search`，状态为 `ready / needs_auth / unavailable / revoked`。仅 ready 可用 |
| Change | `{at,reason,interactionId?,effective}`，记录变更后的完整范围，原因包括授权、撤权、降级 |
| TimelineItem | 公共字段 `kind,id,order`；按轮内首次出现的 order 排序，更新原位替换，不按网络到达时间重排 |
| Message | `kind:message,role:user或assistant,parts,status`；Part 为 `{id,type:text,text}`，状态 `streaming / completed / interrupted` |
| ToolCall | `kind:tool,service,action,status,summary,capabilityIds,knowledgeBaseIds?,accountId?,outcome?,error?`；服务与动作是展示文案，能力 ID 在对应种类内解析。实际检索范围单列。状态 `running / completed / failed / stopped`，结果可标记 `ok / empty / degraded / denied` |
| Interaction | `kind:interaction,type,status,prompt,actions,payload,expiresAt?,response?`；见第 7 节 |
| Source | `id,toolCallId,type,title,available`；`knowledge` 附 `knowledgeBaseId,documentId`，可附 `revision,fragmentId,locator,originalId`；`web` 附可核验的 `url`。受限来源只保留安全占位信息 |
| Citation | `id,messageId,sourceId`；可选 `range:{partId,start,end}`，按原始 Part 文本的 UTF-16 码元计数，左闭右开。无可靠位置则省略 range |

例如刷新时，用户问题已提交，Agent 正在输出「按」。`GET /api/agent/v1/sessions/s1` 的响应可以是：

~~~json
{
  "session": {
    "id":"s1", "title":"年假计算", "updatedAt":"2026-12-15T02:00:01Z",
    "activeTurnId":"t1", "activeStatus":"running", "version":1,
    "configuration":{"expertId":null,"ruleIds":[],"knowledgeBaseIds":["kb1"],"connectors":[],"webSearch":false}
  },
  "recentHistory":{"items":[],"nextCursor":null},
  "activeTurn": {
    "id":"t1", "sessionId":"s1", "number":1, "status":"running",
    "startedAt":"2026-12-15T02:00:00Z", "endedAt":null, "error":null,
    "context":{
      "version":1,
      "selected":{"expertId":null,"ruleIds":[],"knowledgeBaseIds":["kb1"],"connectors":[],"webSearch":false},
      "initialEffective":[{"kind":"knowledge","id":"kb1","name":"员工制度","state":"ready"}],
      "effective":[{"kind":"knowledge","id":"kb1","name":"员工制度","state":"ready"}],
      "changes":[]
    },
    "timeline":[
      {"kind":"message","id":"m1","order":1,"role":"user","parts":[{"id":"p1","type":"text","text":"年假如何计算？"}],"status":"completed"},
      {"kind":"tool","id":"k1","order":2,"service":"知识库","action":"检索年假制度","status":"completed","summary":"找到一份制度","capabilityIds":["kb1"],"knowledgeBaseIds":["kb1"],"outcome":"ok"},
      {"kind":"message","id":"m2","order":3,"role":"assistant","parts":[{"id":"p2","type":"text","text":"按"}],"status":"streaming"}
    ],
    "sources":[{"id":"src1","toolCallId":"k1","type":"knowledge","title":"休假制度","available":true,"knowledgeBaseId":"kb1","documentId":"d1","fragmentId":"f1"}],
    "citations":[]
  },
  "eventSeq":128
}
~~~

## 6. SSE 同步和断线恢复

**不变量：快照覆盖至 N（含），下一条业务事件是 N+1。** 同一 Session 内序号连续，跨 Session 不可比较。Server 必须衔接补发与实时推送；即使在取快照和订阅之间完成整轮，也不能漏掉终态。不要求永久保存每个增量。

1. 进入会话先取同一一致性位置的快照，包括已输出文本、活动工具和未决交互。用快照替换对应会话的实时视图。只订阅当前会话，其他会话通过列表刷新更新摘要。
2. `GET /api/agent/v1/sessions/s1/events?after=128`。`id` 为事件序号，`event` 为下表名称，`data` 为 JSON，必含 `sessionId`；涉及 Turn 时还含 `turnId`。空行结束一帧，注释心跳不消耗序号。
3. Core 校验会话与订阅代次，忽略旧连接回调。`seq <= applied` 丢弃，`seq == applied+1` 成功归并后才推进游标。缺号、未知必需事件或引用不存在的对象时停止应用，补发或重取快照；不能跳过缺口。重复无法解析时提示版本不兼容，避免无限刷新。
4. 网络断开后退避重连，从最后**已应用**序号继续。建议 Core 用同源 fetch 读取 SSE，显式控制 after 和 HTTP 错误，不依赖浏览器记住的最后接收位置。游标过期在开流前返回 410；开流后无法继续时发无 id 的 `stream.reset` 并关闭，均重取快照。登录失效停止重连并重新认证，换账号清除旧视图。
5. 切换会话只取消订阅，不能发送 stop。回到旧会话重新取快照。分页只补更早的轮次，不能覆盖更新的活动状态；迟到的 HTTP 回执不得回退事件游标。服务端删除会话后终止该订阅，客户端清除该会话视图。

| 事件 | data 除公共字段外的载荷与归并规则 |
| --- | --- |
| `session.updated` / `session.deleted` | 前者含完整 `session`，更新标题、配置等；后者移除会话 |
| `turn.accepted` | `turn` 含首条用户消息和当轮配置，建立活动轮次 |
| `turn.started` / `turn.resumed` / `turn.stopping` | `status,startedAt`，同步活动轮次及摘要 |
| `turn.waiting` | `status:waiting`，此前已发 `interaction.requested` |
| `turn.completed` / `turn.stopped` / `turn.failed` | `status,endedAt,error`，失败带错误对象，否则 null。所有尾部记录先发完；封存该轮，清空活动指针 |
| `message.created` / `message.completed` / `message.interrupted` | `message` 全量，按 ID 插入或替换；最终文本不能再次追加 |
| `message.part.delta` | `messageId,partId,delta`，只向已声明的文本 Part 追加一次 |
| `tool.started` / `tool.updated` / `tool.completed` / `tool.failed` / `tool.stopped` | `tool` 为完整 ToolCall，更新同一时间线项 |
| `interaction.requested` / `interaction.resolved` / `interaction.expired` / `interaction.cancelled` | `interaction` 全量，更新同一项，不依靠卡片本地状态判断是否处理过 |
| `capability.changed` | `change` 追加到当轮记录，替换 effective，不覆盖 Session 配置 |
| `source.added` / `citation.added` | 分别含 `source` 或 `citation`，按 ID 归并；来源和目标消息必须先存在 |

接上面的快照。下面四帧归并后只有一条回复「按累计工龄计算。」，引用 `src1`，本轮进入历史。即使重收 129，也不能再追加一次。

~~~text
id: 129
event: message.part.delta
data: {"sessionId":"s1","turnId":"t1","messageId":"m2","partId":"p2","delta":"累计工龄计算。"}

id: 130
event: message.completed
data: {"sessionId":"s1","turnId":"t1","message":{"kind":"message","id":"m2","order":3,"role":"assistant","parts":[{"id":"p2","type":"text","text":"按累计工龄计算。"}],"status":"completed"}}

id: 131
event: citation.added
data: {"sessionId":"s1","turnId":"t1","citation":{"id":"c1","messageId":"m2","sourceId":"src1"}}

id: 132
event: turn.completed
data: {"sessionId":"s1","turnId":"t1","status":"completed","endedAt":"2026-12-15T02:00:02Z","error":null}

~~~

## 7. 待处理交互与续办

一期每轮最多一个未决交互。`pending` 只能进入 `resolved / expired / cancelled` 之一。Server 持久化请求、可选动作和安全的响应摘要；刷新后从时间线恢复，不重新请求授权。类型决定业务组件，服务端只接受该交互列出的动作并校验其值。

| type | 载荷 | 典型响应 |
| --- | --- | --- |
| `question` | 问题在 prompt 中 | `answer`，value 为回答文本 |
| `selection` | `options:[{id,label}]` | `select`，value 为候选 ID |
| `connector_access` | 服务、账号候选和所需步骤：启用、授权、选择账号或修复 | `continue`、`skip` 或 `reject` |
| `confirmation`（扩展） | 具体目标、变更摘要、确认绑定的操作版本 | `approve` 或 `reject`；不表示首期开放写工具 |

例如另一轮 t3 的 `interaction.requested` 中的 interaction 对象：

~~~json
{
  "kind":"interaction","id":"i3","order":2,"type":"connector_access","status":"pending",
  "prompt":"查询本季度销售额需要连接 CRM。","actions":["continue","skip","reject"],
  "payload":{"connectorId":"crm","serviceName":"CRM","step":"authorize"}
}
~~~

WT-D 完成连接器自身的接入流程后，经 Core 调用 `POST /api/agent/v1/interactions/i3/respond`：

~~~json
{"requestId":"r4","action":"continue"}
~~~

Server 只接受仍属当前等待轮次的响应。运行时重新解析绑定身份、实时权限和工具目录；确实可用才记录能力变化并恢复 t3，不再发送原问题。尚不可用时保留待处理状态并返回明确错误，或结束旧交互后发出新的修复交互。跳过、拒绝或过期不得视为授权；可降级则明确说明后继续，否则以原因结束本轮。停止使未决交互失效。两个页面同时响应时只有一个结果生效，另一页面恢复权威状态。

## 8. 联调与验收

| 场景 | 判定通过的可观察结果 |
| --- | --- |
| 无设备登录与回归 | OAuth 后直达 Chat；新 API 仅用 Cookie；原设备入口与已有深链仍可使用 |
| 首问回执丢失 | 同键重试拿到同一组 ID，列表中仅一个会话、一次执行；未发送的草稿不入列表 |
| 刷新与分页 | 重放第 5、6 节示例，重复帧不重复输出；缺帧不越过缺口；游标过期恢复到同一终态；前插历史不丢当前回复 |
| 会话切换与并发 | 两会话可并行，迟到事件不串会话；同一会话双页发送只有一轮被接受；手动改名不被自动标题覆盖 |
| 停止与失败 | 请求受理不冒充已停止；停止与完成竞争只出现一个终态；有效内容保留，继续创建新轮 |
| 知识范围 | 空选不检索；切库只影响下一轮；撤权立即限制访问。命中多份只展示真实引用，原件失权不可打开 |
| 工具与交互 | 搜索展示实际服务、动作和网页来源。接入中刷新仍可续办；拒绝、过期、双页响应及授权后仍无工具都不重复执行 |
| 专家与规则 | 切换专家后独立规则仍生效；历史可区分两轮使用的版本与能力；新配置不改写旧轮 |

**联调前由 WT-A 与 maintainer 确认：**

1. 路径、响应封装、字段命名、站点 Cookie 与 CSRF 约定，以及现有资源 API 在无设备场景下如何访问。
2. Runtime 在页面断开后继续执行、保存半条回复和未决交互的方式；快照一致性、SSE 补发窗口、网关流式转发和请求去重期限。
3. 无设备搜索 MCP 的供给、网关使用的用户及账号身份、按库约束与实时撤权、结构化证据和定位粒度。
4. 接入完成后如何重载工具并续办，交互过期策略，专家与独立规则冲突时的优先级，以及配置版本来源。

这些确认不要求公开引擎内部协议。第一期不交付 CLI、Workspace、产物管理、复杂写操作、后台任务编排、置顶、归档或全文搜索。后续扩展不得把设备 ID 或文件路径变成普通首问的必填项。

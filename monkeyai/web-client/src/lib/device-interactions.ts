import { readPermission, type DevicePermission } from "./device-permissions.ts"
import { readConnectorAccess, type ConnectorAccess } from "./device-connectors.ts"

export type DeviceQuestion = {
  header: string
  question: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}
export type QuestionAnswer = Pick<DeviceQuestion, "header" | "question"> & {
  selected: string[]
  custom?: boolean
}
type Response = { answers: QuestionAnswer[] } | { cancelled: true }
type Params = Record<string, unknown>
type RpcId = number | string
const ANSWER = "_monkeyai/session/interaction/answer"
const tooLarge = "interaction_answer_too_large"
const utf8 = new TextEncoder()
// 设备先重新编码 response 再受理操作，HTML 特殊字符和行分隔符各占六字节。
function checkAnswerSize(serialized: string) {
  const limit = 64 * 1024
  if (serialized.length > limit || utf8.encode(serialized.replace(/[<>&\u2028\u2029]/g, "000000")).length > limit)
    throw new Error(tooLarge)
}
const abandoned = { _meta: { abandoned: true } }
const expired = (error: unknown) =>
  error instanceof Error &&
  (error.message === "interaction_not_found" ||
    error.message === "already_resolved")
const release = (kind: PendingInteraction["kind"]) =>
  kind === "permission"
    ? { ...abandoned, outcome: { outcome: "cancelled" } }
    : abandoned
const record = (v: unknown): v is Params =>
  !!v && typeof v === "object" && !Array.isArray(v)
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v)
const questions = (v: unknown): v is DeviceQuestion[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= 64 &&
  v.every(
    (q) =>
      record(q) &&
      typeof q.header === "string" &&
      typeof q.question === "string" &&
      (q.multiSelect == null || typeof q.multiSelect === "boolean") &&
      Array.isArray(q.options) &&
      q.options.every(
        (o) =>
          record(o) &&
          typeof o.label === "string" &&
          (o.description == null || typeof o.description === "string")
      )
  )

interface PendingDelivery {
  key: string
  error?: string
  load?: () => void
}
export interface PendingQuestion extends PendingDelivery {
  kind: "question"
  deliveryKey: string
  connectorAccess?: ConnectorAccess
  questions?: DeviceQuestion[]
  submitting?: boolean
  attemptedAnswer: () => Response | undefined
  answer: (response: Response, resumeAnswerId?: string) => Promise<void>
}
export interface PendingPermission extends PendingDelivery {
  kind: "permission"
  permission?: DevicePermission
  canTrust: () => boolean
  attemptedOption: () => string | undefined
  select: (optionId: string) => Promise<void>
}
export type PendingInteraction = PendingQuestion | PendingPermission
type Kind = PendingInteraction["kind"]
export type InteractionAlert = Readonly<{ session: string; kind: Kind; id: number }>

// 请求属于连接和会话，不属于一次组件挂载；切换会话不能替用户回答。
export function createDeviceInteractions(io: {
  read: (reference: Params, signal: AbortSignal) => Promise<unknown>
  request: (method: string, params: Params) => Promise<unknown>
  reply: (id: RpcId, result: unknown) => void
}) {
  type Entry = {
    session: string
    requestId: string
    version?: string
    view: PendingInteraction
    alert?: InteractionAlert
    abort?: AbortController
  }
  const entries = new Map<RpcId, Entry>()
  const deleted = new Set<string>()
  const reports = new Map<string, { kind?: Kind; revision: number }>()
  let revision = 0
  const withdrawn = new Set<string>()
  const listeners = new Set<() => void>()
  let change = 0
  let nextId = 0
  let alerts = new Map<string, InteractionAlert>()
  function notify() {
    // 摘要没有请求编号。首次投递接替同类摘要；下一张卡片即使种类相同也必须换身份。
    // 提醒按审批优先，实际答题仍按原投递顺序；不向提醒层传递正文、选项或操作凭证。
    const next = new Map<string, InteractionAlert>()
    for (const [session, { kind }] of reports) {
      if (!kind) continue
      const prior = alerts.get(session)
      next.set(session, prior?.kind === kind ? prior : { session, kind, id: ++nextId })
    }
    const delivered = new Set<string>()
    for (const entry of entries.values()) {
      const { session, view: { kind } } = entry
      const prior = next.get(session)
      if (prior?.kind === "permission" && kind === "question") continue
      if (prior?.kind === kind && delivered.has(session)) continue
      entry.alert ??= prior?.kind === kind ? prior : { session, kind, id: ++nextId }
      next.set(session, entry.alert)
      delivered.add(session)
    }
    alerts = next
    change++
    listeners.forEach((fn) => fn())
  }
  const reported = (session: string) => reports.get(session)?.kind
  // 即便种类没有变化，新通知也比之前已发出的快照请求更新。
  function report(session: string, value: unknown, started: number) {
    if (deleted.has(session)) return
    if ((reports.get(session)?.revision ?? 0) > started) return
    if (value !== "permission" && value !== "question" && value !== null && value !== "") return
    const kind = value || undefined
    const changed = reported(session) !== kind
    reports.set(session, { kind, revision: ++revision })
    if (changed) notify()
  }
  function remove(id: RpcId) {
    const entry = entries.get(id)
    if (!entry) return
    entry.abort?.abort()
    entries.delete(id)
    const kind = reported(entry.session)
    reports.set(entry.session, {
      kind: kind === entry.view.kind ? undefined : kind,
      revision: ++revision,
    })
    notify()
  }
  const current = (session: string) =>
    Array.from(entries.values()).find((e) => e.session === session)?.view
  return {
    current,
    reported,
    deleted: (session: string) => deleted.has(session),
    forgetSessions(ids: readonly string[]) {
      const gone = new Set(ids.filter(id => id && !deleted.has(id)))
      if (!gone.size) return
      for (const id of gone) {
        deleted.add(id)
        reports.delete(id)
      }
      // 一次撤下整组再发布，避免队首被撤下时短暂激活下一项。放弃投递不是替用户作答。
      const releases: [RpcId, Kind][] = []
      for (const [id, entry] of entries) {
        if (!gone.has(entry.session)) continue
        entries.delete(id)
        entry.abort?.abort()
        releases.push([id, entry.view.kind])
      }
      revision++
      notify()
      for (const [id, kind] of releases) {
        try { io.reply(id, release(kind)) } catch { /* 断线时释放失败不改变已确认的会话删除。 */ }
      }
    },
    get change() { return change },
    pendingKind: (session: string) => alerts.get(session)?.kind,
    alert: (session: string) => alerts.get(session),
    get revision() { return revision },
    applyList(sessions: { id: string; pendingInteraction?: Kind }[], started: number) {
      let changed = false
      for (const { id, pendingInteraction } of sessions) {
        if (deleted.has(id)) continue
        const prior = reports.get(id)
        if ((prior?.revision ?? 0) > started || prior?.kind === pendingInteraction) continue
        reports.set(id, { kind: pendingInteraction, revision: prior?.revision ?? 0 })
        changed = true
      }
      if (changed) notify()
    },
    async watchSession(session: string, signal: AbortSignal) {
      if (deleted.has(session)) return
      const started = revision
      const ack = await io.request("_monkeyai/session/subscribe", { sessionId: session })
      if (!signal.aborted && record(ack) && ack.sessionId === session)
        report(session, ack.pendingInteraction, started)
    },
    observeState(p: Params) {
      if (typeof p.sessionId !== "string") return
      const state = record(p.state) ? p.state : {}
      report(p.sessionId, Object.hasOwn(p, "pendingInteraction") ? p.pendingInteraction : state.pendingInteraction, revision)
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    clear() {
      for (const entry of entries.values()) entry.abort?.abort()
      entries.clear()
      deleted.clear()
      reports.clear()
      withdrawn.clear()
      notify()
    },
    cancel(p: Params) {
      if (typeof p.sessionId === "string" && uuid(p.interactionVersion)) {
        withdrawn.add(JSON.stringify([p.sessionId, p.interactionVersion]))
        const oldest = withdrawn.values().next().value
        if (withdrawn.size > 1024 && oldest) withdrawn.delete(oldest)
      }
      for (const [id, e] of entries) {
        if (
          e.session !== p.sessionId ||
          e.requestId !==
            (!e.version && e.view.kind === "permission"
              ? (p.toolCallId ?? p.requestId)
              : p.requestId) ||
          (p.interactionVersion && p.interactionVersion !== e.version)
        )
          continue
        remove(id)
        io.reply(id, release(e.view.kind))
      }
    },
    receive(id: RpcId, method: string, p: unknown) {
      const referenced = method === "_monkeyai/session/interaction/request"
      if (!record(p)) return false
      // 仅设备专用请求能打开连接器接入卡，普通提问中的同名元数据不可信。
      const access = method === "_monkeyai/session/connector_access" ? readConnectorAccess(p.connectorAccess) : undefined
      const kind = referenced
        ? p.kind
        : method === "session/request_permission"
          ? "permission"
          : method === "_monkeyai/session/question" || access
            ? "question"
            : undefined
      if (kind !== "permission" && kind !== "question") return false
      const { sessionId } = p
      const meta = record(p._meta) ? p._meta : undefined
      const permission =
        !referenced && kind === "permission" ? readPermission(p) : undefined
      const requestId =
        referenced || kind === "question"
          ? p.requestId
          : meta?.interactionVersion !== undefined
            ? meta.requestId
            : permission?.toolCall.toolCallId
      if (
        typeof sessionId !== "string" ||
        !sessionId ||
        typeof requestId !== "string" ||
        !requestId
      )
        return false
      const version = referenced
        ? p.interactionVersion
        : meta?.interactionVersion
      if (
        referenced
          ? !uuid(version) || !uuid(p.deliveryId)
          : (kind === "permission" ? !permission : !access && !questions(p.questions)) ||
            ((version !== undefined || meta?.answerMethod !== undefined) &&
              (!uuid(version) ||
                !record(meta) ||
                meta.requestId !== requestId ||
                meta.answerMethod !== ANSWER))
      )
        return false
      if (entries.has(id)) return true
      if (deleted.has(sessionId)) {
        io.reply(id, release(kind))
        return true
      }
      if (access?.repair && access.repair !== "credential") { io.reply(id, { cancelled: true }); return true }
      if (version && withdrawn.has(JSON.stringify([sessionId, version]))) {
        io.reply(id, release(kind))
        return true
      }
      const reference = {
        sessionId,
        requestId,
        interactionVersion: version,
        deliveryId: p.deliveryId,
        kind,
      }
      let attempt: { id: string; serialized: string; optionId?: string } | undefined
      let sending = false
      const active = () => entries.get(id) === entry && current(entry.session) === entry.view
      function publishQuestion() {
        // 只更新普通题卡。接入卡另有按请求对象绑定的接入结果，不能替换它的身份。
        if (entry.view.kind !== "question" || access || !active()) return
        entry.view = { ...entry.view, submitting: sending }
        notify()
      }
      async function submit(
        response:
          Response | { outcome: { outcome: "selected"; optionId: string } },
        resumeAnswerId?: string
      ) {
        // 引用读取失败后可由用户明确跳过；仍在加载或没有匹配正文时绝不接受实际回答。
        const skipUnread = referenced && kind === "question" && !!entry.view.error && !entry.abort &&
          "cancelled" in response && response.cancelled === true && Object.keys(response).length === 1
        if (!active() || (entry.view.load && !skipUnread))
          throw new Error("这个请求已失效或尚未就绪。")
        if (sending) return
        const serialized = JSON.stringify(response)
        if (attempt && attempt.serialized !== serialized)
          throw new Error("回答已发出，请重试原回答以确认结果。")
        if (entry.view.kind === "question" && !access && "answers" in response) {
          if (!response.answers.length || response.answers.length !== entry.view.questions?.length)
            throw new Error("invalid_answer")
          checkAnswerSize(serialized)
        }
        const first = !attempt
        sending = true
        try {
          if (entry.version) {
            attempt ??= { id: uuid(resumeAnswerId) ? resumeAnswerId : crypto.randomUUID(), serialized, optionId: "outcome" in response ? response.outcome.optionId : undefined }
            const answerId = attempt.id
            publishQuestion()
            if (!active()) return
            const result = await io.request(ANSWER, {
              sessionId,
              requestId,
              interactionVersion: entry.version,
              answerId,
              response,
              _meta: { operationId: answerId },
            })
            if (entries.get(id) !== entry) return
            if (
              !record(result) ||
              result.sessionId !== sessionId ||
              result.requestId !== requestId ||
              result.interactionVersion !== entry.version ||
              result.answerId !== answerId ||
              result.state !== "resolved"
            )
              throw new Error("设备未确认这次回答，请重试。")
            // 版本化请求已通过独立 RPC 回答；只释放原始投递，不能再答一次。
            io.reply(id, release(entry.view.kind))
          } else io.reply(id, response)
          remove(id)
        } catch (error) {
          // 仅首次明确的受理前拒绝允许改答。重试失败不能推翻先前的未知结果。
          if (first && !access && "answers" in response && error instanceof Error &&
              "code" in error && error.code === -32602 && error.message === tooLarge) attempt = undefined
          if (entry.version && expired(error)) {
            if (entries.get(id) === entry) {
              remove(id)
              io.reply(id, release(entry.view.kind))
            }
            return
          }
          throw error
        } finally {
          sending = false
          if (entry.version) publishQuestion()
        }
      }
      const key = JSON.stringify([
        kind,
        sessionId,
        requestId,
        version ?? id,
        id,
      ])
      const entry: Entry = {
        session: sessionId,
        requestId,
        version: typeof version === "string" ? version : undefined,
        view:
          kind === "permission"
            ? {
                key,
                kind,
                permission,
                // 切换模式会批准整段会话的待确认操作，不是单次回答的重试方式。
                canTrust: () => !attempt && !sending && !entry.view.load && entries.get(id) === entry && current(sessionId) === entry.view,
                attemptedOption: () => attempt?.optionId,
                async select(optionId) {
                  if (
                    entry.view.kind !== "permission" ||
                    !entry.view.permission?.options.some(
                      (option) =>
                        option.optionId === optionId &&
                        option.kind !== "allow_always"
                    )
                  )
                    throw new Error("这不是当前请求可选的操作。")
                  await submit({ outcome: { outcome: "selected", optionId } })
                },
              }
            : {
                key,
                kind,
                deliveryKey: JSON.stringify([requestId, version ?? id]),
                ...(access && { connectorAccess: access }),
                attemptedAnswer: () => !access && attempt && active() ? JSON.parse(attempt.serialized) as Response : undefined,
                questions:
                  !referenced && questions(p.questions)
                    ? p.questions
                    : undefined,
                answer: submit,
              },
      }
      if (referenced)
        entry.view.load = () => {
          if (
            entries.get(id) !== entry ||
            current(sessionId) !== entry.view ||
            entry.abort ||
            sending || attempt ||
            !entry.view.load
          )
            return
          const controller = new AbortController()
          entry.abort = controller
          entry.view = { ...entry.view, error: undefined }
          notify()
          void io
            .read(reference, controller.signal)
            .then((body) => {
              if (controller.signal.aborted) return
              if (
                !record(body) ||
                Object.entries(reference).some(([k, v]) => body[k] !== v)
              )
                throw new Error("设备返回的交互与当前请求不符。")
              const params = body.params
              if (
                !record(params) ||
                params.sessionId !== sessionId ||
                !record(params._meta) ||
                params._meta.requestId !== requestId ||
                params._meta.interactionVersion !== version ||
                params._meta.answerMethod !== ANSWER
              )
                throw new Error("设备返回的交互内容无效。")
              if (entry.view.kind === "permission") {
                const bodyPermission = readPermission(params)
                if (!bodyPermission) throw new Error("设备返回的审批内容无效。")
                entry.view = {
                  ...entry.view,
                  permission: bodyPermission,
                  load: undefined,
                }
              } else {
                if (
                  params.requestId !== requestId ||
                  !questions(params.questions)
                )
                  throw new Error("设备返回的问题内容无效。")
                entry.view = {
                  ...entry.view,
                  questions: params.questions,
                  load: undefined,
                }
              }
            })
            .catch((error) => {
              if (controller.signal.aborted) return
              if (expired(error)) {
                remove(id)
                io.reply(id, release(kind))
                return
              }
              entry.view = {
                ...entry.view,
                error:
                  error instanceof Error && error.message ? error.message : "未能读取请求。",
              }
            })
            .finally(() => {
              if (!controller.signal.aborted) {
                entry.abort = undefined
                notify()
              }
            })
        }
      entries.set(id, entry)
      notify()
      return true
    },
  }
}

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
const abandoned = { _meta: { abandoned: true } }
const record = (v: unknown): v is Params =>
  !!v && typeof v === "object" && !Array.isArray(v)
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v)
const questions = (v: unknown): v is DeviceQuestion[] =>
  Array.isArray(v) &&
  v.length > 0 &&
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

export interface PendingQuestion {
  key: string
  questions?: DeviceQuestion[]
  error?: string
  load?: () => void
  answer: (response: Response) => Promise<void>
}

// 请求属于连接和会话，不属于一次组件挂载；切换会话不能替用户回答。
export function createDeviceQuestions(io: {
  read: (reference: Params, signal: AbortSignal) => Promise<unknown>
  request: (method: string, params: Params) => Promise<unknown>
  reply: (id: RpcId, result: unknown) => void
}) {
  type Entry = {
    session: string
    requestId: string
    version?: string
    view: PendingQuestion
    abort?: AbortController
  }
  const entries = new Map<RpcId, Entry>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((fn) => fn())
  function remove(id: RpcId) {
    entries.get(id)?.abort?.abort()
    entries.delete(id)
    notify()
  }
  const current = (session: string) =>
    Array.from(entries.values()).find((e) => e.session === session)?.view
  return {
    current,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    clear() {
      for (const entry of entries.values()) entry.abort?.abort()
      entries.clear()
      notify()
    },
    cancel(p: Params) {
      for (const [id, e] of entries) {
        if (
          e.session !== p.sessionId ||
          e.requestId !== p.requestId ||
          (p.interactionVersion && p.interactionVersion !== e.version)
        )
          continue
        remove(id)
        io.reply(id, abandoned)
      }
    },
    receive(id: RpcId, method: string, p: unknown) {
      const referenced = method === "_monkeyai/session/interaction/request"
      if (
        (!referenced && method !== "_monkeyai/session/question") ||
        !record(p)
      )
        return false
      const { sessionId, requestId } = p
      if (
        typeof sessionId !== "string" ||
        !sessionId ||
        typeof requestId !== "string" ||
        !requestId
      )
        return false
      const meta = p._meta
      const version = referenced
        ? p.interactionVersion
        : record(meta)
          ? meta.interactionVersion
          : undefined
      if (
        referenced
          ? p.kind !== "question" || !uuid(version) || !uuid(p.deliveryId)
          : !questions(p.questions) ||
            (version !== undefined &&
              (!uuid(version) ||
                !record(meta) ||
                meta.requestId !== requestId ||
                meta.answerMethod !== ANSWER))
      )
        return false
      if (entries.has(id)) return true
      const reference = {
        sessionId,
        requestId,
        interactionVersion: version,
        deliveryId: p.deliveryId,
        kind: "question",
      }
      let attempt: { id: string; serialized: string } | undefined
      let sending = false
      const entry: Entry = {
        session: sessionId,
        requestId,
        version: typeof version === "string" ? version : undefined,
        view: {
          key: JSON.stringify([sessionId, requestId, version ?? id]),
          questions:
            questions(p.questions) && !referenced ? p.questions : undefined,
          async answer(response) {
            if (entries.get(id) !== entry || current(sessionId) !== entry.view)
              throw new Error("这个问题已失效。")
            if (sending) return
            sending = true
            try {
              if (entry.version) {
                const serialized = JSON.stringify(response)
                if (attempt && attempt.serialized !== serialized)
                  throw new Error("回答已发出，请重试原回答以确认结果。")
                attempt ??= { id: crypto.randomUUID(), serialized }
                const answerId = attempt.id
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
                io.reply(id, abandoned)
              } else io.reply(id, response)
              remove(id)
            } finally {
              sending = false
            }
          },
        },
      }
      if (referenced)
        entry.view.load = () => {
          if (entries.get(id) !== entry || entry.abort || entry.view.questions)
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
                throw new Error("设备返回的问题与当前请求不符。")
              const params = body.params
              if (
                !record(params) ||
                params.sessionId !== sessionId ||
                params.requestId !== requestId ||
                !record(params._meta) ||
                params._meta.requestId !== requestId ||
                params._meta.interactionVersion !== version ||
                params._meta.answerMethod !== ANSWER ||
                !questions(params.questions)
              )
                throw new Error("设备返回的问题内容无效。")
              entry.view = {
                ...entry.view,
                questions: params.questions,
                load: undefined,
              }
            })
            .catch((error) => {
              if (controller.signal.aborted) return
              if (
                error instanceof Error &&
                error.message === "interaction_not_found"
              ) {
                remove(id)
                io.reply(id, abandoned)
                return
              }
              entry.view = {
                ...entry.view,
                error:
                  error instanceof Error ? error.message : "未能读取问题。",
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

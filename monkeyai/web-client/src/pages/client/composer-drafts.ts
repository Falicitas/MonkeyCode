import {
  validQuotes,
  type MessageQuote,
} from "../../lib/device-message-quotes.ts"
import type { DraftFile, UploadedFile } from "../../lib/device-uploads.ts"
import type { CanvasPick, prepareCanvasInput } from "../../lib/canvas-selection"
import { designId } from "../../lib/device-experts.ts"
import { isDesignCategory, type DesignCategory } from "../../lib/device-design.ts"
import { cleanPreferences, designResource, styleContext, type DesignPreferences, type DesignResource } from "../../lib/design-resources.ts"
import { templateDraft, type DesignTemplate } from "../../lib/design-templates.ts"
import { ruleChoices, type RuleChoices } from "../../lib/device-rules.ts"
import { cleanConnectorChanges, type ConnectorChange } from "../../lib/device-connectors.ts"
import type { QueueState } from "../../lib/device-workspace.ts"
import { readScheduleRunRef, type ScheduleRunRef } from "../../lib/schedule-chat.ts"
import { scheduleZone } from "../../lib/device-schedules.ts"
import { replyChatId } from "../../lib/schedule-reply-destination.ts"
import { restoreDraftKnowledge } from "../../lib/device-knowledge.ts"
import { draftChoices, validDraftSkill, type DraftSkill, type SkillChoices } from "../../lib/device-skills.ts"

export function draftKey(
  user: string,
  machine: string,
  session: string,
  project: string
) {
  return (
    "monkeyai.web.draft:" +
    JSON.stringify([
      user,
      machine,
      session ? "session" : "new",
      session || project,
    ])
  )
}

// 快捷追问只持久化已送出的提交记录。不能占用普通聊天的草稿、附件或另一轮的回执。
export function resultDraftKey(user: string, machine: string, session: string, ref?: ScheduleRunRef) {
  return "monkeyai.web.draft:" + JSON.stringify([user, machine, "result", session, ...(ref ? [ref.plan, ref.run] : [])])
}

export type FollowUpRetry = { id: string; server: string; session: string; ref: ScheduleRunRef; creatorTimeZone?: string }
const operationIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function validCreatorZone(value: unknown): value is string | undefined {
  return value === undefined || value === "" || scheduleZone(value)
}

function readRetry(value: unknown, session: string): FollowUpRetry | undefined {
  if (!session || !value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" ||
    !operationIdPattern.test(value.id) || !("session" in value) || value.session !== session ||
    !("server" in value) || typeof value.server !== "string" || !("ref" in value)) return
  const ref = readScheduleRunRef(value.ref)
  const zone = "creatorTimeZone" in value ? value.creatorTimeZone : undefined
  if (ref && validCreatorZone(zone)) return { id: value.id, session, server: value.server, ref, creatorTimeZone: zone }
}

type Draft = {
  text: string
  expertId?: string
  designShortcut?: {
    category: DesignCategory
    previousExpert?: string
    template?: DesignResource<"template">
    autofilled?: boolean
  }
  designPreferences?: DesignPreferences
  goalArmed?: boolean
  skill?: DraftSkill
  skillChoices?: SkillChoices
  ruleChoices?: RuleChoices
  connectorChoices?: ConnectorChange[]
  knowledgeIds?: string[]
  pendingSkill?: DraftSkill
  files?: DraftFile[]
  pendingFiles?: DraftFile[]
  quotes?: MessageQuote[]
  pending?: string
  pendingOperation?: string
  pendingServer?: string
  pendingCreatorTimeZone?: string
  invalidRecovery?: boolean
  // 新聊天从建聊到首条消息共用一个存储项，避免两次写入间中断导致建聊记录丢失。
  quickSession?: string
  pendingScheduleRun?: ScheduleRunRef
  retry?: FollowUpRetry
  // 已上传的附件编号与本页原文件同寿命。刷新后只有文件占位，必须重新选择。
  uploads?: UploadedFile[]
  // 只在本页保留已核验的原选区和设备文件引用。刷新后用 null 阻止缺少引用的原编号重放。
  retryCanvas?: (Awaited<ReturnType<typeof prepareCanvasInput>> & { picks: CanvasPick[] }) | null
  receiptState?: QueueState
  pendingQuotes?: MessageQuote[]
  destination?: string
  folder?: string
}
// 仅在本地更新时区分用户主动恢复继承与会话创建后的清理，不持久化操作标记。
type DraftChange = Omit<Partial<Draft>, "knowledgeIds"> & { knowledgeIds?: string[] | "inherit" }

export function chooseDesignTemplate(draft: Draft, item?: DesignTemplate): DraftChange {
  const shortcut = draft.designShortcut
  if (!shortcut || draft.expertId !== designId) return {}
  const autofilled = !!item && (!draft.text.trim() || !!shortcut.autofilled)
  return {
    text: item && autofilled ? templateDraft(shortcut.category, item) : shortcut.autofilled ? "" : draft.text,
    designShortcut: { ...shortcut, template: designResource(item, "template"), autofilled },
  }
}

export function toggleDesignCategory(draft: Draft, category: DesignCategory): DraftChange {
  const prior = draft.designShortcut
  const text = prior?.autofilled ? "" : draft.text
  if (prior?.category === category) return { text, expertId: prior.previousExpert, designShortcut: undefined, designPreferences: undefined }
  const preferences = draft.designPreferences
  const style = preferences?.style
  return {
    text,
    expertId: designId,
    designShortcut: { category, previousExpert: prior ? prior.previousExpert : draft.expertId },
    designPreferences: {
      style: style?.context === styleContext(category) ? style : undefined,
      "design-system": category === "prototype" ? preferences?.["design-system"] : undefined,
    },
  }
}

// 二进制内容只留在当前页。刷新后保留文件占位，要求重选，不能无附件误发。
function metadata(value: unknown): DraftFile[] | undefined {
  if (!Array.isArray(value)) return
  return value.flatMap((f) =>
    f &&
    typeof f.id === "string" &&
    typeof f.name === "string" &&
    Number.isSafeInteger(f.size) &&
    f.size >= 0
      ? [{ id: f.id, name: f.name, size: f.size }]
      : []
  )
}

const clearedReceipt = {
  pending: undefined,
  pendingSkill: undefined,
  pendingOperation: undefined,
  pendingServer: undefined,
  pendingCreatorTimeZone: undefined,
  invalidRecovery: undefined,
  quickSession: undefined,
  pendingScheduleRun: undefined,
  uploads: undefined,
  receiptState: undefined,
  pendingQuotes: undefined,
  pendingFiles: undefined,
}

function draftOccupied(draft: Draft) {
  return !!(draft.text || draft.files?.length || draft.quotes?.length || draft.goalArmed)
}

// 失败消息在新草稿腾空后才进入恢复列表；快捷追问只能从原入口手动回填。
export function receiptAction({ entry, quick }: { entry: Draft; quick: boolean }) {
  if (!entry.pendingOperation || entry.receiptState === "completed") return
  if (entry.receiptState === "failed" || (!quick && entry.receiptState === "not_found"))
    return !quick && !draftOccupied(entry) ? "restore" : undefined
  return "check"
}

export function composerDrafts() {
  const memory = new Map<string, Draft>()
  function read(key: string): Draft {
    const cached = memory.get(key)
    if (cached) return cached
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null")
      if (typeof value?.text === "string") {
        const [user, machine, kind, id] = JSON.parse(
          key.slice("monkeyai.web.draft:".length)
        )
        const session = kind === "session" || kind === "result" ? id : ""
        const pendingScheduleRun = session && typeof value.pending === "string" && value.pendingOperation
          ? readScheduleRunRef(value.pendingScheduleRun) : undefined
        const retry = kind === "session" && value.pending === undefined && !value.goalArmed
          ? readRetry(value.retry, session) : undefined
        // 损坏的恢复记录不能变成可直接投递的普通消息，也不把其中的操作号拿去查证。
        if (kind === "session" && (value.retry !== undefined || value.pendingScheduleRun !== undefined || value.pendingServer !== undefined)) {
          const files = retry ? value.files : value.pendingFiles
          const quotes = retry ? value.quotes : value.pendingQuotes
          if (key !== draftKey(user, machine, session, "") || typeof session !== "string" || !session ||
            (value.retry !== undefined && (!retry || value.pendingOperation !== undefined || value.pendingScheduleRun !== undefined)) ||
            (!retry && (!pendingScheduleRun || typeof value.pendingOperation !== "string" || !operationIdPattern.test(value.pendingOperation))) ||
            (value.pendingServer !== undefined && typeof value.pendingServer !== "string") || !validCreatorZone(value.pendingCreatorTimeZone) ||
            (files !== undefined && (!Array.isArray(files) || metadata(files)?.length !== files.length)) ||
            (quotes !== undefined && !validQuotes(quotes, session))) {
            const server = value.retry?.server ?? value.pendingServer
            return { text: "", pending: "", invalidRecovery: true, pendingServer: typeof server === "string" ? server : undefined }
          }
        }
        const template = designResource(value.designShortcut?.template, "template")
        return {
          text: value.text,
          ...(kind === "new" && typeof value.expertId === "string" && value.expertId && { expertId: value.expertId }),
          designPreferences: kind === "new" && value.expertId === designId ? cleanPreferences(value.designPreferences) : undefined,
          ...(kind === "new" && value.expertId === designId && isDesignCategory(value.designShortcut?.category) && {
            designShortcut: {
              category: value.designShortcut.category,
              ...(template && { template, autofilled: value.designShortcut.autofilled === true }),
              previousExpert: typeof value.designShortcut.previousExpert === "string" ? value.designShortcut.previousExpert : undefined,
            },
          }),
          goalArmed: value.goalArmed === true,
          skillChoices: kind === "new" ? draftChoices(value.skillChoices) : undefined,
          ...(kind === "new" && value.ruleChoices && {ruleChoices: ruleChoices(value.ruleChoices)}),
          ...(kind === "new" && value.connectorChoices && { connectorChoices: cleanConnectorChanges(value.connectorChoices) }),
          knowledgeIds: kind === "new" ? restoreDraftKnowledge(value.knowledgeIds) : undefined,
          ...(validDraftSkill(value.skill, value.text) ? { skill: value.skill } : {}),
          ...(typeof value.pending === "string" && validDraftSkill(value.pendingSkill, value.pending) ? { pendingSkill: value.pendingSkill } : {}),
          destination: typeof value.destination === "string" ? value.destination : undefined,
          folder: typeof value.folder === "string" ? value.folder : undefined,
          pending: value.pending,
          pendingOperation: value.pendingOperation,
          pendingServer: typeof value.pendingServer === "string" ? value.pendingServer : undefined,
          quickSession: kind === "result" && !session && replyChatId(value.quickSession) ? value.quickSession : undefined,
          pendingScheduleRun,
          pendingCreatorTimeZone: value.pendingCreatorTimeZone,
          retryCanvas: value.retryCanvas === undefined ? undefined : null,
          retry,
          receiptState: value.receiptState,
          files: metadata(value.files),
          pendingFiles: metadata(value.pendingFiles),
          quotes: validQuotes(value.quotes, session) ? value.quotes : undefined,
          pendingQuotes: validQuotes(value.pendingQuotes, session)
            ? value.pendingQuotes
            : undefined,
          // 旧版会保留已确认的消息；快捷追问的 completed 可能只是建好了会话。
          ...(kind === "session" && value.receiptState === "completed" && clearedReceipt),
        }
      }
    } catch {
      /* 无持久存储时仍可编辑。 */
    }
    try {
      return { text: sessionStorage.getItem(key) || "" }
    } catch {
      return { text: "" }
    }
  }
  function update(key: string, change: DraftChange, durable = false) {
    const { knowledgeIds, ...rest } = change
    const previous = read(key)
    if (previous.invalidRecovery && !Object.hasOwn(change, "invalidRecovery")) {
      if (durable) throw new Error("无法核对原提交记录，消息未发送。")
      return
    }
    const next = { ...previous, ...rest }
    // 与客户端输入框一致：只保留从未改动过的原稿。改回原文也不能复活旧编号。
    if (previous.retry && !Object.hasOwn(change, "retry") && (next.text !== previous.text ||
      next.files !== previous.files || next.quotes !== previous.quotes || next.goalArmed)) {
      next.retry = undefined
      next.uploads = undefined
    }
    if (!next.retry && !next.pendingScheduleRun) next.retryCanvas = undefined
    if (Object.hasOwn(change, "expertId") && !change.designShortcut) {
      if (next.designShortcut?.autofilled && change.text === undefined) next.text = ""
      delete next.designShortcut
    } else if (change.text !== undefined && !change.designShortcut && next.designShortcut?.autofilled) {
      next.designShortcut = { ...next.designShortcut, autofilled: false }
    }
    if (next.expertId !== designId) delete next.designPreferences
    else if (Object.hasOwn(change, "designPreferences")) next.designPreferences = cleanPreferences(change.designPreferences)
    if (next.connectorChoices) next.connectorChoices = cleanConnectorChanges(next.connectorChoices)
    if (Object.hasOwn(change, "knowledgeIds")) {
      const [, , kind] = JSON.parse(key.slice("monkeyai.web.draft:".length))
      next.knowledgeIds = kind === "new" && knowledgeIds !== "inherit" ? restoreDraftKnowledge(knowledgeIds) : undefined
    }
    if (!validDraftSkill(next.skill, next.text)) delete next.skill
    try {
      if (
        next.text ||
        next.expertId ||
        Object.keys(next.skillChoices ?? {}).length ||
        Object.keys(next.ruleChoices ?? {}).length ||
        next.connectorChoices?.length ||
        next.knowledgeIds !== undefined ||
        next.quotes?.length ||
        next.files?.length ||
        next.pending !== undefined ||
        next.destination !== undefined
      )
        localStorage.setItem(
          key,
          JSON.stringify({
            ...next,
            uploads: undefined,
            retryCanvas: next.retryCanvas === undefined ? undefined : null,
            files: metadata(next.files),
            pendingFiles: metadata(next.pendingFiles),
          })
        )
      else localStorage.removeItem(key)
    } catch {
      if (durable) throw new Error("无法保存发送记录，消息未发送。")
      // 选库（含明确清空）不能只在内存中生效，否则刷新后会悄悄恢复旧范围。
      if (knowledgeIds === "inherit" || (knowledgeIds !== undefined && next.knowledgeIds !== undefined))
        throw new Error("无法保存知识库选择，仍使用原范围。请检查浏览器存储后重新选择。")
      /* 当前页面的内存副本仍然可用。 */
    }
    memory.set(key, next)
    try {
      sessionStorage.removeItem(key)
    } catch {
      /* 旧草稿存储不可用。 */
    }
  }
  return {
    records(user: string, machine: string) {
      const keys = new Set(memory.keys())
      try {
        for (let i = 0; i < localStorage.length; i++)
          keys.add(localStorage.key(i) || "")
      } catch {
        /* 仍可查看本页记录。 */
      }
      return [...keys]
        .filter((k) => k.startsWith("monkeyai.web.draft:"))
        .flatMap((key) => {
          try {
            const [u, m, kind, session] = JSON.parse(
              key.slice("monkeyai.web.draft:".length)
            )
            if (u !== user || m !== machine || (kind !== "session" && kind !== "result")) return []
            if (kind === "session" && (typeof session !== "string" || !session || key !== draftKey(user, machine, session, ""))) return []
            const entry = read(key)
            if (kind === "result" && (typeof entry.pending !== "string" || typeof entry.pendingOperation !== "string" ||
              !entry.pendingOperation || (session !== "" && !replyChatId(session)) ||
              key !== resultDraftKey(user, machine, session, entry.pendingScheduleRun))) return []
            return entry.pending !== undefined
              ? [{ key, session: entry.quickSession ?? String(session), entry, quick: kind === "result" }]
              : []
          } catch {
            return []
          }
        })
    },
    read,
    update,
    restore(key: string, operation: string, server?: string) {
      const d = read(key)
      if (!operation || d.pendingOperation !== operation || typeof d.pending !== "string" ||
          (d.receiptState !== "failed" && d.receiptState !== "not_found")) return "checkReplyFailed"
      if (draftOccupied(d)) return "draftOccupied"
      const [, , kind, session] = JSON.parse(key.slice("monkeyai.web.draft:".length))
      if (kind !== "session" || (d.pendingServer !== undefined && d.pendingServer !== server)) return "checkReplyFailed"
      const retry = d.receiptState === "not_found" && d.pendingScheduleRun
        ? readRetry({ id: operation, session, server, ref: d.pendingScheduleRun, creatorTimeZone: d.pendingCreatorTimeZone }, session) : undefined
      if (d.receiptState === "not_found" && d.pendingScheduleRun && !retry) return "checkReplyFailed"
      try {
        update(key, {
          text: d.pending, files: d.pendingFiles, skill: d.pendingSkill, quotes: d.pendingQuotes,
          retry, uploads: retry ? d.uploads : undefined,
          pending: undefined, pendingSkill: undefined, pendingOperation: undefined, pendingServer: undefined, pendingCreatorTimeZone: undefined,
          pendingScheduleRun: undefined, pendingQuotes: undefined, pendingFiles: undefined, receiptState: undefined,
        }, true)
      } catch { return "saveReplyFailed" }
    },
    openProject(key: string) {
      // 侧栏显式指定项目时，保留原稿，但不沿用曾在输入框里改选的目录。
      update(key, { destination: undefined, folder: undefined })
    },
    begin(
      key: string,
      text: string,
      quotes?: MessageQuote[],
      files?: DraftFile[],
      operationId?: string,
      scheduleRun?: ScheduleRunRef,
      server?: string,
      uploads?: UploadedFile[],
      creatorTimeZone?: string,
      canvas?: Draft["retryCanvas"]
    ) {
      update(
        key,
        {
          text: "",
          quotes: undefined,
          pending: text,
          pendingSkill: read(key).skill,
          pendingOperation: operationId,
          pendingServer: server,
          pendingCreatorTimeZone: scheduleRun ? creatorTimeZone : undefined,
          retry: undefined,
          uploads: scheduleRun && uploads?.length ? uploads : undefined,
          retryCanvas: scheduleRun && (canvas === null || canvas?.canvasNodes.length) ? canvas : undefined,
          pendingScheduleRun: operationId ? readScheduleRunRef(scheduleRun) : undefined,
          receiptState: "pending",
          pendingQuotes: quotes,
          files: undefined,
          pendingFiles: files,
        },
        !!operationId
      )
    },
    settle(key: string, accepted: boolean) {
      if (accepted) update(key, clearedReceipt)
      else update(key, { receiptState: "outcome_unknown" })
    },
  }
}

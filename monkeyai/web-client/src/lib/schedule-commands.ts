import type { deviceSkillLibrary } from "./device-skill-library.ts"
import { skillToken, slashQuery, type ComposerSkill } from "./device-skills.ts"
import type { scheduleResources } from "./schedule-resources.ts"

export const schedulePromptLimit = 8000
export const schedulePromptBytes = 32_000

export function schedulePrompt(raw: string) {
  // textarea 的选区按 LF、UTF-16 计数；未编辑的旧指令仍按原文提交，不能切掉尾部。
  const value = raw.replace(/\r\n?/g, "\n")
  return {
    value,
    // 旧任务和程序补全可能已超过键入上限。允许继续删改，不允许手动追加。
    maxLength: Math.max(schedulePromptLimit, value.length),
    tooLong: new TextEncoder().encode(raw.trim()).length > schedulePromptBytes,
  }
}

export function scheduleLineBreak(field: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd" | "maxLength">) {
  const { value, selectionStart, selectionEnd } = field
  if (value.length - (selectionEnd - selectionStart) >= field.maxLength) return
  return { text: value.slice(0, selectionStart) + "\n" + value.slice(selectionEnd), caret: selectionStart + 1 }
}

// 候选和表单共用 Enter。候选尚未挂载或目录刷新时，不能让按键落到保存按钮。
export function schedulePromptKey(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "keyCode" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "repeat" | "defaultPrevented">,
  menu?: { waiting: boolean; managing?: boolean; handle?: (key: string) => boolean },
  { windows, expanded }: { windows?: boolean; expanded?: boolean } = {},
) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const { key } = event
  if (windows && key === "Enter" && event.ctrlKey && !event.altKey && !event.metaKey) return "newline"
  if (key === "Escape" && event.repeat) return "consume"
  if (key === "Escape" && menu) return "dismiss"
  if (key === "Escape" && expanded) return "collapse"
  if (event.shiftKey) return
  if (key === "Enter" && event.repeat) return "consume"
  if (menu?.managing) return key === "Enter" ? "consume" : undefined
  if (menu && (key === "Enter" || key === "Tab") && (menu.waiting || !menu.handle)) return "consume"
  if (menu?.handle?.(key)) return "consume"
  if (key === "Enter") return "submit"
}

export function beginScheduleCommand(text: string) {
  const token = skillToken(text)
  if (token && slashQuery(text, token.end, token.end) !== null) return { text, caret: token.end }
  return { text: text ? "/ " + text : "/", caret: 1 }
}

// 只移除当时选中的命令和一个分隔空格，不吞掉缩进、换行或后来输入的参数。
export function removeScheduleCommand(text: string, query: string) {
  const token = skillToken(text)
  if (!token || token.query !== query) return
  const tail = text.slice(token.end + (text[token.end] === " " ? 1 : 0))
  return { text: text.slice(0, token.start) + tail, caret: token.start }
}

// 下载期间若已经在编辑参数，补全只移动前缀，选区仍落在同一段正文。
export function scheduleCommandRange(field: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd">, edit: { text: string; caret: number }) {
  const token = skillToken(field.value)
  if (!token || field.selectionStart <= token.end) return edit
  const offset = edit.text.length - field.value.length
  return { text: edit.text, caret: field.selectionStart + offset, end: field.selectionEnd + offset }
}

// 技能包可能稍后才返回命令名。只补全原查询，保留最新的参数、缩进和分行。
export function completeScheduleCommand(text: string, query: string, command: string) {
  const token = skillToken(text)
  if (!token || token.query !== query || !command || /[\s/\\]/u.test(command)) return
  const head = text.slice(0, token.start) + "/" + command
  return { text: head + (text.slice(token.end) || " "), caret: head.length + 1 }
}

export type ScheduleSkillSource = {
  library: ReturnType<typeof deviceSkillLibrary>
  expert: string
  frozen: boolean
  choices: NonNullable<ReturnType<typeof scheduleResources>>
}

// 只准备选中的包。等待期间不改设备偏好；确认仍是同一草稿后才交付命令和资源变更。
export async function prepareScheduleCommand(
  { library, expert, choices, frozen }: ScheduleSkillSource, skill: ComposerSkill, query: string,
  currentText: () => string | undefined,
) {
  let resources: string | undefined
  if (skill.prepareId && (!skill.version || skill.id !== "skill/server/" + skill.prepareId)) throw new Error("未确认技能版本。")
  const resolved = await library.prepare("", expert, choices.skills, skill,
    (key, enabled) => { resources = choices.toggle(key, enabled) },
    () => currentText() !== undefined, frozen || choices.replaceSkills, skill.version)
  const text = currentText()
  if (text === undefined) return
  if (skill.command) return skillToken(text)?.query === skill.command ? { resources } : undefined
  const edit = completeScheduleCommand(text, query, resolved.command)
  if (edit) return { edit, resources }
}

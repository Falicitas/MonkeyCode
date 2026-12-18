import { DEFAULT_LANGUAGE, localizedResource, matchSupportedLanguage } from "../i18n/language.ts"
import scheduleText from "../i18n/schedule.json" with { type: "json" }
import { designId, type ExpertView, type Role } from "./device-experts.ts"
import type { scheduleExpertChoice } from "./schedule-draft.ts"

// 仅投影显示文字。设备原名和各语言别名继续用于搜索，不替换编号或在目录上写入当前语言。
export function scheduleExpertMenu(choice: ReturnType<typeof scheduleExpertChoice>, directory: ExpertView, locale: string) {
  const language = matchSupportedLanguage(locale) ?? DEFAULT_LANGUAGE
  const labels = scheduleText[language].expertPicker
  const general: Role = {
    id: "", name: labels.general, description: labels.description, missingKnowledge: false,
    search: labels.general + " " + labels.description, skills: [],
  }
  const roles = directory.roles.map(role => {
    const raw = role.translations
    return {
      ...role,
      name: raw ? localizedResource(raw.names, language, raw.name) : role.name,
      description: raw ? localizedResource(raw.descriptions, language, raw.description) : role.description,
      issue: role.id === designId && role.disabled ? labels.desktop :
        role.issueKey ? labels[role.issueKey] : role.syncPending ? labels.syncPending : role.issue,
    }
  })
  const find = (id?: string) => id === "" ? general : roles.find(role => role.id === id)
  const active = find(choice.active)
  const pinned: Role[] = []
  const { inherit, originExpert } = choice
  // 旧编号只有一个可提交的含义。用“原聊天的专家”占据它，避免两个选项发出相同的请求。
  if (inherit !== undefined) {
    const source = find(originExpert)
    pinned.push({
      ...general, id: inherit, name: labels.original, description: source?.name ?? originExpert ?? "",
      image: source?.image, missingKnowledge: !!source?.missingKnowledge,
      search: labels.original + " " + (source?.search ?? originExpert ?? ""),
    })
  }
  if (inherit !== "") pinned.push(general)
  const design = find(designId)
  if (design && inherit !== designId) pinned.push(design)
  const inherited = inherit !== undefined && choice.value === inherit
  const name = active?.name ?? choice.active
  const view: ExpertView = {
    ...directory,
    roles: roles.filter(role => role.id !== inherit),
    name: inherited ? [labels.original, name].filter(Boolean).join(" · ") : name ?? labels.original,
    error: directory.error ? labels.failed : undefined,
  }
  const issue = view.error || (directory.deleted ? labels.deleted : active?.issue || (!active && choice.active ? labels.unavailable : undefined))
  return { view, order: { pinned, language, inherit, originExpert }, issue }
}

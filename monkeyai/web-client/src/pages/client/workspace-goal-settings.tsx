import { useContext, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { friendlyError } from "@/lib/device-chat-errors"
import { parseGoalBudget, readGoalBudget, saveGoalBudget } from "@/lib/device-goal"
import type { DeviceChannel } from "@/lib/device-connection"
import { DeviceSkillContext } from "./device-skill-context"

function GoalBudgetForm({ channel }: { channel: DeviceChannel }) {
  const { t, i18n } = useTranslation("goal")
  const [current, setCurrent] = useState<number | null>()
  const [draft, setDraft] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [revision, reload] = useState(0)
  const request = useRef<AbortController | null>(null)
  const writing = useRef(false)
  useEffect(() => {
    async function load() {
      if (writing.current) return
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      try {
        const value = await readGoalBudget(channel, controller.signal)
        if (controller.signal.aborted) return
        setCurrent(value)
        setError("")
      } catch {
        if (!controller.signal.aborted) setError(t("settings.unavailable"))
      }
    }
    void load()
    const stop = channel.watchConfig?.(load)
    return () => { request.current?.abort(); stop?.() }
  }, [channel, revision, t])

  const text = draft ?? current?.toLocaleString(i18n.language, { useGrouping: false }) ?? ""
  const value = parseGoalBudget(text)
  const invalid = value === undefined
  async function save() {
    if (writing.current || current === undefined || value === undefined || value === current) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    writing.current = true
    setSaving(true)
    setError("")
    try {
      const saved = await saveGoalBudget(channel, value, controller.signal)
      if (!controller.signal.aborted) { setCurrent(saved); setDraft(undefined) }
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error && error.message !== "goal_settings_unavailable" ? friendlyError(error.message) : t("settings.unavailable"))
    } finally {
      writing.current = false
      setSaving(false)
    }
  }
  return <>
    {error && <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
      {error}<Button variant="outline" size="sm" onClick={() => reload(n => n + 1)}>{t("reload")}</Button>
    </div>}
    {current === undefined ? !error && <Spinner /> : (
      <form className="flex max-w-lg flex-col gap-3" onSubmit={e => { e.preventDefault(); void save() }}>
        <p role="status" className="text-sm text-muted-foreground">
          {current === null ? t("settings.noDefaultBudget") : t("settings.currentBudget", { budget: current.toLocaleString(i18n.language) })}
        </p>
        <label className="text-sm font-medium" htmlFor="goal-default-budget">{t("settings.defaultBudget")}</label>
        <Input id="goal-default-budget" inputMode="numeric" autoComplete="off" value={text} disabled={saving}
          placeholder={t("settings.placeholder")} aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "goal-budget-hint goal-budget-error" : "goal-budget-hint"}
          onChange={e => setDraft(e.target.value)} />
        <p id="goal-budget-hint" className="text-sm text-muted-foreground">{t("settings.budgetHint")}</p>
        {invalid && <p id="goal-budget-error" role="alert" className="text-sm text-destructive">{t("settings.invalidBudget")}</p>}
        <Button type="submit" className="w-fit" disabled={saving || invalid || value === current}>
          {t(saving ? "settings.saving" : "settings.save")}
        </Button>
      </form>
    )}
  </>
}

export function GoalSettingsPanel() {
  const { t } = useTranslation("goal")
  const device = useContext(DeviceSkillContext)
  return <section className="flex min-w-0 flex-col gap-6">
    <h2 className="text-2xl font-semibold">{t("section")}</h2>
    {device?.canWrite && device.skillConfig ? <GoalBudgetForm channel={device} /> : (
      <p role="status" className="text-sm text-muted-foreground">
        {t(device ? "requirePermission" : "connectDevice")}
      </p>
    )}
  </section>
}

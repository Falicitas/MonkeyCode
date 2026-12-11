import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { api, ApiError } from "@/lib/api"
import { distributionBase } from "@/lib/client-distribution"
import { ObjectStorageSettings } from "@/components/object-storage-settings"
import { SettingsGroup, SettingsActionRow } from "@/components/settings-group"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

type State = {
  mode: "online" | "offline"
  revision: number
  active: string
  previous: string
  version: string
}

export function ClientDistributionSettings() {
  const { t } = useTranslation()
  const l = (key: string) => t("distributionUi." + key)
  const [state, setState] = useState<State | null>(null)
  const [mode, setMode] = useState<State["mode"]>("online")
  const [reload, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  useEffect(() => {
    const c = new AbortController()
    void api<State>(distributionBase + "/", { signal: c.signal })
      .then((s) => {
        if (!c.signal.aborted) {
          setState(s)
          setMode(s.mode)
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
    return () => c.abort()
  }, [reload])
  async function change(action: "mode" | "rollback") {
    if (!state || busy) return
    setBusy(true)
    setError("")
    setMessage("")
    try {
      await api(distributionBase + "/" + action, {
        method: action === "mode" ? "PATCH" : "POST",
        body: JSON.stringify(
          action === "mode"
            ? { mode, revision: state.revision }
            : { revision: state.revision }
        ),
      })
      setMessage(l(action === "mode" ? "saved" : "rolledBack"))
      setState(null)
      refresh((n) => n + 1)
    } catch (e) {
      setError((e as Error).message)
      if (e instanceof ApiError && e.status === 412) {
        setState(null)
        refresh((n) => n + 1)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsGroup
      id="client-distribution"
      title={l("title")}
      description={l("sourceHint")}
    >
      {state && (
        <>
          <SettingsActionRow label={l("current")}>
            <span className="text-muted-foreground">{state.version || l("none")}</span>
          </SettingsActionRow>
          <SettingsActionRow
            label={<label htmlFor="dist-mode">{l("mode")}</label>}
          >
            <Select
              value={mode}
              disabled={busy}
              onValueChange={(v) => {
                if (v === "online" || v === "offline") setMode(v)
              }}
            >
              <SelectTrigger id="dist-mode" size="sm" variant="ghost">
                <SelectValue>{l(mode)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(["online", "offline"] as const).map((v) => (
                  <SelectItem
                    key={v}
                    value={v}
                    disabled={v === "offline" && !state.active}
                  >
                    {l(v)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {mode !== state.mode && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void change("mode")}
              >
                {l("save")}
              </Button>
            )}
          </SettingsActionRow>
          {state.previous && (
            <SettingsActionRow
              label={
                <>
                  <span>{l("previousRelease")}</span>
                  <span className="block break-all font-mono text-xs font-normal text-muted-foreground">
                    {state.previous}
                  </span>
                </>
              }
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || mode !== state.mode}
                onClick={() => void change("rollback")}
              >
                {l("rollback")}
              </Button>
            </SettingsActionRow>
          )}
        </>
      )}
      {!state && !error && <p role="status">{l("loading")}</p>}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <ObjectStorageSettings
        refreshKey={reload}
        onChanged={() => refresh((n) => n + 1)}
      />
    </SettingsGroup>
  )
}

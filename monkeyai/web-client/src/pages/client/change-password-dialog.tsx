import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/hooks/use-auth"
import { ApiError } from "@/lib/api"
import { changePassword, validatePassword } from "@/lib/profile-password"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"

type Stage = "ready" | "unset" | "authorizationRequired"
type FieldIssue = ReturnType<typeof validatePassword> | { field: "current"; key: "currentPasswordIncorrect" }
const fields = ["current", "next", "confirm"] as const

export function ChangePasswordDialog({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const { finishPasswordChange } = useAuth()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [stage, setStage] = useState<Stage>("ready")
  const [issue, setIssue] = useState<FieldIssue>(null)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const locked = useRef(false)
  const firstInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open && stage === "ready") firstInput.current?.focus()
  }, [open, stage])

  useEffect(() => {
    if (issue?.key === "currentPasswordIncorrect") firstInput.current?.focus()
  }, [issue])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || stage !== "ready") return
    const form = event.currentTarget
    const data = new FormData(form)
    const [current, next, confirm] = fields.map(key => String(data.get(key) ?? ""))
    const invalid = validatePassword(current, next, confirm)
    setIssue(invalid)
    setError("")
    if (invalid) {
      const input = form.elements.namedItem(invalid.field)
      if (input instanceof HTMLInputElement) input.focus()
      return
    }
    locked.current = true
    setSaving(true)
    try {
      const result = await changePassword(userId, current, next)
      switch (result.kind) {
        case "saved":
          form.reset()
          finishPasswordChange()
          break
        case "invalidPassword":
          setIssue({ field: "current", key: "currentPasswordIncorrect" })
          break
        case "unset":
        case "authorizationRequired":
          setStage(result.kind)
          break
        case "rateLimited":
          setError(result.seconds === undefined ? t("accountSettings.passwordRateLimited")
            : t("accountSettings.passwordRetryAfter", { seconds: result.seconds }))
          break
      }
    } catch (reason) {
      setError(reason instanceof ApiError && !reason.translation ? reason.message : t("webUi.requestFailed"))
    } finally {
      locked.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(value, details) => {
      if (locked.current) { details.cancel(); return }
      setOpen(value)
      setStage(value && !restoreDeviceGrant(userId) ? "authorizationRequired" : "ready")
      setError("")
      setIssue(null)
    }}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>{t("accountSettings.changePassword")}</DialogTrigger>
      {open && <DialogContent showCloseButton={!saving}>
        <DialogHeader className="pe-7">
          <DialogTitle>{t("accountSettings.changePassword")}</DialogTitle>
          <DialogDescription role={stage === "ready" ? undefined : "status"}>
            {stage === "unset" ? t("accountSettings.passwordNotSet")
              : stage === "authorizationRequired" ? t("accountSettings.passwordAuthorizationRequired")
              : t("accountSettings.passwordEffects")}
          </DialogDescription>
        </DialogHeader>
        {stage === "ready" ? (
          <form onSubmit={submit} noValidate className="grid gap-5" onInput={() => { setIssue(null); setError("") }}>
            <fieldset disabled={saving} className="grid min-w-0 gap-4">
              {fields.map(key => {
                const invalid = issue?.field === key
                const help = invalid ? t("accountSettings." + issue.key) : key === "next" ? t("accountSettings.passwordHint") : null
                return <div className="grid gap-1.5" key={key}>
                  <label className="text-sm font-medium" htmlFor={id + key}>{t("accountSettings." + key + "Password")}</label>
                  <Input ref={key === "current" ? firstInput : undefined} id={id + key} name={key} type="password" required
                    autoComplete={key === "current" ? "current-password" : "new-password"}
                    aria-invalid={invalid || undefined} aria-describedby={help ? id + key + "-help" : undefined} />
                  {help && <p id={id + key + "-help"} role={invalid ? "alert" : undefined}
                    className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{help}</p>}
                </div>
              })}
              <button type="button" className="w-fit text-sm text-muted-foreground underline" onClick={() => setStage("unset")}>
                {t("login.forgotPassword")}
              </button>
            </fieldset>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>{t("accountSettings.cancel")}</DialogClose>
              <Button type="submit" loading={saving} disabled={saving}>{t("accountSettings.save")}</Button>
            </DialogFooter>
          </form>
        ) : <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("common.close")}</DialogClose>
        </DialogFooter>}
      </DialogContent>}
    </Dialog>
  )
}

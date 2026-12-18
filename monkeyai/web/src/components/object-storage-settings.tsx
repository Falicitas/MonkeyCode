import {
  DialogFormBody,
  FieldDisclosure,
  ValidatedControl,
} from "@/components/form-dialog"
import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { api, ApiError } from "@/lib/api"
import { useAppToast } from "@/components/animated-toast-provider"
import { Button } from "@/components/ui/button"
import { SettingsActionRow } from "@/components/settings-group"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
const endpoint = "/api/admin/v1/settings/object-storage"
const names = {
  endpoint: "endpoint",
  region: "region",
  bucket: "bucket",
  prefix: "prefix",
  access_key: "accessKey",
  download_root: "downloadRoot",
  download_base: "downloadBase",
} as const
type Destination = { kind: "oss" | "instance" } & Partial<
  Record<keyof typeof names, string>
>
type Settings = {
  destination: Destination
  revision: number
  has_secret: boolean
}
export function ObjectStorageSettings({
  onChanged,
  disabled,
}: {
  onChanged: () => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [saved, setSaved] = useState<Settings | null>(null),
    [editing, setEditing] = useState<Settings | null>(null),
    [draft, setDraft] = useState<Destination>({ kind: "oss" }),
    [secret, setSecret] = useState(""),
    [busy, setBusy] = useState<"save" | "test" | null>(null),
    [error, setError] = useState("")
  const label = (key: string) => t("distributionUi." + key)
  const refresh = useCallback(
    (signal?: AbortSignal) => {
      return api<Settings>(endpoint, { signal }).then((v) => {
        if (!v.destination || !["oss", "instance"].includes(v.destination.kind))
          throw new Error(t("distributionUi.loadFailed"))
        if (!signal?.aborted) {
          setSaved(v)
          setError("")
        }
        return v
      })
    },
    [t]
  )
  useEffect(() => {
    const c = new AbortController()
    if (window.location.hash === "#object-storage")
      document
        .getElementById("object-storage")
        ?.scrollIntoView({ block: "center" })
    void refresh(c.signal).catch((e) => {
      if (!c.signal.aborted) setError(e.message)
    })
    return () => c.abort()
  }, [refresh])
  function close() {
    setEditing(null)
    setSecret("")
  }
  const dirty =
    !!editing &&
    (JSON.stringify(editing.destination) !== JSON.stringify(draft) || !!secret)
  async function test() {
    setBusy("test")
    try {
      await api(endpoint + "/test", { method: "POST" })
      showToast({ status: "success", title: label("tested") })
    } catch (e) {
      showToast({ status: "error", title: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }
  async function save() {
    if (!editing || busy || !dirty) return
    setBusy("save")
    setError("")
    try {
      await api(endpoint, {
        method: "PUT",
        body: JSON.stringify({
          revision: editing.revision,
          destination: draft,
          secret,
        }),
      })
      close()
      setSaved(null)
      onChanged()
      showToast({ status: "success", title: label("saved") })
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        close()
        onChanged()
        showToast({ status: "error", title: e.message })
        return
      }
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  function field(k: keyof typeof names, hint?: string) {
    const isUrl =
      k === "endpoint" || k === "download_base" || k === "download_root"
    return (
      <Field className={isUrl ? "sm:col-span-2" : ""}>
        <FieldLabel htmlFor={"oss-" + k}>{label(names[k])}</FieldLabel>
        <ValidatedControl>
          <Input
            id={"oss-" + k}
            aria-describedby={hint ? "oss-" + k + "-hint" : undefined}
            type={isUrl ? "url" : "text"}
            autoComplete="off"
            required={k === "endpoint" || k === "bucket" || k === "access_key"}
            disabled={!!busy}
            value={draft[k] ?? ""}
            onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
          />
        </ValidatedControl>
        {hint && (
          <FieldDescription id={"oss-" + k + "-hint"}>
            {label(hint)}
          </FieldDescription>
        )}
      </Field>
    )
  }
  return (
    <>
      <SettingsActionRow
        label={<span id="object-storage">{label("storage")}</span>}
      >
        <span className="break-all text-muted-foreground">
          {!saved
            ? error
              ? null
              : label("loading")
            : saved.destination.kind === "oss"
              ? saved.destination.bucket || saved.destination.endpoint
              : t("pages.otherSettings.email.notConfigured")}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || !saved || !!busy}
          onClick={() => {
            if (saved) {
              setDraft(
                saved.destination.kind === "oss"
                  ? saved.destination
                  : { kind: "oss" }
              )
              setSecret("")
              setError("")
              setEditing(saved)
            }
          }}
        >
          {label("configure")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          loading={busy === "test"}
          disabled={
            disabled ||
            saved?.destination.kind !== "oss" ||
            !saved.has_secret ||
            !!busy
          }
          onClick={test}
        >
          {label("test")}
        </Button>
      </SettingsActionRow>
      {!editing && error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(v) => {
          if (!v && !busy) close()
        }}
      >
        <DialogContent
          data-form-layout=""
          className="sm:max-w-2xl"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <DialogHeader>
              <DialogTitle>{label("storage")}</DialogTitle>
              <DialogDescription>{label("storageHint")}</DialogDescription>
            </DialogHeader>
            <DialogFormBody className="grid sm:grid-cols-2">
              {field("endpoint", "addressHint")}
              {field("bucket")}
              {field("prefix")}
              {field("access_key")}
              <Field>
                <FieldLabel htmlFor="oss-secret">{label("secret")}</FieldLabel>
                <ValidatedControl>
                  <Input
                    id="oss-secret"
                    aria-describedby="oss-secret-hint"
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    disabled={!!busy}
                    required={
                      !editing?.has_secret ||
                      JSON.stringify(draft) !==
                        JSON.stringify(editing.destination)
                    }
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </ValidatedControl>
                <FieldDescription id="oss-secret-hint">
                  {label("secretHint")}
                </FieldDescription>
              </Field>
              <FieldDisclosure
                title={label("advanced")}
                className="sm:col-span-2"
                defaultOpen={
                  !!editing?.destination.download_root ||
                  !!editing?.destination.download_base ||
                  !!editing?.destination.region
                }
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  {field("region")}
                  {editing?.destination.download_root
                    ? field("download_root", "legacyRootHint")
                    : field("download_base", "downloadBaseHint")}
                </div>
              </FieldDisclosure>
            </DialogFormBody>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={!!busy}
                onClick={close}
              >
                {label("cancel")}
              </Button>
              <Button
                type="submit"
                loading={busy === "save"}
                disabled={!!busy || !dirty}
              >
                {label("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

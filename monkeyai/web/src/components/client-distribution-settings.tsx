import { useEffect, useState } from "react"
import { UploadIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { ObjectStorageSettings } from "@/components/object-storage-settings"
import { ResourceImportDialog } from "@/components/resource-import-dialog"
import { SettingsGroup, SettingsActionRow } from "@/components/settings-group"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api, ApiError } from "@/lib/api"
import {
  clientPlatform,
  distributionBase,
  type ClientPreview,
} from "@/lib/client-distribution"
import { TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"

type Storage = ClientPreview["destination"]
type Source = "online" | Storage | "unknown"
type Release = {
  id: string
  version: string
  created_at: string
  storage_kind: Storage | "unknown"
  targets: string[]
}
type State = {
  mode: "online" | "offline"
  revision: number
  active: string
  version: string
  storage_kind: Storage
  releases?: Release[]
}
type Pending =
  | { action: "rollback" | "delete"; release: Release }
  | { action: "resetStorage" }

const sources = ["online", "instance", "oss"] as const

export function ClientDistributionSettings() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const l = (key: string) => t("distributionUi." + key)
  const [state, setState] = useState<State | null>(null)
  const [draft, setDraft] = useState<Source | null>(() =>
    window.location.hash === "#object-storage" ? "oss" : null
  )
  const [reload, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [importing, setImporting] = useState<Storage | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [selectedRelease, setSelectedRelease] = useState<string | null>(null)
  const [limit, setLimit] = useState(5)
  const releases = state?.releases ?? []
  const active = releases.find((item) => item.id === state?.active)
  // 已发布包的存储位置与下一次发布使用的默认存储可以不同。
  const current =
    state?.mode === "offline" ? (active?.storage_kind ?? "unknown") : "online"
  const source = draft ?? current
  const changed = source !== current
  const candidates = releases.filter((item) => item.storage_kind === source)
  const chooseVersion =
    changed &&
    source !== "online" &&
    (source === "unknown" || active?.storage_kind === "unknown")
  const target = chooseVersion
    ? candidates.find((item) => item.id === selectedRelease)
    : active?.storage_kind === source
      ? active
      : candidates[0]
  const needsStorage = source === "oss" && state?.storage_kind !== "oss"
  const needsPackage = source !== "online" && candidates.length === 0
  const modeLocked = needsStorage || (source !== "online" && !target)
  const reloadState = () => {
    setError("")
    setSelectedRelease(null)
    setState(null)
    refresh((n) => n + 1)
  }

  useEffect(() => {
    if (window.location.hash === "#distribution")
      document.getElementById("distribution")?.scrollIntoView({ block: "start" })
    const c = new AbortController()
    void api<State>(distributionBase + "/", { signal: c.signal })
      .then((s) => {
        if (!c.signal.aborted) setState(s)
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
    return () => c.abort()
  }, [reload])

  async function change(command: Pending | "mode") {
    if (!state || busy || (command === "mode" && modeLocked)) return
    setBusy(true)
    const revision = state.revision
    try {
      if (command === "mode") {
        await api(distributionBase + "/mode", {
          method: "PATCH",
          body: JSON.stringify({
            mode: source === "online" ? "online" : "offline",
            target: target?.id,
            revision,
          }),
        })
      } else if (command.action === "resetStorage") {
        await api("/api/admin/v1/settings/object-storage", {
          method: "PUT",
          body: JSON.stringify({ revision, destination: { kind: "instance" } }),
        })
      } else if (command.action === "rollback") {
        await api(distributionBase + "/rollback", {
          method: "POST",
          body: JSON.stringify({ target: command.release.id, revision }),
        })
      } else {
        await api(
          distributionBase +
            "/releases/" +
            encodeURIComponent(command.release.id) +
            "?revision=" +
            revision,
          { method: "DELETE" }
        )
      }
      showToast({
        status: "success",
        title: l(
          command === "mode" || command.action === "resetStorage"
            ? "saved"
            : command.action === "rollback"
              ? "rolledBack"
              : "deleted"
        ),
      })
      setDraft(null)
      reloadState()
    } catch (e) {
      showToast({ status: "error", title: (e as Error).message })
      if (e instanceof ApiError && e.status === 412) {
        setDraft(null)
        reloadState()
      }
    } finally {
      setBusy(false)
      setPending(null)
    }
  }

  return (
    <SettingsGroup
      id="client-distribution"
      className="[&>header>div:last-child]:shrink-0 [&>header]:flex-nowrap"
      title={l("title")}
      description={l("sourceHint")}
      actions={
        <Button
          size="sm"
          variant="secondary"
          disabled={!state || busy || needsStorage || source === "unknown"}
          onClick={() => setImporting(source === "oss" ? "oss" : "instance")}
        >
          <UploadIcon data-icon="inline-start" />
          {l("importPackage")}
        </Button>
      }
    >
      {state && (
        <>
          <SettingsActionRow
            label={<label htmlFor="dist-mode">{l("mode")}</label>}
          >
            <Select
              value={source}
              disabled={busy}
              onValueChange={(v) => {
                setSelectedRelease(null)
                if (v === current) setDraft(null)
                else if (
                  v === "online" ||
                  v === "instance" ||
                  v === "oss" ||
                  v === "unknown"
                )
                  setDraft(v)
              }}
            >
              <SelectTrigger id="dist-mode" size="sm" >
                <SelectValue>{l(source)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(current === "unknown" ||
                  (current === "online" &&
                    releases.some((r) => r.storage_kind === "unknown"))) && (
                  <SelectItem value="unknown">{l("unknown")}</SelectItem>
                )}
                {sources.map((v) => (
                  <SelectItem key={v} value={v}>
                    {l(v)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {changed && (
              <Button
                size="sm"
                disabled={busy || modeLocked}
                onClick={() => void change("mode")}
              >
                {l("save")}
              </Button>
            )}
          </SettingsActionRow>
          <SettingsActionRow label={l("defaultStorage")}>
            <span>{l(state.storage_kind)}</span>
            {state.storage_kind === "oss" && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setPending({ action: "resetStorage" })}
              >
                {l("resetStorage")}
              </Button>
            )}
          </SettingsActionRow>
          {source === "oss" && (
            <ObjectStorageSettings disabled={busy} onChanged={reloadState} />
          )}
          {chooseVersion && !needsStorage && candidates.length > 0 && (
            <SettingsActionRow label={l("selectVersion")}>
              <Select
                value={target?.id ?? null}
                disabled={busy}
                onValueChange={setSelectedRelease}
              >
                <SelectTrigger aria-label={l("selectVersion")} size="sm">
                  <SelectValue placeholder={l("selectVersion")}>
                    {target?.version}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((release) => (
                    <SelectItem key={release.id} value={release.id}>
                      {release.version} ·{" "}
                      {new Date(release.created_at).toLocaleString(
                        i18n.language,
                        TABLE_DATE_TIME_OPTIONS
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsActionRow>
          )}
          {(source !== "online" || releases.length > 0) && (
            <>
              <SettingsActionRow
                label={l(state.mode === "online" ? "standby" : "current")}
              >
                <span className="break-all text-muted-foreground">
                  {state.version || l("none")}
                </span>
              </SettingsActionRow>
              {changed && !needsStorage && (needsPackage || target) && (
                <p
                  role="status"
                  className="py-2.5 text-xs text-muted-foreground"
                >
                  {needsPackage
                    ? l("importFirst")
                    : t("distributionUi.switchTo", {
                        version: target?.version,
                      })}
                </p>
              )}
              <div className="py-3">
                <h3 className="font-medium">{l("history")}</h3>
                <div className="ps-4">
                  {releases.length === 0 ? (
                    <p className="pt-2 text-xs text-muted-foreground">
                      {l("empty")}
                    </p>
                  ) : (
                    <ItemGroup>
                      {releases.slice(0, limit).map((release) => (
                        <Item key={release.id}>
                          <ItemContent className="min-w-[min(15rem,100%)]">
                            <ItemTitle className="max-w-full flex-wrap break-all">
                              <bdi>{release.version}</bdi>
                              {release.id === state.active && (
                                <Badge variant="secondary">
                                  {l(
                                    state.mode === "online"
                                      ? "standby"
                                      : "active"
                                  )}
                                </Badge>
                              )}
                            </ItemTitle>
                            <ItemDescription className="line-clamp-none text-xs [overflow-wrap:anywhere]">
                              <time dateTime={release.created_at}>
                                {new Date(release.created_at).toLocaleString(
                                  i18n.language,
                                  TABLE_DATE_TIME_OPTIONS
                                )}
                              </time>
                              {" · "}
                              {l(release.storage_kind)}
                              {" · "}
                              <bdi>
                                {release.targets
                                  .map(clientPlatform)
                                  .join(" · ")}
                              </bdi>
                            </ItemDescription>
                          </ItemContent>
                          {release.id !== state.active && (
                            <ItemActions>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy || changed}
                                onClick={() =>
                                  setPending({ action: "rollback", release })
                                }
                              >
                                {l("rollback")}
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive"
                                disabled={busy || changed}
                                onClick={() =>
                                  setPending({ action: "delete", release })
                                }
                              >
                                {l("delete")}
                              </Button>
                            </ItemActions>
                          )}
                        </Item>
                      ))}
                    </ItemGroup>
                  )}
                  {releases.length > limit && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setLimit(limit + 5)}
                    >
                      {t("common.more")}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
      {!state && !error && (
        <p role="status" className="py-3">
          {l("loading")}
        </p>
      )}
      {error && (
        <SettingsActionRow
          label={
            <span role="alert" className="text-destructive">
              {error}
            </span>
          }
        >
          <Button variant="secondary" size="sm" onClick={reloadState}>
            {t("statistics.retry")}
          </Button>
        </SettingsActionRow>
      )}
      {importing && (
        <ResourceImportDialog
          initialUpload={null}
          clientDestination={importing}
          onClose={() => setImporting(null)}
          onChanged={reloadState}
          onImported={(notice = "published") => {
            setImporting(null)
            showToast({ status: "success", title: l(notice) })
            reloadState()
          }}
        />
      )}
      <AlertDialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open && !busy) setPending(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending && l(pending.action)}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogDescription>
            {pending?.action === "resetStorage"
              ? l("resetStorageConfirm")
              : pending &&
                t(
                  pending.action === "delete"
                    ? "distributionUi.deleteConfirm"
                    : "distributionUi.rollbackConfirm",
                  {
                    version: pending.release.version,
                    source: l(pending.release.storage_kind),
                  }
                )}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{l("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              loading={busy}
              disabled={busy}
              variant={
                pending?.action === "rollback" ? "default" : "destructive"
              }
              onClick={() => pending && void change(pending)}
            >
              {pending && l(pending.action)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsGroup>
  )
}

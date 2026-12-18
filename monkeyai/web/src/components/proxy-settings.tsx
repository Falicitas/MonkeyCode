import { DialogFormBody, ValidatedControl } from "@/components/form-dialog"
import { useEffect, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import {
  DotIcon,
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react"

import { Checkbox } from "@/components/ui/checkbox"
import { Button } from "@/components/ui/button"
import { SettingsGroup } from "@/components/settings-group"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api } from "@/lib/api"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { loadProxies, type SystemProxy } from "@/lib/proxy-settings"

type Setting = { value: { proxies: SystemProxy[] } }

export function SystemProxySelect({
  id,
  selected,
  proxies,
}: {
  id: string
  selected: string
  proxies: SystemProxy[]
}) {
  const { t } = useTranslation()
  const options = [
    {
      value: "__direct__",
      label: t("pages.otherSettings.proxies.direct", {
        defaultValue: "不使用代理",
      }),
    },
    ...proxies.map(({ id, name }) => ({ value: id, label: name })),
  ]
  if (selected && !options.some(({ value }) => value === selected))
    options.push({ value: selected, label: selected })
  return (
    <Select
      key={selected}
      name="proxyId"
      defaultValue={selected || "__direct__"}
      items={options}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            label={option.label}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ProxySettings() {
  const { t } = useTranslation()
  const [proxies, setProxies] = useState<SystemProxy[]>([])
  const [editing, setEditing] = useState<SystemProxy | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<UiMessage>("")

  useEffect(() => {
    void loadProxies()
      .then((items) => {
        setProxies(items)
        setLoaded(true)
      })
      .catch((reason: Error) =>
        setError(uiError(reason, "webUi.requestFailed"))
      )
  }, [])

  const persist = async (items: SystemProxy[]) => {
    setSaving(true)
    setError("")
    try {
      const saved = await api<Setting>("/api/admin/v1/settings/proxies", {
        method: "PUT",
        body: JSON.stringify({ schema_version: 1, value: { proxies: items } }),
      })
      setProxies(saved.value.proxies)
      setEditing(null)
    } catch (reason) {
      setError(uiError(reason, "webUi.requestFailed"))
    } finally {
      setSaving(false)
    }
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editing) return
    const data = new FormData(event.currentTarget)
    const item: SystemProxy = {
      id: editing.id,
      name: String(data.get("name") ?? "").trim(),
      url: String(data.get("url") ?? "").trim(),
      username: String(data.get("username") ?? "").trim(),
      password: String(data.get("password") ?? ""),
      restricts_video_egress: data.has("restricts_video_egress"),
    }
    const items = editing.id
      ? proxies.map((proxy) => (proxy.id === item.id ? item : proxy))
      : [...proxies, item]
    void persist(items)
  }

  return (
    <SettingsGroup
      title={t("pages.otherSettings.proxies.title")}
      description={t("pages.otherSettings.proxies.description")}
      actions={
        <>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!loaded || saving}
            onClick={() => {
              setEditing({ id: "", name: "", url: "" })
              setError("")
            }}
          >
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {t("pages.otherSettings.proxies.add")}
          </Button>
          <Dialog
            open={editing !== null}
            onOpenChange={(open) => {
              if (!open && !saving) setEditing(null)
            }}
          >
            <DialogContent data-form-layout="">
              <DialogHeader>
                <DialogTitle>
                  {editing?.id
                    ? t("pages.otherSettings.proxies.edit")
                    : t("pages.otherSettings.proxies.add")}
                </DialogTitle>
              </DialogHeader>
              {editing && (
                <form key={editing.id || "new"} onSubmit={submit}>
                  <DialogFormBody>
                    <Field>
                      <FieldLabel htmlFor="system-proxy-name">
                        {t("pages.otherSettings.proxies.name")}
                      </FieldLabel>
                      <ValidatedControl>
                        <Input
                          id="system-proxy-name"
                          name="name"
                          defaultValue={editing.name}
                          required
                        />
                      </ValidatedControl>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="system-proxy-url">
                        {t("pages.otherSettings.proxies.url")}
                      </FieldLabel>
                      <ValidatedControl>
                        <Input
                          id="system-proxy-url"
                          name="url"
                          placeholder="http://host:port, https://host:port, socks5://host:port"
                          defaultValue={editing.url}
                          required
                        />
                      </ValidatedControl>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="system-proxy-username">
                        {t("pages.otherSettings.proxies.username")}
                      </FieldLabel>
                      <Input
                        id="system-proxy-username"
                        name="username"
                        defaultValue={editing.username}
                        autoComplete="off"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="system-proxy-password">
                        {t(
                          editing.id
                            ? "pages.otherSettings.proxies.password"
                            : "pages.otherSettings.proxies.newPassword"
                        )}
                      </FieldLabel>
                      <ValidatedControl>
                        <Input
                          id="system-proxy-password"
                          name="password"
                          type="password"
                          autoComplete="new-password"
                        />
                      </ValidatedControl>
                    </Field>
                    <FieldLabel htmlFor="system-proxy-egress">
                      <Checkbox
                        id="system-proxy-egress"
                        name="restricts_video_egress"
                        defaultChecked={editing.restricts_video_egress === true}
                      />
                      {t("pages.otherSettings.proxies.restrictsVideoEgress")}
                    </FieldLabel>
                  </DialogFormBody>
                  {error && (
                    <p role="alert" className="text-destructive">
                      {translateMessage(t, error)}
                    </p>
                  )}
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={saving}
                      onClick={() => setEditing(null)}
                    >
                      {t("pages.otherSettings.proxies.cancel")}
                    </Button>
                    <Button type="submit" loading={saving} disabled={saving}>
                      {t("pages.otherSettings.proxies.save")}
                    </Button>
                  </DialogFooter>
                </form>
              )}
            </DialogContent>
          </Dialog>
        </>
      }
    >
      {!error && proxies.length === 0 && (
        <p role="status" className="py-4 text-sm text-muted-foreground">
          {t(
            loaded
              ? "pages.otherSettings.proxies.empty"
              : "environmentAdmin.loading"
          )}
        </p>
      )}
      {proxies.map((item) => (
        <div
          key={item.id}
          className="flex items-center justify-between gap-2"
        >
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate">{item.name}</span>
            <DotIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{item.url}</span>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={saving}
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${t("common.more")} · ${item.name}`}
                />
              }
            >
              <EllipsisIcon aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => {
                  setEditing(item)
                  setError("")
                }}
              >
                <PencilIcon aria-hidden="true" />
                {t("pages.otherSettings.proxies.editAction")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => {
                  if (
                    window.confirm(
                      t("pages.otherSettings.proxies.confirmDelete")
                    )
                  ) {
                    void persist(
                      proxies.filter((proxy) => proxy.id !== item.id)
                    )
                  }
                }}
              >
                <Trash2Icon aria-hidden="true" />
                {t("pages.otherSettings.proxies.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ))}
      {!editing && error && (
        <p role="alert" className="text-destructive">
          {translateMessage(t, error)}
        </p>
      )}
    </SettingsGroup>
  )
}

import {
  DialogFormBody,
  FieldDisclosure,
  ValidatedControl,
} from "@/components/form-dialog"
import { useState, type ReactNode } from "react"
import {
  EllipsisIcon,
  PencilIcon,
  PowerOffIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
import { LoginMethodIcon } from "@/components/login-method-icon"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api } from "@/lib/api"
import { requestErrorToast } from "@/lib/request-error-toast"
import { translateMessage } from "@/lib/ui-message"
import {
  directoryEndpoint,
  directoryDefaults as defaults,
  type useDirectoryConnection,
} from "@/hooks/use-directory-connection"

const templates = {
  openldap: {
    login_attribute: defaults.login_attribute,
    id_attribute: defaults.id_attribute,
    filter: defaults.filter,
  },
  ad: {
    login_attribute: "sAMAccountName",
    id_attribute: "objectGUID",
    filter:
      "(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))",
  },
}
const providers = [
  { value: "openldap", label: "OpenLDAP" },
  { value: "ad", label: "Active Directory" },
]
type Entry = { subject: string; name: string; email: string }
type Match = {
  entry: Entry
  member_id: string
  member_name: string
  member_role: string
  member_email: string
}
function revealResult(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: "nearest" })
}

const ns = "pages.otherSettings.ldap."
const oauth = "pages.otherSettings.oauth."
const post = <T,>(action: string, body: unknown) =>
  api<T>(directoryEndpoint + "/" + action, {
    method: "POST",
    body: JSON.stringify(body),
  })

type DirectoryConnection = ReturnType<typeof useDirectoryConnection>

export function DirectoryConfigForm({
  directory,
  onSaved,
  children,
}: {
  directory: DirectoryConnection
  onSaved: () => void
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const { state, busy, setBusy, refresh, canAdd } = directory
  const [cfg, setCfg] = useState(state && !canAdd ? state.config : defaults),
    [password, setPassword] = useState(""),
    [sample, setSample] = useState(""),
    [replace, setReplace] = useState(false),
    [tested, setTested] = useState<Entry | null>(null)
  const ldap = cfg.url.toLowerCase().startsWith("ldap://")
  const startTLS = ldap && cfg.start_tls
  const plaintext = ldap && !startTLS

  async function submit(action: "test" | "save") {
    if (!state || busy) return
    setBusy(true)
    try {
      const revision = state.revision
      const config = {
        ...cfg,
        start_tls: startTLS,
        ca: plaintext ? "" : cfg.ca,
      }
      const body = { revision, config, password, sample, replace }
      if (action === "test") {
        setTested(null)
        setTested(await post<Entry>(action, body))
        return
      }
      await post(action, body)
      showToast({ status: "success", title: t(ns + "saved") })
      onSaved()
      refresh()
    } catch (reason) {
      showToast(requestErrorToast(reason))
    } finally {
      setBusy(false)
    }
  }

  if (!state) return null
  const field = (
    key:
      | "url"
      | "base"
      | "bind_dn"
      | "login_attribute"
      | "id_attribute"
      | "name_attribute"
      | "email_attribute"
      | "filter",
    label: string,
    placeholder?: string
  ) => (
    <Field key={key}>
      <FieldLabel htmlFor={"ldap-" + key}>{label}</FieldLabel>
      <ValidatedControl>
        <Input
          id={"ldap-" + key}
          value={cfg[key]}
          placeholder={placeholder}
          required
          onChange={(e) => {
            setCfg({ ...cfg, [key]: e.target.value })
            setTested(null)
          }}
        />
      </ValidatedControl>
    </Field>
  )
  const cancel = (
    <DialogClose
      render={<Button type="button" variant="outline" disabled={busy} />}
    >
      {t(oauth + "cancel")}
    </DialogClose>
  )
  return (
    <form
      className="flex min-h-0 min-w-0 flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault()
        void submit("save")
      }}
    >
      <DialogFormBody>
        <FieldSet disabled={busy}>
          <FieldGroup className={children ? "grid sm:grid-cols-2" : undefined}>
            {children}
            <Field>
              <FieldLabel htmlFor="ldap-template">
                {t(ns + "template")}
              </FieldLabel>
              <Select
                items={providers}
                value={
                  cfg.id_attribute.toLowerCase() === "objectguid"
                    ? "ad"
                    : "openldap"
                }
                disabled={busy}
                onValueChange={(v) => {
                  if (v === "ad" || v === "openldap") {
                    setCfg({ ...cfg, ...templates[v] })
                    setTested(null)
                  }
                }}
              >
                <SelectTrigger id="ldap-template">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          {field("url", t(ns + "url"), "ldaps://ldap.example.org:636")}
          {ldap && (
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="ldap-starttls">StartTLS</FieldLabel>
                {plaintext && (
                  <FieldDescription id="ldap-plaintext-hint">
                    {t(ns + "plaintextHint")}
                  </FieldDescription>
                )}
              </FieldContent>
              <Switch
                id="ldap-starttls"
                aria-describedby={plaintext ? "ldap-plaintext-hint" : undefined}
                disabled={busy}
                checked={startTLS}
                onCheckedChange={(v) => {
                  setCfg({ ...cfg, start_tls: v })
                  setTested(null)
                }}
              />
            </Field>
          )}
          {field("base", "Base DN", "ou=people,dc=example,dc=org")}
          <FieldGroup className="grid sm:grid-cols-2">
            {field("bind_dn", "Bind DN", "cn=readonly,dc=example,dc=org")}
            <Field>
              <FieldLabel htmlFor="ldap-secret">
                {t(ns + "password")}
              </FieldLabel>
              <ValidatedControl>
                <Input
                  id="ldap-secret"
                  type="password"
                  autoComplete="new-password"
                  required={
                    canAdd || replace || !!state.config.start_tls !== startTLS
                  }
                  placeholder={
                    !canAdd ? t(oauth + "secretUpdatePlaceholder") : undefined
                  }
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    setTested(null)
                  }}
                />
              </ValidatedControl>
            </Field>
          </FieldGroup>
          {!plaintext && (
            <Field>
              <FieldLabel htmlFor="ldap-ca">{t(ns + "ca")}</FieldLabel>
              <Textarea
                id="ldap-ca"
                dir="ltr"
                className="h-28 min-w-0 resize-none overflow-y-auto font-mono [field-sizing:fixed]"
                spellCheck={false}
                aria-describedby="ldap-ca-hint"
                value={cfg.ca}
                onChange={(e) => {
                  setCfg({ ...cfg, ca: e.target.value })
                  setTested(null)
                }}
              />
              <FieldDescription id="ldap-ca-hint">
                {t(ns + "caHint")}
              </FieldDescription>
            </Field>
          )}
          <FieldDisclosure title={t(ns + "attributes")} defaultOpen={!canAdd}>
            <FieldGroup className="grid sm:grid-cols-2">
              {field("login_attribute", t(oauth + "usernameField"))}
              {field("id_attribute", t(oauth + "idField"))}
              {field("name_attribute", t(ns + "nameField"))}
              {field("email_attribute", t(oauth + "emailField"))}
            </FieldGroup>
            {field("filter", t(ns + "filter"))}
          </FieldDisclosure>
        </FieldSet>
        <FieldSet disabled={busy}>
          <FieldLegend>{t(ns + "loginPolicy")}</FieldLegend>
          <Field>
            <FieldLabel htmlFor="ldap-sample">{t(ns + "sample")}</FieldLabel>
            <ValidatedControl>
              <Input
                id="ldap-sample"
                required
                value={sample}
                onChange={(e) => {
                  setSample(e.target.value)
                  setTested(null)
                }}
              />
            </ValidatedControl>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="ldap-auto">
                {t("pages.otherSettings.loginMethods.autoRegisterMissingUsers")}
              </FieldLabel>
              <FieldDescription id="ldap-auto-hint">
                {t(ns + "autoHint")}
              </FieldDescription>
            </FieldContent>
            <Switch
              id="ldap-auto"
              aria-describedby="ldap-auto-hint"
              disabled={busy}
              checked={cfg.auto_register}
              onCheckedChange={(v) => setCfg({ ...cfg, auto_register: v })}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="ldap-auto-bind">
                {t(ns + "autoBind")}
              </FieldLabel>
              <FieldDescription id="ldap-auto-bind-hint">
                {t(ns + "autoBindHint")}
              </FieldDescription>
            </FieldContent>
            <Switch
              id="ldap-auto-bind"
              aria-describedby="ldap-auto-bind-hint"
              disabled={busy}
              checked={cfg.auto_bind_by_email ?? false}
              onCheckedChange={(v) => {
                setCfg({ ...cfg, auto_bind_by_email: v })
                setTested(null)
              }}
            />
          </Field>
          {!state.enabled && !canAdd && (
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="ldap-replace">
                  {t(ns + "replace")}
                </FieldLabel>
              </FieldContent>
              <Switch
                id="ldap-replace"
                disabled={busy}
                checked={replace}
                onCheckedChange={(v) => {
                  setReplace(v)
                  setTested(null)
                }}
              />
            </Field>
          )}
        </FieldSet>
        {tested && (
          <Alert ref={revealResult} role="status">
            <AlertTitle>{t(ns + "tested")}</AlertTitle>
            <AlertDescription className="break-all">
              {[tested.name, tested.email, tested.subject].join(" · ")}
            </AlertDescription>
          </Alert>
        )}
      </DialogFormBody>
      <DialogFooter className="shrink-0 sm:flex-wrap">
        {cancel}
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={(e) => {
            if (e.currentTarget.form?.reportValidity()) void submit("test")
          }}
        >
          {t(ns + "test")}
        </Button>
        <Button type="submit" disabled={busy}>
          {t(ns + "save")}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function DirectorySettings({
  directory,
}: {
  directory: DirectoryConnection
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const { state, error, refresh, canAdd, busy, setBusy } = directory
  const [panel, setPanel] = useState<
    "config" | "bind" | "disable" | "delete" | null
  >(null)
  const [email, setEmail] = useState(""),
    [login, setLogin] = useState(""),
    [match, setMatch] = useState<Match | null>(null)
  function open(next: typeof panel) {
    if (busy) return
    setPanel(next)
    setMatch(null)
    setEmail("")
    setLogin("")
  }
  async function submit(action: "disable" | "delete" | "lookup" | "bind") {
    if (!state || busy || (action === "bind" && !match)) return
    setBusy(true)
    try {
      const revision = state.revision
      if (action === "disable" || action === "delete") {
        await post(action, { revision })
      } else if (action === "lookup") {
        setMatch(null)
        setMatch(await post<Match>(action, { revision, email, login }))
        return
      } else
        await post(action, {
          revision,
          email,
          login,
          subject: match!.entry.subject,
          memberID: match!.member_id,
        })
      showToast({
        status: "success",
        title: t(
          ns + { disable: "disabled", delete: "deleted", bind: "bound" }[action]
        ),
      })
      setPanel(null)
      setMatch(null)
      refresh()
    } catch (reason) {
      if (action === "bind") setMatch(null)
      showToast(requestErrorToast(reason))
    } finally {
      setBusy(false)
    }
  }
  const cancel = (
    <DialogClose
      render={<Button type="button" variant="outline" disabled={busy} />}
    >
      {t(oauth + "cancel")}
    </DialogClose>
  )
  if (!state) {
    if (!error) return null
    return (
      <Alert variant="destructive">
        <AlertTitle>{t(ns + "title")}</AlertTitle>
        <AlertDescription>{translateMessage(t, error)}</AlertDescription>
        <Button type="button" size="sm" variant="outline" onClick={refresh}>
          {t("statistics.retry")}
        </Button>
      </Alert>
    )
  }

  if (canAdd) return null

  const confirmation = panel === "delete" ? "delete" : "disable"
  const configDialog = (
    <Dialog
      open={panel === "config"}
      onOpenChange={(v) => open(v ? "config" : null)}
    >
      <DialogContent data-form-layout="" className="sm:max-w-xl" showCloseButton={!busy}>
        <DialogHeader className="shrink-0 pe-8">
          <DialogTitle>{t(ns + "title")}</DialogTitle>
          <DialogDescription>{t(ns + "configHint")}</DialogDescription>
        </DialogHeader>
        <DirectoryConfigForm
          directory={directory}
          onSaved={() => setPanel(null)}
        />
      </DialogContent>
    </Dialog>
  )

  return (
    <Item id="directory" className="scroll-mt-16">
      <LoginMethodIcon provider="ldap" />
      <ItemContent className="min-w-0">
        <ItemTitle className="flex-wrap [overflow-wrap:anywhere]">
          {t(ns + "title")}
          <Badge variant={state.enabled ? "default" : "secondary"}>
            {t(oauth + (state.enabled ? "enabled" : "disabled"))}
          </Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-none text-xs">
          {t(ns + "description")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={busy}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="cursor-pointer"
                aria-label={`${t(ns + "title")} · ${t("common.more")}`}
              />
            }
          >
            <EllipsisIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-max max-w-[calc(100vw-2rem)]"
          >
            <DropdownMenuGroup>
              {state.enabled && (
                <DropdownMenuItem onClick={() => open("disable")}>
                  <PowerOffIcon />
                  {t(oauth + "disable")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => open("config")}>
                <PencilIcon />
                {t("environmentAdmin.configure")}
              </DropdownMenuItem>
              {state.enabled && (
                <DropdownMenuItem onClick={() => open("bind")}>
                  <UsersIcon />
                  {t(ns + "bind")}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                variant="destructive"
                onClick={() => open("delete")}
              >
                <Trash2Icon />
                {t(oauth + "delete")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {configDialog}
        {state.enabled && (
          <Dialog
            open={panel === "bind"}
            onOpenChange={(v) => open(v ? "bind" : null)}
          >
            <DialogContent showCloseButton={!busy} data-form-layout="">
              <form
                className="flex flex-col gap-6"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit("lookup")
                }}
              >
                <DialogHeader>
                  <DialogTitle>{t(ns + "bind")}</DialogTitle>
                  <DialogDescription>{t(ns + "bindHint")}</DialogDescription>
                </DialogHeader>
                <DialogFormBody>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="ldap-member">
                        {t(ns + "memberEmail")}
                      </FieldLabel>
                      <ValidatedControl>
                        <Input
                          id="ldap-member"
                          type="email"
                          required
                          disabled={busy}
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value)
                            setMatch(null)
                          }}
                        />
                      </ValidatedControl>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="ldap-login">
                        {t(ns + "login")}
                      </FieldLabel>
                      <ValidatedControl>
                        <Input
                          id="ldap-login"
                          required
                          disabled={busy}
                          value={login}
                          onChange={(e) => {
                            setLogin(e.target.value)
                            setMatch(null)
                          }}
                        />
                      </ValidatedControl>
                    </Field>
                  </FieldGroup>
                  {match && (
                    <Alert ref={revealResult} role="status">
                      <AlertTitle>{t(ns + "lookup")}</AlertTitle>
                      <AlertDescription className="break-all">
                        <p>
                          {t(ns + "memberEmail")}：{match.member_name} ·{" "}
                          {match.member_email} · {match.member_role}
                        </p>
                        <p>
                          LDAP：{match.entry.name} · {match.entry.email} ·{" "}
                          {match.entry.subject}
                        </p>
                      </AlertDescription>
                    </Alert>
                  )}
                </DialogFormBody>
                <DialogFooter>
                  {cancel}
                  {match ? (
                    <Button
                      key="confirm"
                      type="button"
                      disabled={busy}
                      onClick={() => void submit("bind")}
                    >
                      {t(ns + "confirmBind")}
                    </Button>
                  ) : (
                    <Button key="lookup" type="submit" disabled={busy}>
                      {t(ns + "lookup")}
                    </Button>
                  )}
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        )}
        <AlertDialog
          open={panel === "disable" || panel === "delete"}
          onOpenChange={(visible) => {
            if (!visible) open(null)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t(oauth + confirmation + "DialogTitle", {
                  name: t(ns + "title"),
                })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t(ns + confirmation + "Hint")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>
                {t(oauth + "cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                loading={busy}
                onClick={() => void submit(confirmation)}
              >
                {t(oauth + confirmation)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </ItemActions>
    </Item>
  )
}

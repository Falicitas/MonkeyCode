import {
  DialogFormBody,
  FieldDisclosure,
  ValidatedControl,
} from "@/components/form-dialog"
import { Dialog as BaseDialog } from "@base-ui/react/dialog"
import { useEffect, useState, type FormEvent } from "react"
import {
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  PowerOffIcon,
  RouteIcon,
  Trash2Icon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { LoginMethodIcon } from "@/components/login-method-icon"
import {
  SettingsPage,
  SettingsGroups,
  SettingsSection,
} from "@/components/settings-layout"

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
import { useAppToast } from "@/components/animated-toast-provider"
import { BrandingSettingsCard } from "@/components/branding-settings-card"
import { LocalizedMessage } from "@/components/localized-message"
import { DirectoryConfigForm, DirectorySettings } from "@/components/directory-settings"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { SettingsGroup } from "@/components/settings-group"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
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
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useDirectoryConnection } from "@/hooks/use-directory-connection"
import { SkillTagSettings } from "@/components/skill-tag-settings"
import { api } from "@/lib/api"
import { ProxySettings } from "@/components/proxy-settings"
import { ClientDistributionSettings } from "@/components/client-distribution-settings"
import { RegistrationDomainAllowlist } from "@/components/registration-domain-allowlist"
import { PaidLicenseCard } from "@/components/paid-license-card"
import { AboutCard } from "@/components/about-card"
import type { BrandLogoDraft } from "@/components/brand-logo-settings"
import { useBranding } from "@/hooks/use-branding"
import { useCapabilities } from "@/hooks/use-capabilities"

const OAUTH_PROVIDERS = [
  { value: "github", labelKey: "pages.otherSettings.oauth.providers.github" },
  { value: "google", labelKey: "pages.otherSettings.oauth.providers.google" },
  {
    value: "microsoft",
    labelKey: "pages.otherSettings.oauth.providers.microsoft",
  },
  { value: "gitlab", labelKey: "pages.otherSettings.oauth.providers.gitlab" },
  {
    value: "baizhiyun",
    labelKey: "pages.otherSettings.oauth.providers.baizhiyun",
  },
  { value: "oidc", labelKey: "pages.otherSettings.oauth.providers.oidc" },
] as const

const OIDC_FIELD_DEFAULTS = {
  idField: "sub",
  usernameField: "name",
  avatarField: "picture",
  emailField: "email",
} as const
const DEFAULT_OIDC_SCOPES = "openid profile email"

const ENCRYPTION_OPTIONS = [
  {
    value: "starttls",
    labelKey: "pages.otherSettings.email.encryptionOptions.starttls",
  },
  {
    value: "tls",
    labelKey: "pages.otherSettings.email.encryptionOptions.tls",
  },
  {
    value: "none",
    labelKey: "pages.otherSettings.email.encryptionOptions.none",
  },
] as const

type OAuthProvider = (typeof OAUTH_PROVIDERS)[number]["value"]
type LoginProvider = OAuthProvider | "ldap"
type Encryption = (typeof ENCRYPTION_OPTIONS)[number]["value"]

type OAuthConnection = {
  id: string
  provider: OAuthProvider
  name: string
  clientId: string
  clientSecret: string
  issuerUrl?: string
  idField?: string
  usernameField?: string
  avatarField?: string
  emailField?: string
  scopes?: string[]
  enabled: boolean
  autoRegistrationEnabled: boolean
}

type OAuthPendingAction = {
  connection: OAuthConnection
  action: "enable" | "disable" | "delete"
}

function readOidcField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

function readOAuthConnections(
  value: Record<string, unknown>
): OAuthConnection[] {
  const connections = Array.isArray(value.oauth_connections)
    ? value.oauth_connections
    : []
  return connections.map((item) => {
    const connection = item as Record<string, unknown>
    return {
      id: String(connection.id),
      provider: String(connection.provider) as OAuthProvider,
      name: String(connection.name),
      clientId: String(connection.client_id),
      clientSecret: String(connection.client_secret ?? ""),
      issuerUrl: connection.issuer_url
        ? String(connection.issuer_url)
        : undefined,
      ...(connection.provider === "oidc"
        ? {
            idField: readOidcField(connection.id_field),
            usernameField: readOidcField(connection.username_field),
            avatarField: readOidcField(connection.avatar_field),
            emailField: readOidcField(connection.email_field),
          }
        : {}),
      scopes: Array.isArray(connection.scopes)
        ? connection.scopes.map(String)
        : undefined,
      enabled: Boolean(connection.enabled),
      autoRegistrationEnabled: connection.auto_registration_enabled !== false,
    }
  })
}

type LoginMethodSettings = {
  passwordEnabled: boolean
  emailCodeEnabled: boolean
  emailCodeAutoRegistrationEnabled: boolean
}

type EmailSettings = {
  senderName: string
  senderEmail: string
  smtpHost: string
  smtpPort: string
  smtpUsername: string
  smtpPassword: string
  encryption: Encryption
}

const INITIAL_OAUTH_CONNECTIONS: OAuthConnection[] = []

const INITIAL_LOGIN_METHOD_SETTINGS: LoginMethodSettings = {
  passwordEnabled: true,
  emailCodeEnabled: false,
  emailCodeAutoRegistrationEnabled: false,
}

const INITIAL_EMAIL_SETTINGS: EmailSettings = {
  senderName: "Monkey AI",
  senderEmail: "",
  smtpHost: "",
  smtpPort: "587",
  smtpUsername: "",
  smtpPassword: "",
  encryption: "starttls",
}

function readEmailSettings(value: Record<string, unknown>): EmailSettings {
  return {
    senderName: String(value.sender_name ?? ""),
    senderEmail: String(value.sender_email ?? ""),
    smtpHost: String(value.smtp_host ?? ""),
    smtpPort: String(value.smtp_port ?? INITIAL_EMAIL_SETTINGS.smtpPort),
    smtpUsername: String(value.smtp_username ?? ""),
    smtpPassword: "",
    encryption: String(value.smtp_encryption ?? "starttls") as Encryption,
  }
}

export function OtherSettingsPage() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const { refreshBranding } = useBranding()
  const capabilities = useCapabilities()
  const [licenseImport] = useState(() => BaseDialog.createHandle())
  const directory = useDirectoryConnection()
  const canCustomizeBranding = capabilities?.allow_custom_branding === true
  const [teamName, setTeamName] = useState("Monkey AI")
  const [savedTeamName, setSavedTeamName] = useState("Monkey AI")
  const [toolName, setToolName] = useState("MonkeyAI")
  const [savedToolName, setSavedToolName] = useState("MonkeyAI")
  const [logoDraft, setLogoDraft] = useState<BrandLogoDraft>(null)
  const [brandSaving, setBrandSaving] = useState(false)
  const [oauthConnections, setOauthConnections] = useState(
    INITIAL_OAUTH_CONNECTIONS
  )
  const [oauthDialogOpen, setOauthDialogOpen] = useState(false)
  const [oauthCallbackDialogOpen, setOauthCallbackDialogOpen] = useState(false)
  const [oauthCallbackURL, setOauthCallbackURL] = useState(
    () => `${window.location.origin}/api/auth/v1/oauth/callback`
  )
  const [editingOauthID, setEditingOauthID] = useState<string | null>(null)
  const [loginProvider, setLoginProvider] = useState<LoginProvider>("github")
  const [oauthSaving, setOauthSaving] = useState(false)
  const [oauthPendingAction, setOauthPendingAction] =
    useState<OAuthPendingAction | null>(null)
  const [oauthActionSaving, setOauthActionSaving] = useState(false)
  const [loginMethodSettings, setLoginMethodSettings] = useState(
    INITIAL_LOGIN_METHOD_SETTINGS
  )
  const [loginMethodSaving, setLoginMethodSaving] = useState<
    keyof LoginMethodSettings | null
  >(null)
  const [emailSettings, setEmailSettings] = useState(INITIAL_EMAIL_SETTINGS)
  const [savedEmailSettings, setSavedEmailSettings] =
    useState<EmailSettings | null>(null)
  const [registrationDomains, setRegistrationDomains] = useState<string[]>([])
  const [emailDialogOpen, setEmailDialogOpen] = useState(false)
  const [emailRemovalOpen, setEmailRemovalOpen] = useState(false)
  const [autoRegistrationPending, setAutoRegistrationPending] =
    useState<OAuthConnection | null>(null)
  const [autoRegistrationSaving, setAutoRegistrationSaving] = useState(false)
  const [passwordPendingValue, setPasswordPendingValue] = useState<
    boolean | null
  >(null)
  const [testSending, setTestSending] = useState(false)
  const [emailSaving, setEmailSaving] = useState(false)
  const brandInfoDirty =
    teamName !== savedTeamName ||
    toolName !== savedToolName ||
    logoDraft !== null
  const emailSettingsDirty =
    JSON.stringify(emailSettings) !==
    JSON.stringify(savedEmailSettings ?? INITIAL_EMAIL_SETTINGS)
  const emailConfigured = savedEmailSettings !== null
  const emailCodeActive = emailConfigured && loginMethodSettings.emailCodeEnabled
  const emailCodeLocked = !emailConfigured && !loginMethodSettings.emailCodeEnabled
  const editingOauthConnection = editingOauthID
    ? oauthConnections.find((connection) => connection.id === editingOauthID)
    : undefined

  useEffect(() => {
    const controller = new AbortController()
    api<{ issuer: string }>("/.well-known/oauth-authorization-server", {
      signal: controller.signal,
    })
      .then(({ issuer }) => {
        const publicURL = issuer.replace(/\/+$/, "")
        if (publicURL) {
          setOauthCallbackURL(`${publicURL}/api/auth/v1/oauth/callback`)
        }
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    api<{
      settings: Array<{
        key: string
        value: Record<string, unknown>
      }>
    }>("/api/admin/v1/settings")
      .then(({ settings }) => {
        const email = settings.find((setting) => setting.key === "email")
        setSavedEmailSettings(email ? readEmailSettings(email.value ?? {}) : null)
        for (const setting of settings) {
          if (setting.key === "branding") {
            const workspaceName = String(
              setting.value.workspace_name ?? "Monkey AI"
            )
            const productName = String(setting.value.product_name ?? "MonkeyAI")
            setTeamName(workspaceName)
            setSavedTeamName(workspaceName)
            setToolName(productName)
            setSavedToolName(productName)
          }
          if (setting.key === "authentication") {
            const domains = setting.value.email_code_auto_registration_domains
            setRegistrationDomains(
              Array.isArray(domains)
                ? domains.filter((d): d is string => typeof d === "string")
                : []
            )
            setOauthConnections(readOAuthConnections(setting.value))
            setLoginMethodSettings({
              passwordEnabled:
                typeof setting.value.password_enabled === "boolean"
                  ? setting.value.password_enabled
                  : INITIAL_LOGIN_METHOD_SETTINGS.passwordEnabled,
              emailCodeEnabled:
                typeof setting.value.email_code_enabled === "boolean"
                  ? setting.value.email_code_enabled
                  : INITIAL_LOGIN_METHOD_SETTINGS.emailCodeEnabled,
              emailCodeAutoRegistrationEnabled:
                typeof setting.value.email_code_auto_registration_enabled ===
                "boolean"
                  ? setting.value.email_code_auto_registration_enabled
                  : INITIAL_LOGIN_METHOD_SETTINGS.emailCodeAutoRegistrationEnabled,
            })
          }
        }
      })
      .catch((reason: Error) =>
        showToast({ status: "error", title: reason.message })
      )
  }, [showToast])

  const saveSetting = async (key: string, value: Record<string, unknown>) => {
    try {
      return await api<{ value: Record<string, unknown> }>(
        `/api/admin/v1/settings/${key}`,
        {
          method: "PUT",
          body: JSON.stringify({ value, schema_version: 1 }),
        }
      )
    } catch (reason) {
      showToast({ status: "error", title: (reason as Error).message })
      return false
    }
  }

  const saveAuthentication = async (
    connections: (Omit<OAuthConnection, "id"> & { id?: string })[],
    loginMethods = loginMethodSettings
  ) => {
    const saved = await saveSetting("authentication", {
      password_enabled: loginMethods.passwordEnabled,
      email_code_enabled: loginMethods.emailCodeEnabled,
      email_code_auto_registration_enabled:
        loginMethods.emailCodeAutoRegistrationEnabled,
      oauth_connections: connections.map((connection) => ({
        id: connection.id,
        provider: connection.provider,
        name: connection.name,
        client_id: connection.clientId,
        client_secret: connection.clientSecret,
        issuer_url: connection.issuerUrl ?? null,
        ...(connection.provider === "oidc"
          ? {
              ...(connection.idField?.trim()
                ? { id_field: connection.idField }
                : {}),
              ...(connection.usernameField?.trim()
                ? { username_field: connection.usernameField }
                : {}),
              ...(connection.avatarField?.trim()
                ? { avatar_field: connection.avatarField }
                : {}),
              ...(connection.emailField?.trim()
                ? { email_field: connection.emailField }
                : {}),
            }
          : {}),
        scopes: connection.scopes,
        enabled: connection.enabled,
        auto_registration_enabled: connection.autoRegistrationEnabled,
      })),
    })
    if (!saved) return false
    setOauthConnections(readOAuthConnections(saved.value))
    showToast({
      status: "success",
      title: (
        <LocalizedMessage message={{ key: "resources.operationCompleted" }} />
      ),
    })
    return true
  }

  const providerItems: { value: LoginProvider; label: string }[] =
    OAUTH_PROVIDERS.map((provider) => ({
      value: provider.value,
      label: t(provider.labelKey),
    }))
  if (directory.canAdd && !editingOauthID) {
    providerItems.push({
      value: "ldap",
      label: t("pages.otherSettings.ldap.title"),
    })
  }
  const encryptionItems = ENCRYPTION_OPTIONS.map((option) => ({
    value: option.value,
    label: t(option.labelKey),
  }))

  const handleOauthDialogOpenChange = (open: boolean) => {
    setOauthDialogOpen(open)
    if (!open) {
      setEditingOauthID(null)
      setLoginProvider("github")
    }
  }

  const openOauthEditDialog = (connection: OAuthConnection) => {
    setEditingOauthID(connection.id)
    setLoginProvider(connection.provider)
    setOauthDialogOpen(true)
  }

  const copyOauthCallbackURL = async () => {
    try {
      await navigator.clipboard.writeText(oauthCallbackURL)
      showToast({
        status: "success",
        title: (
          <LocalizedMessage
            message={{ key: "pages.otherSettings.oauth.callbackCopied" }}
          />
        ),
      })
    } catch {
      showToast({
        status: "error",
        title: (
          <LocalizedMessage
            message={{ key: "pages.otherSettings.oauth.callbackCopyFailed" }}
          />
        ),
      })
    }
  }

  const handleOauthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (oauthSaving || loginProvider === "ldap") return

    const form = event.currentTarget
    const formData = new FormData(form)
    const name = String(formData.get("name") ?? "").trim()
    const clientId = String(formData.get("clientId") ?? "").trim()
    const clientSecret = String(formData.get("clientSecret") ?? "").trim()
    const issuerUrl = String(formData.get("issuerUrl") ?? "").trim()
    const oidcFields =
      loginProvider === "oidc"
        ? {
            idField: String(formData.get("idField") ?? "").trim(),
            usernameField: String(formData.get("usernameField") ?? "").trim(),
            avatarField: String(formData.get("avatarField") ?? "").trim(),
            emailField: String(formData.get("emailField") ?? "").trim(),
          }
        : undefined

    if (
      !name ||
      !clientId ||
      (!clientSecret && !editingOauthConnection) ||
      ((loginProvider === "oidc" || loginProvider === "baizhiyun") &&
        !issuerUrl) ||
      (oidcFields && Object.values(oidcFields).some((field) => !field))
    ) {
      return
    }

    const nextConnection = {
      id: editingOauthConnection?.id,
      provider: loginProvider,
      name,
      clientId,
      clientSecret,
      issuerUrl: issuerUrl || undefined,
      ...oidcFields,
      scopes:
        loginProvider === "oidc"
          ? String(formData.get("scopes") ?? "")
              .trim()
              .split(/\s+/)
              .filter(Boolean)
          : editingOauthConnection?.scopes,
      enabled: editingOauthConnection?.enabled ?? true,
      autoRegistrationEnabled: editingOauthConnection
        ? formData.has("autoRegistration")
        : true,
    }
    if (editingOauthConnection && nextConnection.autoRegistrationEnabled !== editingOauthConnection.autoRegistrationEnabled) {
      setAutoRegistrationPending({
        ...nextConnection,
        id: editingOauthConnection.id,
      })
      return
    }
    const connections = editingOauthConnection
      ? oauthConnections.map((connection) =>
          connection.id === editingOauthConnection.id
            ? nextConnection
            : connection
        )
      : [...oauthConnections, nextConnection]

    setOauthSaving(true)
    try {
      if (await saveAuthentication(connections)) {
        form.reset()
        handleOauthDialogOpenChange(false)
      }
    } finally {
      setOauthSaving(false)
    }
  }

  const setOauthEnabled = async (id: string, enabled: boolean) => {
    const connections = oauthConnections.map((connection) =>
      connection.id === id ? { ...connection, enabled } : connection
    )
    return saveAuthentication(connections)
  }

  const removeOauthConnection = async (id: string) => {
    const connections = oauthConnections.filter(
      (connection) => connection.id !== id
    )
    return saveAuthentication(connections)
  }

  const confirmOauthAction = async () => {
    if (!oauthPendingAction || oauthActionSaving) return

    setOauthActionSaving(true)
    try {
      const { connection, action } = oauthPendingAction
      const saved =
        action === "delete"
          ? await removeOauthConnection(connection.id)
          : await setOauthEnabled(connection.id, action === "enable")
      if (saved) {
        setOauthPendingAction(null)
      }
    } finally {
      setOauthActionSaving(false)
    }
  }

  const setLoginMethodEnabled = async (
    key: keyof LoginMethodSettings,
    enabled: boolean
  ) => {
    if (
      loginMethodSaving !== null ||
      (key === "emailCodeEnabled" && enabled && !emailConfigured) ||
      (key === "emailCodeAutoRegistrationEnabled" && !emailCodeActive)
    )
      return false
    const nextSettings = { ...loginMethodSettings, [key]: enabled }
    if (key === "emailCodeEnabled" && !enabled && !emailConfigured) {
      nextSettings.emailCodeAutoRegistrationEnabled = false
    }
    setLoginMethodSaving(key)
    try {
      const saved = await saveAuthentication(oauthConnections, nextSettings)
      if (saved) {
        setLoginMethodSettings(nextSettings)
      }
      return saved
    } finally {
      setLoginMethodSaving(null)
    }
  }

  const confirmAutoRegistration = async () => {
    if (!autoRegistrationPending || autoRegistrationSaving) return

    setAutoRegistrationSaving(true)
    try {
      const connections = oauthConnections.map((connection) =>
        connection.id === autoRegistrationPending.id
          ? autoRegistrationPending
          : connection
      )
      if (await saveAuthentication(connections)) {
        setAutoRegistrationPending(null)
        handleOauthDialogOpenChange(false)
      }
    } finally {
      setAutoRegistrationSaving(false)
    }
  }

  const updateEmailSetting = <Key extends keyof EmailSettings>(
    key: Key,
    value: EmailSettings[Key]
  ) => {
    setEmailSettings((settings) => ({ ...settings, [key]: value }))
  }

  const handleEmailDialogOpenChange = (open: boolean) => {
    if (emailSaving) return
    setEmailDialogOpen(open)
    setEmailSettings(savedEmailSettings ?? INITIAL_EMAIL_SETTINGS)
  }

  const handleEmailSettingsSubmit = async (
    event: FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault()
    if (emailSaving) return
    setEmailSaving(true)
    try {
      const saved = await saveSetting("email", {
        sender_name: emailSettings.senderName,
        sender_email: emailSettings.senderEmail,
        smtp_host: emailSettings.smtpHost,
        smtp_port: Number(emailSettings.smtpPort),
        smtp_username: emailSettings.smtpUsername,
        smtp_password: emailSettings.smtpPassword,
        smtp_encryption: emailSettings.encryption,
      })
      if (saved) {
        const persisted = readEmailSettings(saved.value ?? {})
        setSavedEmailSettings(persisted)
        setEmailSettings(persisted)
        setEmailDialogOpen(false)
        showToast({
          status: "success",
          title: (
            <LocalizedMessage
              message={{ key: "pages.otherSettings.email.saved" }}
            />
          ),
        })
      }
    } finally {
      setEmailSaving(false)
    }
  }

  const removeEmailSettings = async () => {
    if (!emailConfigured || emailSaving) return
    setEmailSaving(true)
    try {
      await api("/api/admin/v1/settings/email", { method: "DELETE" })
      setSavedEmailSettings(null)
      setEmailSettings(INITIAL_EMAIL_SETTINGS)
      setLoginMethodSettings((settings) => ({
        ...settings,
        emailCodeEnabled: false,
        emailCodeAutoRegistrationEnabled: false,
      }))
      setEmailRemovalOpen(false)
      showToast({ status: "success", title: t("pages.otherSettings.email.removed") })
    } catch (reason) {
      showToast({ status: "error", title: (reason as Error).message })
    } finally {
      setEmailSaving(false)
    }
  }

  const handleTestEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const recipient = String(formData.get("recipient") ?? "").trim()
    if (!recipient) {
      return
    }

    if (!emailConfigured || testSending) return
    setTestSending(true)
    try {
      await api("/api/admin/v1/settings/email/test", {
        method: "POST",
        body: JSON.stringify({ recipient }),
      })
      showToast({
        status: "success",
        title: (
          <LocalizedMessage
            message={{
              key: "pages.otherSettings.email.testSent",
              values: { email: recipient },
            }}
          />
        ),
      })
    } catch (reason) {
      showToast({ status: "error", title: (reason as Error).message })
    } finally {
      setTestSending(false)
    }
  }

  async function saveBranding() {
    if (brandSaving || !canCustomizeBranding) return
    setBrandSaving(true)
    try {
      if (logoDraft !== null) {
        const body = new FormData()
        body.set("workspace_name", teamName.trim())
        body.set("product_name", toolName.trim())
        body.set("logo_action", "replace")
        body.set("logo", logoDraft.file)
        await api("/api/admin/v1/settings/branding", {
          method: "PUT",
          body,
        })
      } else {
        const saved = await saveSetting("branding", {
          workspace_name: teamName.trim(),
          product_name: toolName.trim(),
        })
        if (!saved) return
      }
      await refreshBranding()
      setLogoDraft(null)
      setTeamName(teamName.trim())
      setToolName(toolName.trim())
      setSavedTeamName(teamName.trim())
      setSavedToolName(toolName.trim())
      showToast({
        status: "success",
        title: (
          <LocalizedMessage
            message={{
              key: "pages.otherSettings.brandInfo.saved",
            }}
          />
        ),
      })
    } catch (reason) {
      showToast({
        status: "error",
        title: reason instanceof Error ? reason.message : String(reason),
      })
    } finally {
      setBrandSaving(false)
    }
  }

  const providerField = (
    <Field>
      <FieldLabel htmlFor="oauth-provider">
        {t("pages.otherSettings.oauth.provider")}
      </FieldLabel>
      <Select
        items={providerItems}
        disabled={directory.busy || oauthSaving}
        value={loginProvider}
        onValueChange={(value) => {
          if (value !== null) {
            setLoginProvider(value)
          }
        }}
      >
        <SelectTrigger id="oauth-provider" autoFocus>
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectGroup>
            {providerItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )

  return (
    <SettingsPage
      title={t("pages.otherSettings.title")}
      description={t("pages.otherSettings.description")}
    >
      <SettingsGroups className="other-settings gap-8 pb-8 pt-3">
        <SettingsSection
          id="branding"
          label={t("pages.otherSettings.brandInfo.title")}
        >
          <BrandingSettingsCard
            teamName={teamName}
            toolName={toolName}
            logoDraft={logoDraft}
            canCustomizeBranding={canCustomizeBranding}
            locked={Boolean(capabilities && !canCustomizeBranding)}
            lockedAction={
              <DialogTrigger
                handle={licenseImport}
                render={<Button type="button" size="sm" />}
              >
                {t("pages.license.importAuthorization")}
              </DialogTrigger>
            }
            brandInfoDirty={brandInfoDirty}
            brandSaving={brandSaving}
            setTeamName={setTeamName}
            setToolName={setToolName}
            setLogoDraft={setLogoDraft}
            onSave={saveBranding}
          />
        </SettingsSection>
        <SettingsSection
          id="authentication"
          label={t("pages.otherSettings.loginMethods.title")}
        >
          <SettingsGroup
            title={t("pages.otherSettings.loginMethods.title")}
            description={t("pages.otherSettings.loginMethods.description")}
            actions={
              <Dialog
                open={oauthDialogOpen}
                onOpenChange={(open) => {
                  if (!directory.busy) handleOauthDialogOpenChange(open)
                }}
              >
                <DialogTrigger render={<Button size="sm" variant="secondary" />}>
                  <PlusIcon data-icon="inline-start" />
                  {t("pages.otherSettings.oauth.add")}
                </DialogTrigger>
                <DialogContent
                  data-form-layout=""
                  className="sm:max-w-xl"
                  showCloseButton={!directory.busy}
                >
                  <DialogHeader>
                    <DialogTitle>
                      {t(
                        editingOauthConnection
                          ? "pages.otherSettings.oauth.editDialogTitle"
                          : "pages.otherSettings.oauth.dialogTitle"
                      )}
                    </DialogTitle>
                    {loginProvider === "ldap" && (
                      <DialogDescription>
                        {t("pages.otherSettings.ldap.configHint")}
                      </DialogDescription>
                    )}
                  </DialogHeader>
                  {loginProvider === "ldap" ? (
                    <DirectoryConfigForm
                      directory={directory}
                      onSaved={() => handleOauthDialogOpenChange(false)}
                    >
                      {providerField}
                    </DirectoryConfigForm>
                  ) : (
                    <form
                      key={editingOauthID ?? "new"}
                      className="flex flex-col gap-6"
                      onSubmit={handleOauthSubmit}
                    >
                      <DialogFormBody>
                        {providerField}
                        <Field>
                          <FieldLabel htmlFor="oauth-name">
                            {t("pages.otherSettings.oauth.name")}
                          </FieldLabel>
                          <ValidatedControl>
                            <Input
                              id="oauth-name"
                              name="name"
                              defaultValue={editingOauthConnection?.name}
                              placeholder={t(
                                "pages.otherSettings.oauth.namePlaceholder"
                              )}
                              required
                            />
                          </ValidatedControl>
                        </Field>
                        {(loginProvider === "oidc" ||
                          loginProvider === "baizhiyun") && (
                          <Field>
                            <FieldLabel htmlFor="oauth-issuer-url">
                              {t("pages.otherSettings.oauth.issuerUrl")}
                            </FieldLabel>
                            <ValidatedControl>
                              <Input
                                id="oauth-issuer-url"
                                name="issuerUrl"
                                type="url"
                                defaultValue={editingOauthConnection?.issuerUrl}
                                placeholder="https://id.example.com"
                                required
                              />
                            </ValidatedControl>
                          </Field>
                        )}
                        <Field>
                          <FieldLabel htmlFor="oauth-client-id">
                            {t("pages.otherSettings.oauth.clientId")}
                          </FieldLabel>
                          <ValidatedControl>
                            <Input
                              id="oauth-client-id"
                              name="clientId"
                              defaultValue={editingOauthConnection?.clientId}
                              required
                            />
                          </ValidatedControl>
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="oauth-client-secret">
                            {t("pages.otherSettings.oauth.clientSecret")}
                          </FieldLabel>
                          <ValidatedControl>
                            <Input
                              id="oauth-client-secret"
                              name="clientSecret"
                              type="password"
                              placeholder={
                                editingOauthConnection
                                  ? t(
                                      "pages.otherSettings.oauth.secretUpdatePlaceholder"
                                    )
                                  : undefined
                              }
                              required={!editingOauthConnection}
                            />
                          </ValidatedControl>
                        </Field>
                        {loginProvider === "oidc" && (
                          <Field>
                            <FieldLabel htmlFor="oauth-scopes">
                              {t("pages.otherSettings.oauth.scopes")}
                            </FieldLabel>
                            <Input
                              id="oauth-scopes"
                              aria-describedby="oauth-scopes-hint"
                              name="scopes"
                              defaultValue={
                                editingOauthConnection?.provider === "oidc" &&
                                editingOauthConnection.scopes?.length
                                  ? editingOauthConnection.scopes.join(" ")
                                  : DEFAULT_OIDC_SCOPES
                              }
                            />
                            <FieldDescription id="oauth-scopes-hint">
                              {t("pages.otherSettings.oauth.scopesDescription")}
                            </FieldDescription>
                          </Field>
                        )}
                        {loginProvider === "oidc" && (
                          <FieldDisclosure
                            title={t("pages.otherSettings.oauth.userinfoFields")}
                            defaultOpen={!!editingOauthConnection}
                          >
                            <FieldDescription>
                              {t("pages.otherSettings.oauth.userinfoDescription")}
                            </FieldDescription>
                            <FieldGroup className="grid sm:grid-cols-2">
                              <Field>
                                <FieldLabel htmlFor="oauth-id-field">
                                  {t("pages.otherSettings.oauth.idField")}
                                </FieldLabel>
                                <ValidatedControl>
                                  <Input
                                    id="oauth-id-field"
                                    name="idField"
                                    defaultValue={
                                      editingOauthConnection?.idField ??
                                      OIDC_FIELD_DEFAULTS.idField
                                    }
                                    required
                                  />
                                </ValidatedControl>
                              </Field>
                              <Field>
                                <FieldLabel htmlFor="oauth-username-field">
                                  {t("pages.otherSettings.oauth.usernameField")}
                                </FieldLabel>
                                <ValidatedControl>
                                  <Input
                                    id="oauth-username-field"
                                    name="usernameField"
                                    defaultValue={
                                      editingOauthConnection?.usernameField ??
                                      OIDC_FIELD_DEFAULTS.usernameField
                                    }
                                    required
                                  />
                                </ValidatedControl>
                              </Field>
                              <Field>
                                <FieldLabel htmlFor="oauth-avatar-field">
                                  {t("pages.otherSettings.oauth.avatarField")}
                                </FieldLabel>
                                <ValidatedControl>
                                  <Input
                                    id="oauth-avatar-field"
                                    name="avatarField"
                                    defaultValue={
                                      editingOauthConnection?.avatarField ??
                                      OIDC_FIELD_DEFAULTS.avatarField
                                    }
                                    required
                                  />
                                </ValidatedControl>
                              </Field>
                              <Field>
                                <FieldLabel htmlFor="oauth-email-field">
                                  {t("pages.otherSettings.oauth.emailField")}
                                </FieldLabel>
                                <ValidatedControl>
                                  <Input
                                    id="oauth-email-field"
                                    name="emailField"
                                    defaultValue={
                                      editingOauthConnection?.emailField ??
                                      OIDC_FIELD_DEFAULTS.emailField
                                    }
                                    required
                                  />
                                </ValidatedControl>
                              </Field>
                            </FieldGroup>
                          </FieldDisclosure>
                        )}
                        {loginProvider === "baizhiyun" && (
                          <FieldDescription>
                            {t("pages.otherSettings.oauth.baizhiyunScopes")}
                          </FieldDescription>
                        )}
                        {editingOauthConnection && (
                          <Field orientation="horizontal" className="justify-between">
                            <FieldLabel htmlFor="oauth-auto-registration">
                              {t("pages.otherSettings.loginMethods.autoRegisterMissingUsers")}
                            </FieldLabel>
                            <Switch
                              id="oauth-auto-registration"
                              name="autoRegistration"
                              defaultChecked={editingOauthConnection.autoRegistrationEnabled}
                            />
                          </Field>
                        )}
                      </DialogFormBody>
                      <DialogFooter>
                        <DialogClose
                          render={
                            <Button
                              type="button"
                              variant="outline"
                              disabled={oauthSaving}
                            />
                          }
                        >
                          {t("pages.otherSettings.oauth.cancel")}
                        </DialogClose>
                        <Button
                          type="submit"
                          loading={oauthSaving}
                          disabled={oauthSaving}
                          aria-busy={oauthSaving}
                        >
                          {t(
                            editingOauthConnection
                              ? "pages.otherSettings.oauth.updateConnection"
                              : "pages.otherSettings.oauth.addConnection"
                          )}
                        </Button>
                      </DialogFooter>
                    </form>
                  )}
                </DialogContent>
              </Dialog>
            }
          >
            <ItemGroup>
              <Item variant="outline">
                <LoginMethodIcon provider="password" />
                <ItemContent>
                  <ItemTitle>
                    {t("pages.otherSettings.loginMethods.password")}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Switch
                    checked={loginMethodSettings.passwordEnabled}
                    disabled={loginMethodSaving !== null}
                    onCheckedChange={setPasswordPendingValue}
                    aria-label={t("pages.otherSettings.loginMethods.password")}
                    aria-busy={loginMethodSaving === "passwordEnabled"}
                  />
                </ItemActions>
              </Item>
              {oauthConnections.map((connection) => (
                <Item key={connection.id} variant="outline">
                  <LoginMethodIcon provider={connection.provider} />
                  <ItemContent className="min-w-0">
                    <ItemTitle className="flex-wrap [overflow-wrap:anywhere]">
                      {connection.name}
                      <Badge
                        variant={
                          connection.enabled
                            ? "default"
                            : "secondary"
                        }
                      >
                        {t(
                          connection.enabled
                            ? "pages.otherSettings.oauth.enabled"
                            : "pages.otherSettings.oauth.disabled"
                        )}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription>
                      {providerItems.find((item) => item.value === connection.provider)?.label ?? connection.provider}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="cursor-pointer"
                            aria-label={`${connection.name} · ${t("common.more")}`}
                          />
                        }
                      >
                        <EllipsisIcon />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          <DropdownMenuItem
                            onClick={() =>
                              setOauthPendingAction({
                                connection,
                                action: connection.enabled
                                  ? "disable"
                                  : "enable",
                              })
                            }
                          >
                            {connection.enabled ? <PowerOffIcon /> : <PowerIcon />}
                            {t(
                              connection.enabled
                                ? "pages.otherSettings.oauth.disable"
                                : "pages.otherSettings.oauth.enable"
                            )}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => openOauthEditDialog(connection)}
                          >
                            <PencilIcon />
                            {t("pages.otherSettings.oauth.edit")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => setOauthCallbackDialogOpen(true)}
                          >
                            <RouteIcon />
                            {t("pages.otherSettings.oauth.viewCallback")}
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() =>
                              setOauthPendingAction({
                                connection,
                                action: "delete",
                              })
                            }
                          >
                            <Trash2Icon />
                            {t("pages.otherSettings.oauth.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </ItemActions>
                </Item>
              ))}
              <DirectorySettings directory={directory} />
            </ItemGroup>
          </SettingsGroup>

          <AlertDialog
            open={oauthPendingAction !== null}
            onOpenChange={(open) => {
              if (!open && !oauthActionSaving) {
                setOauthPendingAction(null)
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {oauthPendingAction &&
                    t(
                      `pages.otherSettings.oauth.${oauthPendingAction.action}DialogTitle`,
                      { name: oauthPendingAction.connection.name }
                    )}
                </AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogDescription>
                {oauthPendingAction &&
                  t(
                    `pages.otherSettings.oauth.${oauthPendingAction.action}DialogDescription`,
                    { name: oauthPendingAction.connection.name }
                  )}
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={oauthActionSaving}>
                  {t("pages.otherSettings.oauth.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  variant={
                    oauthPendingAction?.action === "delete"
                      ? "destructive"
                      : "default"
                  }
                  disabled={oauthActionSaving}
                  loading={oauthActionSaving}
                  aria-busy={oauthActionSaving}
                  onClick={confirmOauthAction}
                >
                  {oauthPendingAction &&
                    t(
                      `pages.otherSettings.oauth.confirm${oauthPendingAction.action[0].toUpperCase()}${oauthPendingAction.action.slice(1)}`
                    )}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <Dialog
            open={oauthCallbackDialogOpen}
            onOpenChange={setOauthCallbackDialogOpen}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  {t("pages.otherSettings.oauth.callbackDialogTitle")}
                </DialogTitle>
              </DialogHeader>
              <Field>
                <FieldLabel htmlFor="oauth-callback-url">
                  {t("pages.otherSettings.oauth.callbackURL")}
                </FieldLabel>
                <Input
                  id="oauth-callback-url"
                  className="font-mono"
                  value={oauthCallbackURL}
                  readOnly
                  spellCheck={false}
                  onFocus={(event) => event.currentTarget.select()}
                />
              </Field>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void copyOauthCallbackURL()}
                >
                  {t("pages.otherSettings.oauth.copyCallback")}
                </Button>
                <DialogClose render={<Button type="button" />}>
                  {t("common.close")}
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </SettingsSection>
        <SettingsSection
          id="email"
          label={t("pages.otherSettings.email.title")}
        >
          <SettingsGroup
            title={t("pages.otherSettings.email.title")}
            description={t("pages.otherSettings.email.description")}
            actions={
              <Dialog
                open={emailDialogOpen}
                onOpenChange={handleEmailDialogOpenChange}
              >
                <DialogContent
                  data-form-layout=""
                  className="sm:max-w-2xl"
                >
                  <form
                    className="flex flex-col gap-6"
                    onSubmit={handleEmailSettingsSubmit}
                  >
                    <DialogHeader>
                      <DialogTitle>
                        {t("pages.otherSettings.email.dialogTitle")}
                      </DialogTitle>
                    </DialogHeader>
                    <DialogFormBody className="grid sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="smtp-host">
                          {t("pages.otherSettings.email.smtpHost")}
                        </FieldLabel>
                        <ValidatedControl>
                          <Input
                            id="smtp-host"
                            value={emailSettings.smtpHost}
                            onChange={(event) =>
                              updateEmailSetting("smtpHost", event.target.value)
                            }
                            required
                          />
                        </ValidatedControl>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="smtp-port">
                          {t("pages.otherSettings.email.smtpPort")}
                        </FieldLabel>
                        <ValidatedControl>
                          <Input
                            id="smtp-port"
                            type="number"
                            min="1"
                            max="65535"
                            value={emailSettings.smtpPort}
                            onChange={(event) =>
                              updateEmailSetting("smtpPort", event.target.value)
                            }
                            required
                          />
                        </ValidatedControl>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="smtp-username">
                          {t("pages.otherSettings.email.smtpUsername")}
                        </FieldLabel>
                        <ValidatedControl>
                          <Input
                            id="smtp-username"
                            autoComplete="off"
                            value={emailSettings.smtpUsername}
                            onChange={(event) =>
                              updateEmailSetting("smtpUsername", event.target.value)
                            }
                            required
                          />
                        </ValidatedControl>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="smtp-password">
                          {t("pages.otherSettings.email.smtpPassword")}
                        </FieldLabel>
                        <ValidatedControl>
                          <Input
                            id="smtp-password"
                            type="password"
                            autoComplete="new-password"
                            placeholder="••••••••••••"
                            value={emailSettings.smtpPassword}
                            onChange={(event) =>
                              updateEmailSetting("smtpPassword", event.target.value)
                            }
                          />
                        </ValidatedControl>
                      </Field>
                      <FieldSet className="sm:col-span-2">
                        <FieldLegend variant="label">
                          {t("pages.otherSettings.email.encryption")}
                        </FieldLegend>
                        <RadioGroup
                          className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                          value={emailSettings.encryption}
                          onValueChange={(value) =>
                            updateEmailSetting(
                              "encryption",
                              value as Encryption
                            )
                          }
                          aria-label={t("pages.otherSettings.email.encryption")}
                        >
                          {encryptionItems.map((item) => (
                            <FieldLabel
                              key={item.value}
                              htmlFor={`smtp-encryption-${item.value}`}
                              className="h-9 w-full cursor-pointer rounded-md border border-input px-2.5 font-normal shadow-xs transition-[color,box-shadow] hover:bg-muted/50 has-[:focus-visible]:border-ring has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 dark:bg-input/30"
                            >
                              <RadioGroupItem
                                id={`smtp-encryption-${item.value}`}
                                value={item.value}
                              />
                              <span className="truncate">{item.label}</span>
                            </FieldLabel>
                          ))}
                        </RadioGroup>
                      </FieldSet>
                      <Field>
                        <FieldLabel htmlFor="sender-name">
                          {t("pages.otherSettings.email.senderName")}
                        </FieldLabel>
                        <ValidatedControl>
                          <Input
                            id="sender-name"
                            value={emailSettings.senderName}
                            onChange={(event) =>
                              updateEmailSetting("senderName", event.target.value)
                            }
                            required
                          />
                        </ValidatedControl>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="sender-email">
                          {t("pages.otherSettings.email.senderEmail")}
                        </FieldLabel>
                        <ValidatedControl>
                          <Input
                            id="sender-email"
                            type="email"
                            value={emailSettings.senderEmail}
                            onChange={(event) =>
                              updateEmailSetting("senderEmail", event.target.value)
                            }
                            required
                          />
                        </ValidatedControl>
                      </Field>
                    </DialogFormBody>

                    <DialogFooter>
                      <DialogClose
                        disabled={emailSaving}
                        render={<Button type="button" variant="outline" />}
                      >
                        {t("pages.otherSettings.email.cancel")}
                      </DialogClose>
                      <Button
                        loading={emailSaving}
                        disabled={!emailSettingsDirty}
                        type="submit"
                      >
                        {t("pages.otherSettings.email.save")}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            }
          >
            <ItemGroup>
              <Item variant="outline">
                <ItemContent className="min-w-0">
                  <ItemTitle className="flex-wrap">
                    {t("pages.otherSettings.email.sendingConfiguration")}
                    {!emailConfigured && (
                      <Badge variant="secondary">
                        {t("pages.otherSettings.email.notConfigured")}
                      </Badge>
                    )}
                  </ItemTitle>
                  {savedEmailSettings?.senderEmail && (
                    <ItemDescription className="line-clamp-none text-xs [overflow-wrap:anywhere]">
                      <bdi>{savedEmailSettings.senderEmail}</bdi>
                    </ItemDescription>
                  )}
                </ItemContent>
                <ItemActions>
                  {emailConfigured ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`${t("pages.otherSettings.email.sendingConfiguration")} ${t("common.more")}`}
                          />
                        }
                      >
                        <EllipsisIcon />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => handleEmailDialogOpenChange(true)}>
                          <PencilIcon />
                          {t("pages.otherSettings.email.configure")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={testSending || loginMethodSaving !== null}
                          onClick={() => setEmailRemovalOpen(true)}
                        >
                          <Trash2Icon />
                          {t("pages.otherSettings.email.remove")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => handleEmailDialogOpenChange(true)}
                    >
                      {t("pages.otherSettings.email.configure")}
                    </Button>
                  )}
                </ItemActions>
              </Item>
              <Item variant="outline" aria-disabled={emailCodeLocked}>
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    {t("pages.otherSettings.loginMethods.emailCode")}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Switch
                    checked={loginMethodSettings.emailCodeEnabled}
                    disabled={emailCodeLocked || loginMethodSaving !== null}
                    onCheckedChange={(enabled) =>
                      void setLoginMethodEnabled("emailCodeEnabled", enabled)
                    }
                    aria-label={t(
                      "pages.otherSettings.loginMethods.emailCode"
                    )}
                    aria-busy={loginMethodSaving === "emailCodeEnabled"}
                  />
                </ItemActions>
              </Item>
              <Item variant="outline" aria-disabled={!emailCodeActive}>
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    {t(
                      "pages.otherSettings.loginMethods.autoRegisterMissingUsers"
                    )}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Switch
                    checked={
                      emailCodeActive &&
                      loginMethodSettings.emailCodeAutoRegistrationEnabled
                    }
                    disabled={!emailCodeActive || loginMethodSaving !== null}
                    onCheckedChange={(enabled) =>
                      void setLoginMethodEnabled(
                        "emailCodeAutoRegistrationEnabled",
                        enabled
                      )
                    }
                    aria-label={t(
                      "pages.otherSettings.loginMethods.autoRegisterMissingUsers"
                    )}
                    aria-busy={
                      loginMethodSaving === "emailCodeAutoRegistrationEnabled"
                    }
                  />
                </ItemActions>
              </Item>
              {(!emailConfigured || loginMethodSettings.emailCodeAutoRegistrationEnabled) && (
                <RegistrationDomainAllowlist
                  disabled={!emailCodeActive}
                  domains={registrationDomains}
                  onSave={async (domains) => {
                    const saved = await api<{
                      email_code_auto_registration_domains: string[]
                    }>("/api/admin/v1/settings/authentication", {
                      method: "PATCH",
                      body: JSON.stringify({
                        email_code_auto_registration_domains: domains,
                      }),
                    })
                    setRegistrationDomains(
                      saved.email_code_auto_registration_domains
                    )
                  }}
                />
              )}
              <Item
                render={<form onSubmit={handleTestEmail} />}
                aria-disabled={!emailConfigured}
                variant="outline"
              >
                <ItemContent className="min-w-[min(10rem,75%)]">
                  <FieldLabel htmlFor="test-recipient">
                    {t("pages.otherSettings.email.testRecipient")}
                  </FieldLabel>
                </ItemContent>
                <ItemActions className="w-full min-w-0 flex-wrap sm:w-auto">
                  <Input
                    className="min-w-28 flex-1 sm:w-56 sm:flex-auto"
                    id="test-recipient"
                    name="recipient"
                    disabled={!emailConfigured}
                    type="email"
                    placeholder="admin@example.com"
                    required
                  />
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={!emailConfigured || testSending}
                    loading={testSending}
                    aria-busy={testSending}
                  >
                    {t("pages.otherSettings.email.sendTest")}
                  </Button>
                </ItemActions>
              </Item>
            </ItemGroup>
          </SettingsGroup>

          <AlertDialog
            open={emailRemovalOpen}
            onOpenChange={(open) => {
              if (!emailSaving) setEmailRemovalOpen(open)
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("pages.otherSettings.email.removeTitle")}
                </AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogDescription>
                {t("pages.otherSettings.email.removeDescription")}
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={emailSaving}>
                  {t("pages.otherSettings.email.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  loading={emailSaving}
                  onClick={removeEmailSettings}
                >
                  {t("pages.otherSettings.email.remove")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <AlertDialog
            open={passwordPendingValue !== null}
            onOpenChange={(open) => {
              if (!open && loginMethodSaving === null) {
                setPasswordPendingValue(null)
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t(
                    passwordPendingValue
                      ? "pages.otherSettings.loginMethods.enablePasswordDialogTitle"
                      : "pages.otherSettings.loginMethods.disablePasswordDialogTitle"
                  )}
                </AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogDescription>
                {t(
                  passwordPendingValue
                    ? "pages.otherSettings.loginMethods.enablePasswordDialogDescription"
                    : "pages.otherSettings.loginMethods.disablePasswordDialogDescription"
                )}
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={loginMethodSaving !== null}>
                  {t("pages.otherSettings.email.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={loginMethodSaving !== null}
                  loading={loginMethodSaving === "passwordEnabled"}
                  aria-busy={loginMethodSaving === "passwordEnabled"}
                  onClick={async () => {
                    if (passwordPendingValue === null) {
                      return
                    }

                    if (
                      await setLoginMethodEnabled(
                        "passwordEnabled",
                        passwordPendingValue
                      )
                    ) {
                      setPasswordPendingValue(null)
                    }
                  }}
                >
                  {t(
                    passwordPendingValue
                      ? "pages.otherSettings.loginMethods.confirmEnablePassword"
                      : "pages.otherSettings.loginMethods.confirmDisablePassword"
                  )}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <AlertDialog
            open={autoRegistrationPending !== null}
            onOpenChange={(open) => {
              if (!open && !autoRegistrationSaving) {
                setAutoRegistrationPending(null)
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {autoRegistrationPending &&
                    t(
                      autoRegistrationPending.autoRegistrationEnabled
                        ? "pages.otherSettings.loginMethods.enableOauthAutoRegistrationDialogTitle"
                        : "pages.otherSettings.loginMethods.disableOauthAutoRegistrationDialogTitle",
                      { name: autoRegistrationPending.name }
                    )}
                </AlertDialogTitle>
              </AlertDialogHeader>
              <AlertDialogDescription>
                {autoRegistrationPending &&
                  t(
                    autoRegistrationPending.autoRegistrationEnabled
                      ? "pages.otherSettings.loginMethods.enableOauthAutoRegistrationDialogDescription"
                      : "pages.otherSettings.loginMethods.disableOauthAutoRegistrationDialogDescription",
                    { name: autoRegistrationPending.name }
                  )}
              </AlertDialogDescription>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={autoRegistrationSaving}>
                  {t("pages.otherSettings.email.cancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={autoRegistrationSaving}
                  loading={autoRegistrationSaving}
                  aria-busy={autoRegistrationSaving}
                  onClick={confirmAutoRegistration}
                >
                  {t(
                    autoRegistrationPending?.autoRegistrationEnabled
                      ? "pages.otherSettings.loginMethods.confirmEnableAutoRegistration"
                      : "pages.otherSettings.loginMethods.confirmDisableAutoRegistration"
                  )}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </SettingsSection>
        <SettingsSection id="distribution" label={t("distributionUi.title")}>
          <ClientDistributionSettings />
        </SettingsSection>
        <SettingsSection
          id="proxies"
          label={t("pages.otherSettings.proxies.title")}
        >
          <ProxySettings />
        </SettingsSection>
        <SettingsSection
          id="skill-tags"
          label={t("pages.otherSettings.skillTags.title")}
        >
          <SkillTagSettings />
        </SettingsSection>
        <SettingsSection id="license" label={t("pages.license.title")}>
          <PaidLicenseCard importHandle={licenseImport} />
        </SettingsSection>
        <SettingsSection id="about" label={t("pages.otherSettings.about")}>
          <AboutCard />
        </SettingsSection>
      </SettingsGroups>
    </SettingsPage>
  )
}

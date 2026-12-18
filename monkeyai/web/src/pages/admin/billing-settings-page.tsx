import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react"
import type { VirtualItem } from "@tanstack/react-virtual"
import { ExternalLinkIcon, FolderIcon, FolderOpenIcon } from "lucide-react"
import { useTranslation } from "react-i18next"
import { uiError } from "@/lib/ui-message"
import { LocalizedMessage } from "@/components/localized-message"
import { Link } from "react-router-dom"
import { useAppToast } from "@/components/animated-toast-provider"
import { AccountDialog } from "@/components/billing/account-dialog"
import { TableLoading } from "@/components/table-loading"
import { UserAvatar } from "@/components/user-avatar"
import { useVirtualRows } from "@/hooks/use-virtual-rows"
import {
  GroupSelect,
  type GroupSelectionValue,
} from "@/components/group-select"
import { Button, buttonVariants } from "@/components/ui/button"
import { SettingsGroup, SettingsActionRow } from "@/components/settings-group"
import { SettingsPage } from "@/components/settings-layout"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import type { EnvironmentBillingConfig } from "@/lib/environments"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Field, FieldLabel } from "@/components/ui/field"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api } from "@/lib/api"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { cn } from "@/lib/utils"
import {
  WalletSettings,
  type WalletInput,
} from "@/components/billing/wallet-settings"
import {
  credits,
  cycleNames,
  dateTime,
  validCredits,
  sortQuotaUsers,
  type QuotaMemberSort,
  type BillingSettings,
  type Policy,
  type QuotaGroup,
  type Quotas,
  type QuotaUser,
} from "@/lib/billing"

type PricingKey =
  | "input_credits_per_million_tokens"
  | "cached_input_credits_per_million_tokens"
  | "output_credits_per_million_tokens"
type PricingSettings = Pick<Policy, PricingKey>
const environmentPricingFields = [
  { key: "cpu_credits_per_core_hour", title: "CPU", unit: "billingUi.core" },
  { key: "memory_credits_per_gib_hour", title: "billingUi.memory", unit: "GB" },
] as const

function validEnvironmentPrice(value: string) {
  return validCredits(value) && Number(value) <= 1000000
}

function modelPrices(policy: Policy): PricingSettings {
  return {
    input_credits_per_million_tokens: policy.input_credits_per_million_tokens,
    cached_input_credits_per_million_tokens:
      policy.cached_input_credits_per_million_tokens,
    output_credits_per_million_tokens: policy.output_credits_per_million_tokens,
  }
}

type Target = {
  id: string
  name: string
  type: "group"
  own: string | null
  inherited: string
  allowInherit?: boolean
}

export function BillingSettingsPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const [settings, setSettings] = useState<BillingSettings | null>(null)
  const [quotas, setQuotas] = useState<Quotas | null>(null)
  const [pricing, setPricing] = useState<PricingSettings | null>(null)
  const [environment, setEnvironment] =
    useState<EnvironmentBillingConfig | null>(null)
  const [cycle, setCycle] = useState("weekly")
  const [resetDialogOpen, setResetDialogOpen] = useState(false)
  const [resetSelection, setResetSelection] = useState<GroupSelectionValue>({
    groupIds: [],
    userIds: [],
  })
  const [mode, setMode] = useState("local")
  const [enabled, setEnabled] = useState(true)
  const [busy, setBusy] = useState("")
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false)
  const [quotasLoadFailed, setQuotasLoadFailed] = useState(false)
  const [walletVersion, setWalletVersion] = useState(0)
  const [query, setQuery] = useState("")
  const [memberSort, setMemberSort] = useState<QuotaMemberSort>("name-asc")
  const [memberViewport, setMemberViewport] = useState<HTMLDivElement | null>(
    null
  )
  const [target, setTarget] = useState<Target | null>(null)
  const [quotaValue, setQuotaValue] = useState("")
  const [quotaMode, setQuotaMode] = useState<"inherit" | "custom">("custom")
  const [accountUserID, setAccountUserID] = useState<string | null>(null)
  const quotaUsers = quotas?.users
  const memberLocale = i18n.resolvedLanguage ?? i18n.language
  const visibleUsers = useMemo(() => {
    const normalizedQuery = query.toLowerCase()
    return sortQuotaUsers(
      (quotaUsers ?? []).filter((user) =>
        `${user.name} ${user.email}`.toLowerCase().includes(normalizedQuery)
      ),
      memberSort,
      memberLocale
    )
  }, [quotaUsers, query, memberSort, memberLocale])
  const memberKeys = useMemo(
    () => visibleUsers.map((user) => user.id),
    [visibleUsers]
  )
  const resetUsers = useMemo(
    () =>
      (quotaUsers ?? []).map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatar_url,
        groupIds: user.group_ids,
      })),
    [quotaUsers]
  )
  const memberVirtualizer = useVirtualRows({
    keys: memberKeys,
    scrollElement: memberViewport,
    estimateSize: 40,
    gap: 0,
  })
  const { scrollToOffset: scrollMembersTo } = memberVirtualizer
  useEffect(() => {
    scrollMembersTo(0)
  }, [query, memberSort, scrollMembersTo])

  const loadSettings = useCallback(
    (signal?: AbortSignal) =>
      api<BillingSettings>("/api/admin/v1/billing/settings", { signal })
        .then((result) => {
          if (signal?.aborted) return
          setSettings(result)
          setEnvironment(result.policy.environment ?? null)
          setSettingsLoadFailed(false)
          setPricing(modelPrices(result.policy))
          setCycle(
            result.policy.pending_cycle ?? result.policy.quota_refresh_cycle
          )
          setMode(result.policy.charging_mode)
          setEnabled(result.policy.enabled)
          setWalletVersion((value) => value + 1)
        })
        .catch((error: Error) => {
          if (signal?.aborted) return
          setSettingsLoadFailed(true)
          showToast({ status: "error", title: error.message })
        }),
    [showToast]
  )
  const loadQuotas = useCallback(
    (signal?: AbortSignal) =>
      api<Quotas>("/api/admin/v1/billing/quotas", { signal })
        .then((result) => {
          if (signal?.aborted) return
          setQuotas(result)
          setQuotasLoadFailed(false)
        })
        .catch((error: Error) => {
          if (signal?.aborted) return
          setQuotasLoadFailed(true)
          showToast({ status: "error", title: error.message })
        }),
    [showToast]
  )
  const load = useCallback(
    (signal?: AbortSignal) =>
      Promise.all([loadSettings(signal), loadQuotas(signal)]),
    [loadSettings, loadQuotas]
  )
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])
  const format = (value: string) => credits(value, i18n.language)
  const integerQuotaValue = (value: string) => value.split(".", 1)[0]
  const formatQuota = (value: string) =>
    credits(value, i18n.language, 0, "floor")
  const validQuota = (value: string) => /^\d{1,12}$/.test(value)
  const openQuota = (value: Target) => {
    setTarget(value)
    setQuotaValue(integerQuotaValue(value.own ?? value.inherited))
    setQuotaMode(
      value.own === null && value.allowInherit !== false ? "inherit" : "custom"
    )
  }
  const saveQuota = async (event: FormEvent) => {
    event.preventDefault()
    if (
      !target ||
      !settings ||
      !quotas ||
      busy ||
      (quotaMode === "custom" && !validQuota(quotaValue))
    )
      return
    setBusy("quota")
    try {
      const result = await api<Quotas>("/api/admin/v1/billing/quotas", {
        method: "PUT",
        body: JSON.stringify({
          revision: settings.policy.revision,
          changes: [
            {
              subject_type: target.type,
              id: target.id,
              credits: quotaMode === "inherit" ? null : quotaValue,
            },
          ],
        }),
      })
      setQuotas(result)
      setSettings({
        ...settings,
        policy: { ...settings.policy, revision: result.revision },
      })
      setTarget(null)
      showToast({
        status: "success",
        title: (
          <LocalizedMessage
            message={{ key: "billingUi.quotaSaved" }}
            dates={{ date: result.effective_at }}
          />
        ),
      })
    } catch (error) {
      showToast({
        status: "error",
        title: (
          <LocalizedMessage message={uiError(error, "webUi.requestFailed")} />
        ),
      })
    } finally {
      setBusy("")
    }
  }
  const save = async (
    section: string,
    wallet?: WalletInput,
    cycleOverride?: string
  ): Promise<boolean> => {
    if (!settings || !pricing) return false
    setBusy(section)
    try {
      const values =
        section === "environment"
          ? environment && {
              cpu_credits_per_core_hour: environment.cpu_credits_per_core_hour,
              memory_credits_per_gib_hour:
                environment.memory_credits_per_gib_hour,
            }
          : section === "wallet"
            ? wallet
            : section === "pricing"
              ? pricing
              : section === "cycle"
                ? { quota_refresh_cycle: cycleOverride ?? cycle }
                : { charging_mode: mode, enabled }
      const result = await api<BillingSettings>(
        `/api/admin/v1/billing/settings/${section}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            revision: settings.policy.revision,
            ...values,
          }),
        }
      )
      setSettings(result)
      if (section === "pricing") setPricing(modelPrices(result.policy))
      if (section === "cycle")
        setCycle(
          result.policy.pending_cycle ?? result.policy.quota_refresh_cycle
        )
      if (section === "environment")
        setEnvironment(result.policy.environment ?? null)
      setQuotas((current) =>
        current ? { ...current, revision: result.policy.revision } : current
      )
      showToast({
        status: "success",
        title: (
          <LocalizedMessage
            message={{
              key:
                section === "wallet"
                  ? result.policy.charging_mode === "remote" &&
                    result.policy.enabled
                    ? "billingUi.walletSaved"
                    : "billingUi.walletSavedEnable"
                  : section === "cycle"
                    ? "billingUi.resetSaved"
                    : section === "environment"
                      ? "billingUi.environmentSaved"
                      : "billingUi.settingsSaved",
            }}
            dates={{ date: result.next_refresh_at }}
          />
        ),
      })
    } catch (e) {
      showToast({
        status: "error",
        title: <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />,
      })
      if (section === "wallet") throw e
      return false
    } finally {
      setBusy("")
    }
    return true
  }
  const resetCurrentQuotas = async (event: FormEvent) => {
    event.preventDefault()
    if (
      (resetSelection.groupIds.length === 0 &&
        resetSelection.userIds.length === 0) ||
      busy
    )
      return
    setBusy("reset")
    try {
      const result = await api<{ reset_count: number }>(
        "/api/admin/v1/billing/quotas/reset",
        {
          method: "POST",
          body: JSON.stringify({
            group_ids: resetSelection.groupIds,
            user_ids: resetSelection.userIds,
          }),
        }
      )
      setResetDialogOpen(false)
      showToast({
        status: "success",
        title: (
          <LocalizedMessage
            message={{
              key: "pages.billingSettings.quotaRefresh.resetSuccess",
              values: {
                count: result.reset_count,
              },
            }}
          />
        ),
      })
      void load()
    } catch (reason) {
      showToast({ status: "error", title: (reason as Error).message })
    } finally {
      setBusy("")
    }
  }
  const refreshQuotas = () => {
    void loadQuotas()
  }
  const dirtyMode =
    settings &&
    (mode !== settings.policy.charging_mode ||
      enabled !== settings.policy.enabled)
  const savedLocalBilling =
    settings?.policy.enabled && settings.policy.charging_mode === "local"
  const savedBillingStateLabel = t(
    `pages.billingSettings.groupQuota.${settings?.policy.enabled ? "remoteBilling" : "billingDisabled"}`
  )
  const quotaCycleName = t(
    `pages.billingSettings.quotaRefresh.cycleLabels.${cycle}`
  )
  const periodicQuotaLabel = (value: string) =>
    t("pages.billingSettings.groupQuota.summary", {
      cycle: quotaCycleName,
      credits: formatQuota(value),
    })
  const userItem = (user: QuotaUser, row: VirtualItem) => {
    const disabled = user.status === "disabled"
    const balance = user.balance_credits
    return (
      <div
        key={user.id}
        role="listitem"
        ref={memberVirtualizer.measureElement}
        data-index={row.index}
        data-virtual-key={user.id}
        aria-posinset={row.index + 1}
        aria-setsize={visibleUsers.length}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          transform: `translateY(${row.start}px)`,
        }}
      >
        <Item
          size="sm"
          variant="outline"
          render={
            <Button
              type="button"
              variant="ghost"
              className="group/member-quota h-auto cursor-pointer justify-start whitespace-normal !bg-transparent text-start"
              onClick={() => {
                memberVirtualizer.pin("menu", user.id, true)
                setAccountUserID(user.id)
              }}
            />
          }
          className={cn(
            "min-h-10 gap-2 py-1.5 [@media(pointer:coarse)]:min-h-11",
            disabled && "text-muted-foreground"
          )}
        >
          <ItemMedia>
            <UserAvatar src={user.avatar_url} />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="min-w-0 max-w-full">
              <span className="truncate group-hover/member-quota:text-blue-600 group-focus-visible/member-quota:text-blue-600 dark:group-hover/member-quota:text-blue-400 dark:group-focus-visible/member-quota:text-blue-400">
                {user.name}
              </span>
            </ItemTitle>
          </ItemContent>
          <ItemActions>
            <span className="text-xs font-normal tabular-nums text-muted-foreground">
              {savedLocalBilling
                ? t("pages.billingSettings.groupQuota.remaining", {
                    credits: balance === undefined ? "—" : formatQuota(balance),
                  })
                : savedBillingStateLabel}
            </span>
          </ItemActions>
        </Item>
      </div>
    )
  }
  const renderGroup = (
    g: QuotaGroup,
    inherited: string,
    depth = 0
  ): React.ReactNode => {
    if (!quotas || depth > 100) return null
    const value = g.credits
    const effective = value ?? inherited
    const children = quotas.groups.filter((child) => child.parent_id === g.id)
    const openGroupQuota = () =>
      openQuota({
        id: g.id,
        name: g.name,
        type: "group",
        own: value,
        inherited,
        allowInherit: g.allow_inherit,
      })
    return (
      <Collapsible key={g.id} defaultOpen={children.length > 0}>
        <div className="group/quota-row relative -mx-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full cursor-pointer justify-between gap-2 !bg-transparent pe-2 text-start font-normal"
            style={{
              paddingInlineStart: `${depth * 1.25 + 2.5}rem`,
            }}
            onClick={openGroupQuota}
          >
            <span className="min-w-0 flex-1 truncate text-start group-hover/quota-row:text-blue-600 dark:group-hover/quota-row:text-blue-400">
              {g.name}
            </span>
            <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground transition-colors group-hover/quota-row:text-blue-600 dark:group-hover/quota-row:text-blue-400">
              {savedLocalBilling
                ? periodicQuotaLabel(effective)
                : savedBillingStateLabel}
            </span>
          </Button>
          <CollapsibleTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="group absolute top-0 z-10 cursor-pointer hover:!bg-transparent active:!translate-y-0 aria-expanded:!bg-transparent"
                style={{ insetInlineStart: `${depth * 1.25 + 0.25}rem` }}
                aria-label={t("billingUi.toggleGroup", { name: g.name })}
              />
            }
          >
            <FolderIcon className="size-4 text-yellow-600 group-aria-expanded:hidden dark:text-yellow-400" />
            <FolderOpenIcon className="hidden size-4 text-yellow-600 group-aria-expanded:block dark:text-yellow-400" />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent
          className={children.length > 0 ? "pt-1" : undefined}
        >
          <div className="flex flex-col gap-1">
            {children.map((child) => renderGroup(child, effective, depth + 1))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    )
  }
  const loadState = (failed: boolean, retry: () => void) => (
    <div className="flex min-h-40 flex-1 items-center justify-center">
      {failed ? (
        <Button variant="outline" onClick={retry}>
          {t("statistics.retry")}
        </Button>
      ) : (
        <TableLoading />
      )}
    </div>
  )
  const retrySettings = () => {
    setSettingsLoadFailed(false)
    void loadSettings()
  }
  const retryQuotaCards = () => {
    if (settingsLoadFailed) retrySettings()
    if (quotasLoadFailed) {
      setQuotasLoadFailed(false)
      void loadQuotas()
    }
  }
  const pricingFields = [
    {
      key: "input_credits_per_million_tokens",
      title: "inputToken",
      description: "inputTokenDescription",
    },
    {
      key: "cached_input_credits_per_million_tokens",
      title: "cachedInputToken",
      description: "cachedInputTokenDescription",
    },
    {
      key: "output_credits_per_million_tokens",
      title: "outputToken",
      description: "outputTokenDescription",
    },
  ] as const satisfies ReadonlyArray<{
    key: PricingKey
    title: string
    description: string
  }>
  const pricingChanged =
    pricing &&
    pricingFields.some(({ key }) => pricing[key] !== settings?.policy[key])
  const environmentChanged =
    environment &&
    environmentPricingFields.some(
      ({ key }) => environment[key] !== settings?.policy.environment?.[key]
    )
  const cycleItems = Object.keys(cycleNames).map((value) => ({
    value,
    label: t(`pages.billingSettings.quotaRefresh.cycles.${value}`),
  }))
  const modeItems = [
    {
      value: "disabled",
      label: t("pages.billingSettings.chargingMethod.modes.disabled"),
    },
    {
      value: "local",
      label: t("pages.billingSettings.chargingMethod.modes.local"),
    },
    {
      value: "remote",
      label: t("pages.billingSettings.chargingMethod.modes.remote"),
    },
  ]
  const memberSortItems = [
    {
      value: "name-asc",
      label: t("pages.billingSettings.groupQuota.nameAscending"),
    },
    {
      value: "credits-asc",
      label: t("pages.billingSettings.groupQuota.creditsAscending"),
    },
  ] satisfies { value: QuotaMemberSort; label: string }[]
  const selectedMode = enabled ? mode : "disabled"
  const pricingDisabled = !!settings && !enabled
  return (
    <SettingsPage
      title={t("pages.billingSettings.title")}
      description={t("pages.billingSettings.description")}
    >
      <div className="grid min-w-0 gap-4 lg:h-[calc(100dvh-6rem)] lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)] xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="grid min-h-0 min-w-0 gap-4 pt-px lg:grid-rows-[minmax(0,1fr)_minmax(0,2fr)]">
          <SettingsGroup
            className="lg:min-h-0"
            title={t("pages.billingSettings.groupQuota.title")}
            description={t("pages.billingSettings.groupQuota.groupHint")}
            actions={
              <Link
                to={CONSOLE_ROUTES.membersAndGroups}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                {t("pages.billingSettings.groupQuota.manageGroups")}
              </Link>
            }
          >
            {quotas && settings ? (
              <ScrollArea className="lg:min-h-0 lg:flex-1 max-lg:[&_[data-slot=scroll-area-viewport]]:max-h-64">
                <div className="flex flex-col gap-1 px-1">
                  {quotas.groups
                    .filter((g) => !g.parent_id)
                    .map((g) => renderGroup(g, "10000"))}
                </div>
              </ScrollArea>
            ) : (
              loadState(settingsLoadFailed || quotasLoadFailed, retryQuotaCards)
            )}
          </SettingsGroup>
          <SettingsGroup
            className="lg:min-h-0"
            title={t("pages.billingSettings.groupQuota.memberTitle")}
            description={t("pages.billingSettings.groupQuota.memberHint")}
            actions={
              <div className="flex max-w-full flex-wrap items-center gap-2">
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t(
                    "pages.membersAndGroups.searchMembersPlaceholder"
                  )}
                  aria-label={t("pages.membersAndGroups.searchMembers")}
                  className="h-8 w-28 min-w-0 sm:w-32"
                />
                <Select
                  items={memberSortItems}
                  value={memberSort}
                  onValueChange={(value) => {
                    if (value !== null) setMemberSort(value as QuotaMemberSort)
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-28 shrink-0"
                    aria-label={t(
                      "pages.billingSettings.groupQuota.memberSort"
                    )}
                    title={
                      memberSortItems.find((item) => item.value === memberSort)
                        ?.label
                    }
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} align="end">
                    <SelectGroup>
                      {memberSortItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            }
          >
            {quotas && settings ? (
              <ScrollArea
                viewportRef={setMemberViewport}
                className="h-64 min-w-0 lg:h-auto lg:min-h-0 lg:flex-1"
              >
                <ItemGroup
                  className="relative gap-0"
                  style={{ height: memberVirtualizer.totalSize }}
                  onFocusCapture={memberVirtualizer.onFocusCapture}
                  onBlurCapture={memberVirtualizer.onBlurCapture}
                >
                  {memberVirtualizer.items.map((row) =>
                    userItem(visibleUsers[row.index], row)
                  )}
                </ItemGroup>
                {query && visibleUsers.length === 0 && (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    {t("pages.membersAndGroups.noMembersFound")}
                  </p>
                )}
              </ScrollArea>
            ) : (
              loadState(settingsLoadFailed || quotasLoadFailed, retryQuotaCards)
            )}
          </SettingsGroup>
        </div>
        <ScrollArea className="min-h-0 min-w-0">
          <div data-slot="settings-groups" className="grid gap-4 p-px lg:pe-3">
            <SettingsGroup
              title={t("pages.billingSettings.chargingMethod.title")}
              description={
                settings && enabled
                  ? t(
                      `pages.billingSettings.chargingMethod.modeDescriptions.${mode}`
                    )
                  : t("pages.billingSettings.chargingMethod.description")
              }
              actions={
                (dirtyMode || busy === "mode") && (
                  <Button
                    disabled={
                      (enabled &&
                        mode === "remote" &&
                        !settings?.wallet.configured) ||
                      !!busy
                    }
                    onClick={() => void save("mode")}
                  >
                    {busy === "mode"
                      ? t("resources.saving")
                      : t("pages.billingSettings.save")}
                  </Button>
                )
              }
            >
              {settings ? (
                <>
                  <SettingsActionRow
                    label={t("pages.billingSettings.chargingMethod.mode")}
                  >
                    <Select
                      items={modeItems}
                      value={selectedMode}
                      onValueChange={(value) => {
                        if (value === null) return
                        if (value === "disabled") {
                          setEnabled(false)
                          return
                        }
                        setMode(value)
                        setEnabled(true)
                      }}
                    >
                      <SelectTrigger

                        aria-label={t(
                          "pages.billingSettings.chargingMethod.mode"
                        )}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false} align="start">
                        <SelectGroup>
                          {modeItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </SettingsActionRow>
                  {enabled && mode === "local" && (
                    <>
                      <SettingsActionRow
                        label={t(
                          "pages.billingSettings.quotaRefresh.itemTitle"
                        )}
                      >
                        <Select
                          items={cycleItems}
                          value={cycle}
                          disabled={!!busy}
                          onValueChange={(value) => {
                            if (value && value !== cycle)
                              void save("cycle", undefined, value)
                          }}
                        >
                          <SelectTrigger
                            size="sm"

                            aria-label={t(
                              "pages.billingSettings.quotaRefresh.itemTitle"
                            )}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent
                            alignItemWithTrigger={false}
                            align="end"
                          >
                            <SelectGroup>
                              {cycleItems.map((item) => (
                                <SelectItem key={item.value} value={item.value}>
                                  {item.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </SettingsActionRow>
                      <Item>
                        <ItemContent>
                          <ItemTitle>
                            {t(
                              "pages.billingSettings.quotaRefresh.nextResetTitle"
                            )}
                          </ItemTitle>
                          <ItemDescription className="tabular-nums">
                            {dateTime(
                              settings.next_refresh_at,
                              undefined,
                              i18n.language
                            )}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={!!busy || !quotas}
                            onClick={() => {
                              setResetSelection({ groupIds: [], userIds: [] })
                              setResetDialogOpen(true)
                            }}
                          >
                            {t("pages.billingSettings.quotaRefresh.resetNow")}
                          </Button>
                        </ItemActions>
                      </Item>
                    </>
                  )}
                  {enabled && mode === "remote" && (
                    <div className="space-y-3">
                      <WalletSettings
                        key={walletVersion}
                        info={settings.wallet}
                        busy={!!busy}
                        onSave={(input) => save("wallet", input)}
                      />
                    </div>
                  )}
                </>
              ) : (
                loadState(settingsLoadFailed, retrySettings)
              )}
            </SettingsGroup>
            <SettingsGroup
              title={t("pages.billingSettings.modelPricing.title")}
              className={pricingDisabled ? "opacity-60" : undefined}
              description={t("pages.billingSettings.modelPricing.description")}
              actions={
                pricing && (
                  <>
                    <Button
                      nativeButton={pricingDisabled}
                      disabled={pricingDisabled}
                      render={
                        pricingDisabled ? undefined : (
                          <Link to={CONSOLE_ROUTES.models} />
                        )
                      }
                      variant="link"
                      size="sm"
                    >
                      {t("pages.billingSettings.modelPricing.manageMultiplier")}
                      <ExternalLinkIcon data-icon="inline-end" />
                    </Button>
                    {pricingChanged && (
                      <Button
                        size="sm"
                        disabled={
                          pricingDisabled ||
                          !!busy ||
                          !pricingFields.every(({ key }) =>
                            validCredits(pricing[key])
                          )
                        }
                        onClick={() => void save("pricing")}
                      >
                        {t("pages.billingSettings.save")}
                      </Button>
                    )}
                  </>
                )
              }
            >
              {pricing ? (
                <ItemGroup>
                  {pricingFields.map((field) => (
                    <Item key={field.key} variant="outline">
                      <ItemContent>
                        <ItemTitle>
                          {t(
                            `pages.billingSettings.modelPricing.${field.title}`
                          )}
                        </ItemTitle>
                        <ItemDescription id={`${field.key}-hint`}>
                          {t(
                            `pages.billingSettings.modelPricing.${field.description}`,
                            { credits: format(settings!.policy[field.key]) }
                          )}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Input
                          inputMode="decimal"
                          className="h-8 w-28 text-end tabular-nums"
                          aria-label={t(
                            `pages.billingSettings.modelPricing.${field.title}`
                          )}
                          aria-describedby={`${field.key}-hint`}
                          aria-invalid={!validCredits(pricing[field.key])}
                          value={pricing[field.key]}
                          disabled={pricingDisabled || !!busy}
                          onChange={(event) =>
                            setPricing({
                              ...pricing,
                              [field.key]: event.target.value,
                            })
                          }
                        />
                      </ItemActions>
                    </Item>
                  ))}
                </ItemGroup>
              ) : (
                loadState(settingsLoadFailed, retrySettings)
              )}
            </SettingsGroup>
            <SettingsGroup
              title={t("pages.billingSettings.toolPricing.title")}
              className={pricingDisabled ? "opacity-60" : undefined}
            >
              <SettingsActionRow
                label={t("pages.billingSettings.toolPricing.description")}
              >
                <Button
                  nativeButton={pricingDisabled}
                  disabled={pricingDisabled}
                  render={
                    pricingDisabled ? undefined : (
                      <Link to={CONSOLE_ROUTES.tools} />
                    )
                  }
                  variant="link"
                  size="sm"
                >
                  {t("pages.billingSettings.toolPricing.manage")}
                  <ExternalLinkIcon data-icon="inline-end" />
                </Button>
              </SettingsActionRow>
            </SettingsGroup>
            {settings?.policy.environment && (
              <SettingsGroup
                title={t("billingUi.environmentPricing")}
                className={pricingDisabled ? "opacity-60" : undefined}
                description={t("billingUi.environmentPricingHint")}
                actions={
                  environmentChanged && (
                    <Button
                      size="sm"
                      disabled={
                        pricingDisabled ||
                        !!busy ||
                        !environmentPricingFields.every(({ key }) =>
                          validEnvironmentPrice(environment[key])
                        )
                      }
                      onClick={() => void save("environment")}
                    >
                      {t("pages.billingSettings.save")}
                    </Button>
                  )
                }
              >
                {environment ? (
                  <ItemGroup className="gap-2">
                    {environmentPricingFields.map((field) => (
                      <Item key={field.key} variant="outline">
                        <ItemContent>
                          <ItemTitle>
                            {t(field.title, { defaultValue: field.title })}
                          </ItemTitle>
                          <ItemDescription id={`${field.key}-hint`}>
                            {t(
                              field.unit === "GB"
                                ? "billingUi.memoryRate"
                                : "billingUi.cpuRate",
                              {
                                credits: format(
                                  settings.policy.environment![field.key]
                                ),
                              }
                            )}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Input
                            inputMode="decimal"
                            className="h-8 w-28 text-end tabular-nums"
                            aria-label={t(field.title, {
                              defaultValue: field.title,
                            })}
                            aria-describedby={`${field.key}-hint`}
                            aria-invalid={
                              !validEnvironmentPrice(environment[field.key])
                            }
                            value={environment[field.key]}
                            disabled={pricingDisabled || !!busy}
                            onChange={(event) =>
                              setEnvironment({
                                ...environment,
                                [field.key]: event.target.value,
                              })
                            }
                          />
                        </ItemActions>
                      </Item>
                    ))}
                  </ItemGroup>
                ) : (
                  loadState(settingsLoadFailed, retrySettings)
                )}
              </SettingsGroup>
            )}
          </div>
        </ScrollArea>
      </div>
      <Dialog
        open={resetDialogOpen}
        onOpenChange={(open) => {
          if (busy !== "reset") setResetDialogOpen(open)
        }}
      >
        <DialogContent>
          <form onSubmit={resetCurrentQuotas}>
            <DialogHeader>
              <DialogTitle>
                {t("pages.billingSettings.quotaRefresh.resetDialogTitle")}
              </DialogTitle>
              <DialogDescription>
                {t("pages.billingSettings.quotaRefresh.resetDialogDescription")}
              </DialogDescription>
            </DialogHeader>
            <Field className="my-6">
              <FieldLabel htmlFor="billing-reset-targets">
                {t("pages.billingSettings.quotaRefresh.resetTargets")}
              </FieldLabel>
              <GroupSelect
                id="billing-reset-targets"
                options={(quotas?.groups ?? []).map((group) => ({
                  id: group.id,
                  parentId: group.parent_id,
                  name: group.name,
                }))}
                users={resetUsers}
                value={resetSelection}
                onValueChange={setResetSelection}
                label={t("pages.billingSettings.quotaRefresh.resetTargets")}
                placeholder={t(
                  "pages.billingSettings.quotaRefresh.resetPlaceholder"
                )}
                emptyText={t(
                  "pages.billingSettings.quotaRefresh.resetNoResults"
                )}
                locale={i18n.resolvedLanguage ?? i18n.language}
                defaultExpanded
                collapsible
                multiple
                selectionMode="both"
                searchable
                searchPlaceholder={t(
                  "pages.billingSettings.quotaRefresh.resetSearch"
                )}
                noResultsText={t(
                  "pages.billingSettings.quotaRefresh.resetNoResults"
                )}
                cascadeGroups
                disabled={busy === "reset"}
              />
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy === "reset"}
                onClick={() => setResetDialogOpen(false)}
              >
                {t("pages.billingSettings.quotaRefresh.cancel")}
              </Button>
              <Button
                type="submit"
                loading={busy === "reset"}
                variant="destructive"
                disabled={
                  busy === "reset" ||
                  (resetSelection.groupIds.length === 0 &&
                    resetSelection.userIds.length === 0)
                }
              >
                {t("pages.billingSettings.quotaRefresh.resetNow")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!target}
        onOpenChange={(open) => {
          if (!open && busy !== "quota") setTarget(null)
        }}
      >
        <DialogContent>
          <form onSubmit={saveQuota}>
            <DialogHeader>
              <DialogTitle>
                {t("billingUi.quotaFor", { name: target?.name })}
              </DialogTitle>
              <DialogDescription>{t("billingUi.quotaHint")}</DialogDescription>
            </DialogHeader>
            <Tabs
              className="my-6"
              value={quotaMode}
              onValueChange={(value) =>
                setQuotaMode(value as "inherit" | "custom")
              }
            >
              <TabsList className="w-full">
                <TabsTrigger
                  value="inherit"
                  disabled={target?.allowInherit === false}
                >
                  {t("pages.billingSettings.groupQuota.modes.inherit")}
                </TabsTrigger>
                <TabsTrigger value="custom">
                  {t("pages.billingSettings.groupQuota.modes.custom")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="inherit" className="pt-3">
                <Item variant="outline">
                  <ItemContent>
                    <ItemTitle className="font-normal">
                      {t("billingUi.parentQuota")}
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-sm tabular-nums text-muted-foreground">
                      {t("billingUi.credits", {
                        credits: formatQuota(target?.inherited ?? "0"),
                      })}
                    </span>
                  </ItemActions>
                </Item>
              </TabsContent>
              <TabsContent value="custom" className="pt-3">
                <Field>
                  <FieldLabel htmlFor="quota-value">
                    {t("billingUi.periodCredits")}
                  </FieldLabel>
                  <Input
                    id="quota-value"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={quotaValue}
                    onChange={(event) => {
                      if (/^\d{0,12}$/.test(event.target.value))
                        setQuotaValue(event.target.value)
                    }}
                    autoFocus
                  />
                </Field>
              </TabsContent>
            </Tabs>
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                disabled={busy === "quota"}
                onClick={() => setTarget(null)}
              >
                {t("authUi.cancel")}
              </Button>
              <Button
                type="submit"
                loading={busy === "quota"}
                disabled={
                  busy === "quota" ||
                  (quotaMode === "custom" && !validQuota(quotaValue))
                }
              >
                {t("pages.billingSettings.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {accountUserID && (
        <AccountDialog
          key={accountUserID}
          userId={accountUserID}
          onClose={() => {
            memberVirtualizer.pin("focus", accountUserID, true)
            memberVirtualizer.pin("menu", accountUserID, false)
            setAccountUserID(null)
            refreshQuotas()
          }}
          onChanged={refreshQuotas}
        />
      )}
    </SettingsPage>
  )
}

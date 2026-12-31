import { useCallback, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import {
  GroupSelect,
  type GroupSelectionValue,
} from "@/components/group-select"
import { LocalizedMessage } from "@/components/localized-message"
import {
  NotificationFields,
  NotificationPreview,
} from "@/components/notification-fields"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import { Alert, AlertDescription } from "@/components/ui/alert"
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { useNotificationImageOrigin } from "@/hooks/use-notification-image-origin"
import { useNotificationQuery } from "@/hooks/use-notification-query"
import { api } from "@/lib/api"
import { TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"
import {
  notificationContentError,
  type NotificationContent,
} from "@/lib/notification-content"
import {
  announcementAttempt,
  loadAudience,
  notificationPageSizes,
  notificationsPath,
  type NotificationAudience,
  type NotificationDetail,
  type NotificationPage,
  type NotificationRecipient,
  type NotificationSummary,
} from "@/lib/notifications"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import { cn } from "@/lib/utils"

export type NotificationAction =
  | { type: "create" }
  | { type: "edit" | "detail" | "delete"; item: NotificationSummary }

type DialogProps = {
  action: NotificationAction
  onClose: () => void
  onSaved: () => void
}

export function NotificationDialog({ action, onClose, onSaved }: DialogProps) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<UiMessage>()
  const pending = useRef(false)
  const close = () => {
    if (!pending.current) onClose()
  }

  async function submit(operation: () => Promise<UiMessage>) {
    if (pending.current) return
    pending.current = true
    setSaving(true)
    setError(undefined)
    try {
      const message = await operation()
      showToast({
        status: "success",
        title: <LocalizedMessage message={message} />,
      })
      onSaved()
    } catch (reason) {
      setError(uiError(reason, "webUi.requestFailed"))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  const failure = error && (
    <Alert variant="destructive">
      <AlertDescription>{translateMessage(t, error)}</AlertDescription>
    </Alert>
  )

  if (action.type === "delete") {
    const { id, title, recipient_count } = action.item
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <AlertDialogContent className="grid-cols-1">
          <AlertDialogHeader className="grid-cols-1">
            <AlertDialogTitle>
              {t("pages.notifications.remove")}
            </AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {t("pages.notifications.removeHint", {
                title,
                count: recipient_count,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failure}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>
              {t("pages.experts.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              loading={saving}
              onClick={() =>
                submit(async () => {
                  await api<void>(`${notificationsPath}/delete`, {
                    method: "DELETE",
                    body: JSON.stringify({ id }),
                  })
                  return { key: "resources.operationCompleted" }
                })
              }
            >
              {t("pages.experts.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        showCloseButton={!saving}
        className={cn(
          "max-h-[90vh] min-w-0 grid-cols-1 overflow-y-auto sm:max-w-4xl",
          action.type === "detail" && "md:max-w-6xl"
        )}
      >
        {action.type === "detail" ? (
          <Details item={action.item} />
        ) : (
          <Composer
            id={action.type === "edit" ? action.item.id : undefined}
            saving={saving}
            onClose={close}
            submit={submit}
            setError={setError}
            failure={failure}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function fetchDetail(id: string, signal: AbortSignal) {
  const params = new URLSearchParams({ id })
  return api<NotificationDetail>(`${notificationsPath}/detail?${params}`, {
    signal,
  })
}

function Details({ item }: { item: NotificationSummary }) {
  const { t, i18n } = useTranslation()
  const load = useCallback(
    (signal: AbortSignal) => fetchDetail(item.id, signal),
    [item.id]
  )
  const { data, loading, error, refresh } = useNotificationQuery(load)
  const notification = data ?? item
  const publishedAt = new Date(notification.created_at).toLocaleString(
    i18n.resolvedLanguage ?? i18n.language,
    TABLE_DATE_TIME_OPTIONS
  )

  return (
    <>
      <DialogHeader className="min-w-0 pe-8">
        <div className="flex flex-wrap items-center gap-2">
          <DialogTitle className="min-w-0 text-lg font-semibold leading-snug [overflow-wrap:anywhere]">
            {notification.title}
          </DialogTitle>
    <Badge variant="secondary">
            {t(`pages.notifications.kinds.${notification.kind}`)}
          </Badge>
                 <span className="min-w-0 text-xs text-muted-foreground">
            <bdi className="break-all font-mono" dir="ltr">
              {notification.id}
            </bdi>
          </span>
   
        </div>
        <DialogDescription className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {t("pages.notifications.publisher")}{" "}
            <bdi className="font-medium text-foreground">
              {notification.actor_name || "—"}
            </bdi>{" "}
            <bdi className="break-all font-mono text-xs" dir="ltr">
              (ID {notification.actor_id})
            </bdi>
          </span>
          <span>
            {t("pages.notifications.publishedAt")}{" "}
            <time
              dateTime={notification.created_at}
              className="tabular-nums text-foreground"
            >
              {publishedAt}
            </time>
          </span>
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-6 md:h-[65vh] md:grid-cols-2">
        <div className="min-h-0 min-w-0 md:overflow-y-auto [&>div]:md:max-h-none">
          {loading ? (
            <TableLoading />
          ) : error ? (
            <TableLoadError
              error={translateMessage(t, error)}
              onRetry={refresh}
            />
          ) : (
            data && <NotificationPreview body={data.body} />
          )}
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-3 md:border-s md:ps-6">
          <h3 className="flex shrink-0 items-center justify-between gap-3 font-medium">
            {t("pages.notifications.recipients")}
            <span className="text-end text-sm text-muted-foreground">
              {t("pages.notifications.readSummary", {
                read: notification.read_count,
                total: notification.recipient_count,
              })}
            </span>
          </h3>
          <RecipientList id={item.id} />
        </div>
      </div>
    </>
  )
}

function RecipientList({ id }: { id: string }) {
  const { t, i18n } = useTranslation()
  const readTime = new Intl.DateTimeFormat(
    i18n.resolvedLanguage ?? i18n.language,
    TABLE_DATE_TIME_OPTIONS
  )
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const load = useCallback(
    (signal: AbortSignal) => {
      const params = new URLSearchParams({
        id,
        page: String(page),
        page_size: String(pageSize),
      })
      return api<NotificationPage<NotificationRecipient>>(
        `${notificationsPath}/recipients/list?${params}`,
        { signal }
      )
    },
    [id, page, pageSize]
  )
  const { data, loading, error, refresh } = useNotificationQuery(load)
  if (loading) return <TableLoading />
  if (error)
    return (
      <TableLoadError error={translateMessage(t, error)} onRetry={refresh} />
    )
  if (!data) return null
  return (
    <>
      <ul className="max-h-60 min-h-0 divide-y overflow-y-auto rounded-md border md:max-h-none md:flex-1">
        {data.items.map((member) => (
          <li
            key={member.user_id}
            className="flex items-center justify-between gap-4 px-3 py-2"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1 break-all">
              <span>{member.user_name || member.user_id}</span>
              <span className="text-muted-foreground">
                {member.user_email || member.user_id}
              </span>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Badge
                variant="secondary"
                className={cn(
                  "h-7 px-3 text-sm",
                  member.read_at
                    ? "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300"
                    : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300"
                )}
              >
                {t(
                  member.read_at
                    ? "pages.notifications.read"
                    : "pages.notifications.unread"
                )}
              </Badge>
              {member.read_at && (
                <time
                  dateTime={member.read_at}
                  className="text-xs tabular-nums text-muted-foreground"
                >
                  {readTime.format(new Date(member.read_at))}
                </time>
              )}
            </div>
          </li>
        ))}
      </ul>
      <TablePagination
        page={page}
        pageSize={pageSize}
        itemCount={data.items.length}
        total={data.total}
        summary={t("pages.notifications.recipientTotal", { total: data.total })}
        loading={loading}
        onPageChange={setPage}
        pageSizeOptions={notificationPageSizes}
        onPageSizeChange={(size) => {
          setPageSize(size)
          setPage(1)
        }}
      />
    </>
  )
}

function Composer({
  id,
  saving,
  onClose,
  submit,
  setError,
  failure,
}: {
  id?: string
  saving: boolean
  onClose: () => void
  submit: (operation: () => Promise<UiMessage>) => Promise<void>
  setError: (error?: UiMessage) => void
  failure: React.ReactNode
}) {
  const { t, i18n } = useTranslation()
  const imageOrigin = useNotificationImageOrigin()
  const [uploading, setUploading] = useState(false)
  const load = useCallback(
    (
      signal: AbortSignal
    ): Promise<NotificationDetail | NotificationAudience> =>
      id ? fetchDetail(id, signal) : loadAudience(signal),
    [id]
  )
  const { data, loading, error, refresh } = useNotificationQuery(load)
  const audience = data && "groups" in data ? data : undefined
  const [selection, setSelection] = useState<GroupSelectionValue>({
    userIds: [],
    groupIds: [],
  })
  const [draft, setDraft] = useState<NotificationContent>()
  const value =
    draft ??
    (data && "body" in data
      ? { title: data.title, body: data.body }
      : { title: "", body: "" })
  const previous = useRef<ReturnType<typeof announcementAttempt>>(undefined)

  function save() {
    if (!data || saving || uploading) return
    const invalid = notificationContentError(value, imageOrigin)
    if (invalid) return setError({ key: invalid })
    if (!id && !selection.groupIds.length && !selection.userIds.length)
      return setError({ key: "pages.notifications.missingAudience" })
    setError()
    void submit(async () => {
      if (id) {
        const title = value.title.trim()
        const body = value.body.trim()
        await api<void>(`${notificationsPath}/edit`, {
          method: "PATCH",
          body: JSON.stringify({ id, title, body }),
        })
        return { key: "resources.operationCompleted" }
      }
      previous.current = announcementAttempt(value, selection, previous.current)
      const result = await api<{ recipient_count: number }>(
        `${notificationsPath}/create`,
        {
          method: "POST",
          body: previous.current.body,
        }
      )
      return {
        key: "pages.notifications.published",
        values: { count: result.recipient_count },
      }
    })
  }

  return (
    <>
      <DialogHeader className="pe-8">
        <DialogTitle>
          {id ? t("pages.notifications.edit") : t("pages.notifications.create")}
        </DialogTitle>
        {id && (
          <DialogDescription>
            {t("pages.notifications.editHint")}
          </DialogDescription>
        )}
      </DialogHeader>
      {loading ? (
        <TableLoading />
      ) : error ? (
        <TableLoadError error={translateMessage(t, error)} onRetry={refresh} />
      ) : (
        <FieldGroup className="min-w-0 gap-4">
          {audience && (
            <Field className="min-w-0">
              <FieldLabel htmlFor="notification-audience">
                {t("pages.notifications.audience")}
              </FieldLabel>
              <GroupSelect
                id="notification-audience"
                options={audience.groups}
                users={audience.users}
                value={selection}
                onValueChange={(next) => {
                  setSelection(next)
                  setError()
                }}
                label={t("pages.notifications.audience")}
                placeholder={t(
                  "pages.billingSettings.quotaRefresh.resetPlaceholder"
                )}
                emptyText={t(
                  "pages.billingSettings.quotaRefresh.resetNoResults"
                )}
                searchPlaceholder={t(
                  "pages.billingSettings.quotaRefresh.resetSearch"
                )}
                locale={i18n.resolvedLanguage ?? i18n.language}
                multiple
                selectionMode="both"
                cascadeGroups
                searchable
                disabled={saving}
              />
            </Field>
          )}
          <NotificationFields
            imageOrigin={imageOrigin}
            onUploadingChange={setUploading}
            value={value}
            onChange={setDraft}
            onSave={save}
            disabled={saving}
          />
        </FieldGroup>
      )}
      {failure}
      {data && (
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {t("pages.experts.cancel")}
          </Button>
          <Button onClick={save} loading={saving} disabled={uploading}>
            {id ? t("pages.experts.save") : t("pages.notifications.confirm")}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}

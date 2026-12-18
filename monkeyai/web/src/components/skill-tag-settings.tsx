import { useMemo, useState, type FormEvent } from "react"
import {
  CheckIcon,
  ChevronRightIcon,
  EllipsisIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  TagsIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { SettingsGroup } from "@/components/settings-group"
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
import { Input } from "@/components/ui/input"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { useSkillTags } from "@/hooks/use-skill-tags"
import { useVirtualRows } from "@/hooks/use-virtual-rows"
import { filterSkillTags, type SkillTag } from "@/lib/skill-tags"

const labels = "pages.otherSettings.skillTags"
const previewLimit = 10
const rowHeight = 48
const actionVisibility =
  "transition-opacity [@media(hover:hover)]:opacity-0 group-hover/tag:opacity-100 group-focus-within/tag:opacity-100"

type Draft = { id?: string; name: string }

export function SkillTagSettings() {
  const { t } = useTranslation()
  const { tags, deleteTag } = useSkillTags()
  const { showToast } = useAppToast()
  const [pending, setPending] = useState<SkillTag | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)

  const remove = async () => {
    if (!pending || busy) return
    setBusy(true)
    try {
      if (await deleteTag(pending.id)) {
        setPending(null)
        showToast({ status: "success", title: t(`${labels}.deleted`) })
      }
    } finally {
      setBusy(false)
    }
  }

  const manage = (tag: Draft | null) => {
    setDraft(tag)
    setOpen(true)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next)
      }}
    >
      <SettingsGroup
        title={t(`${labels}.title`)}
        description={t(`${labels}.description`)}
        actions={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => manage({ name: "" })}
          >
            <PlusIcon data-icon="inline-start" />
            {t(`${labels}.add`)}
          </Button>
        }
      >
        {tags.length ? (
          <>
            <ItemGroup className="grid grid-cols-1 !gap-y-0 sm:grid-cols-2 sm:!gap-x-8">
              {tags.slice(0, previewLimit).map((tag) => (
                <Item
                  key={tag.id}
                  size="sm"
                  role="listitem"
                  className="min-w-0 flex-nowrap sm:[&:nth-child(2)]:!border-t-0"
                >
                  <ItemMedia variant="icon">
                    <TagsIcon />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle className="max-w-full" title={tag.name}>
                      <bdi className="truncate">{tag.name}</bdi>
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${tag.name} · ${t("common.more")}`}
                          />
                        }
                      >
                        <EllipsisIcon />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => manage(tag)}>
                          <PencilIcon />
                          {t(`${labels}.edit`)}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => setPending(tag)}
                        >
                          <Trash2Icon />
                          {t(`${labels}.delete`)}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
            <Button
              type="button"
              variant="link"
              className="h-12 w-full gap-1 rounded-none border-t-border text-muted-foreground hover:text-foreground hover:no-underline"
              onClick={() => manage(null)}
            >
              {t(`${labels}.manage`, { count: tags.length })}
              <ChevronRightIcon className="[[dir=rtl]_&]:rotate-180" />
            </Button>
          </>
        ) : (
          <p className="py-4 text-sm text-muted-foreground">
            {t(`${labels}.empty`)}
          </p>
        )}
      </SettingsGroup>
      <DialogContent
        data-form-layout=""
        className="gap-4 pb-3 sm:max-w-lg"
        showCloseButton={!busy}
      >
        <TagManager
          draft={draft}
          setDraft={setDraft}
          busy={busy}
          setBusy={setBusy}
          onDelete={setPending}
        />
      </DialogContent>
      <AlertDialog
        open={!!pending}
        onOpenChange={(next) => {
          if (!next && !busy) setPending(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(`${labels}.deleteDialogTitle`)}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogDescription>
            {t(`${labels}.deleteDialogDescription`, {
              tag: pending?.name ?? "",
            })}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t(`${labels}.cancel`)}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              loading={busy}
              onClick={remove}
            >
              {t(`${labels}.delete`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  )
}

function TagManager({
  draft,
  setDraft,
  busy,
  setBusy,
  onDelete,
}: {
  draft: Draft | null
  setDraft: (draft: Draft | null) => void
  busy: boolean
  setBusy: (value: boolean) => void
  onDelete: (tag: SkillTag) => void
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const { tags, addTag, renameTag } = useSkillTags()
  const [query, setQuery] = useState("")
  const [duplicate, setDuplicate] = useState(false)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const filtered = useMemo(() => filterSkillTags(tags, query), [tags, query])
  const keys = useMemo(() => filtered.map((tag) => tag.id), [filtered])
  const rows = useVirtualRows({
    keys,
    scrollElement: viewport,
    estimateSize: rowHeight,
    gap: 0,
  })

  const finishEdit = () => {
    setDraft(null)
    setDuplicate(false)
  }

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!draft || busy) return
    const name = draft.name.trim().replace(/\s+/g, " ")
    if (!name) return
    setBusy(true)
    try {
      const result = draft.id
        ? await renameTag(draft.id, name)
        : await addTag(name)
      if (result === "conflict") setDuplicate(true)
      if (result !== "saved") return
      if (!draft.id) {
        setQuery(name)
        rows.scrollToOffset(0)
      }
      finishEdit()
      showToast({ status: "success", title: t(`${labels}.saved`) })
    } finally {
      setBusy(false)
    }
  }

  const editor = draft && (
    <div className="min-w-0 flex-1">
      <form
        className="flex items-center gap-1"
        onSubmit={save}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            if (!busy) finishEdit()
          }
        }}
      >
        <Input
          id="skill-tag-name"
          className="h-9 flex-1"
          autoFocus
          required
          maxLength={32}
          aria-label={t(`${labels}.name`)}
          aria-invalid={duplicate}
          placeholder={t(`${labels}.namePlaceholder`)}
          value={draft.name}
          disabled={busy}
          onChange={(event) => {
            setDraft({ ...draft, name: event.target.value })
            setDuplicate(false)
          }}
        />
        <Button
          size="icon-sm"
          type="submit"
          loading={busy}
          disabled={busy || !draft.name.trim()}
          aria-label={t(draft.id ? `${labels}.save` : `${labels}.create`)}
        >
          {!busy && <CheckIcon />}
        </Button>
        <Button
          size="icon-sm"
          type="button"
          variant="ghost"
          disabled={busy}
          aria-label={t(`${labels}.cancel`)}
          onClick={finishEdit}
        >
          <XIcon />
        </Button>
      </form>
      {duplicate && (
        <p className="pt-1 text-xs text-destructive" role="alert">
          {t(`${labels}.duplicate`)}
        </p>
      )}
    </div>
  )

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {t(
            draft && !draft.id ? `${labels}.addDialogTitle` : `${labels}.title`
          )}
          <Badge
            variant="secondary"
            className="tabular-nums"
            aria-live="polite"
          >
            {query.trim() ? `${filtered.length} / ${tags.length}` : tags.length}
          </Badge>
        </DialogTitle>
      </DialogHeader>
      <div className="flex shrink-0 items-center gap-2">
        {draft && !draft.id ? (
          editor
        ) : (
          <>
            <div className="relative min-w-0 flex-1">
              <SearchIcon aria-hidden="true" className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                className="ps-8"
                aria-label={t("pages.skills.searchTagsPlaceholder")}
                placeholder={t("pages.skills.searchTagsPlaceholder")}
                value={query}
                disabled={!!draft}
                onChange={(event) => {
                  setQuery(event.target.value)
                  rows.scrollToOffset(0)
                }}
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              disabled={!!draft}
              onClick={() =>
                setDraft({
                  name: filtered.length ? "" : query.trim().slice(0, 32),
                })
              }
            >
              <PlusIcon data-icon="inline-start" />
              {t(`${labels}.add`)}
            </Button>
          </>
        )}
      </div>
      <div
        ref={setViewport}
        className="-mx-2 max-h-[55dvh] min-h-0 overflow-y-auto overscroll-contain"
        style={{ height: Math.min(Math.max(tags.length, 2), 9) * rowHeight }}
      >
        {filtered.length ? (
          <div
            role="list"
            className="relative"
            style={{ height: rows.totalSize }}
            onFocusCapture={rows.onFocusCapture}
            onBlurCapture={rows.onBlurCapture}
          >
            {rows.items.map((row) => {
              const tag = filtered[row.index]
              return (
                <div
                  key={tag.id}
                  ref={rows.measureElement}
                  role="listitem"
                  aria-posinset={row.index + 1}
                  aria-setsize={filtered.length}
                  data-virtual-key={tag.id}
                  data-index={row.index}
                  className="group/tag absolute inset-x-0 top-0 flex min-h-12 items-center gap-1 rounded-lg px-2 py-1 focus-within:bg-muted/60 hover:bg-muted/60"
                  style={{ transform: `translateY(${row.start}px)` }}
                >
                  {draft?.id === tag.id ? (
                    editor
                  ) : (
                    <>
                      <button
                        type="button"
                        className="flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-md text-start focus-visible:outline-ring"
                        title={tag.name}
                        aria-label={t(`${labels}.editLabel`, { tag: tag.name })}
                        disabled={!!draft}
                        onClick={() => setDraft(tag)}
                      >
                        <bdi className="truncate">{tag.name}</bdi>
                        <PencilIcon className={`mx-2 size-4 shrink-0 text-muted-foreground ${actionVisibility}`} />
                      </button>
                      <Button
                        type="button"
                        aria-label={t(`${labels}.deleteLabel`, {
                          tag: tag.name,
                        })}
                        variant="ghost"
                        size="icon-sm"
                        className={`text-muted-foreground hover:text-destructive ${actionVisibility}`}
                        disabled={!!draft}
                        onClick={() => onDelete(tag)}
                      >
                        <Trash2Icon />
                      </Button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <p
            role="status"
            className="py-6 text-center text-sm text-muted-foreground"
          >
            {t(tags.length ? "pages.skills.noMatchingTags" : `${labels}.empty`)}
          </p>
        )}
      </div>
    </>
  )
}

import { useEffect, useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, Copy01Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useAppToast } from '@/components/animated-toast-provider'
import { writeClipboard } from '@/lib/clipboard'
import { beginDeviceAuthorization } from '@/lib/workspace-oauth'
import { categories, defaultBillingFilters, formatBillingDate, formatCredits, pageCount, type CreditEntry, type EntriesIssue } from '@/lib/credit-history'
import type { useCreditHistory } from './use-credit-history'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type History = ReturnType<typeof useCreditHistory>

/** 说明跟随字段标题，正文只保留数据与需要处理的状态。 */
function HintLabel({ label, hint }: { label: string; hint: ReactNode }) {
  const { t } = useTranslation('creditHistory')
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="size-5 text-muted-foreground" aria-label={t('explain', { label })} />}>
          <HugeiconsIcon icon={InformationCircleIcon} size={13} />
        </TooltipTrigger>
        <TooltipContent align="start" className="max-w-[min(22rem,calc(100vw-2rem))] leading-relaxed">{hint}</TooltipContent>
      </Tooltip>
    </span>
  )
}

function FilterSelect<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange(value: T): void }) {
  const id = useId()
  return (
    <div className="flex flex-col min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">{label}</Label>
      <Select value={value} items={options} onValueChange={v => { if (v !== null) onChange(v) }}>
        <SelectTrigger id={id} className="billing-filter-select w-full" size="sm"><SelectValue /></SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">{options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  )
}

function BillingFiltersForm({ filters, setFilters }: Pick<History, "filters" | "setFilters">) {
  const { t } = useTranslation('creditHistory')
  const [search, setSearch] = useState(filters.content)
  const searchId = useId(), fromId = useId(), untilId = useId()
  useEffect(() => { setSearch(filters.content) }, [filters.content])
  useEffect(() => {
    if (search === filters.content) return
    const timer = setTimeout(() => setFilters({ content: search }), 300)
    return () => clearTimeout(timer)
  }, [search, filters.content, setFilters])
  const items = <T extends string>(values: readonly T[], prefix: string) => values.map(value => ({ value, label: t(prefix + value) }))
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 history-filters">
        <FilterSelect label={t('period')} value={filters.period} options={items(['today', '7d', '30d', 'all', 'custom'] as const, 'periods.')} onChange={period => setFilters({ period })} />
        <div className="flex flex-col min-w-0 gap-1.5">
          <Label htmlFor={searchId} className="text-xs font-normal text-muted-foreground">{t('item')}</Label>
          <Input id={searchId} type="search" className="h-8" value={search} placeholder={t('search')} onChange={e => setSearch(e.target.value)} />
        </div>
        <FilterSelect label={t('category')} value={filters.category} options={items(['all', ...categories] as const, 'categories.')} onChange={category => setFilters({ category })} />
        <FilterSelect label={t('entryType')} value={filters.entryType} options={items(['all', 'charge', 'refund'] as const, 'entryTypes.')} onChange={entryType => setFilters({ entryType })} />
      </div>
      {filters.period === 'custom' && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5"><Label htmlFor={fromId} className="text-xs font-normal text-muted-foreground">{t('from')}</Label><Input id={fromId} type="date" value={filters.from} onChange={e => setFilters({ from: e.target.value })} /></div>
        <div className="flex flex-col gap-1.5"><Label htmlFor={untilId} className="text-xs font-normal text-muted-foreground">{t('until')}</Label><Input id={untilId} type="date" value={filters.until} onChange={e => setFilters({ until: e.target.value })} /></div>
      </div>}
    </div>
  )
}

function Detail({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="grid gap-1 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-all select-text">{children}</dd></div>
}

function EntryRow({ entry }: { entry: CreditEntry }) {
  const { t, i18n } = useTranslation('creditHistory')
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const { showToast } = useAppToast()
  const delta = formatCredits(entry.credit_delta, i18n.language, true)
  return (
    <>
      <TableRow className="cursor-pointer [&_td]:select-text" onClick={event => {
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && (event.currentTarget.contains(selection.anchorNode) || event.currentTarget.contains(selection.focusNode))) return
        setOpen(!open)
      }}>
        <TableCell className="w-40 ps-4 text-xs text-muted-foreground history-time-column">
          <time dateTime={entry.occurred_at}>{formatBillingDate(entry.occurred_at, i18n.language)}</time>
        </TableCell>
        <TableCell className="min-w-32 whitespace-normal py-3 history-item">
          <bdi>{entry.item_name}</bdi>
          {entry.entry_type === 'refund' && <Badge variant="outline" className="ms-2">{t('entryTypes.refund')}</Badge>}
          <time className="mt-1 block text-xs text-muted-foreground history-inline-time" dateTime={entry.occurred_at}>{formatBillingDate(entry.occurred_at, i18n.language)}</time>
        </TableCell>
        <TableCell className="w-16 history-category"><Badge variant="secondary">{t(`categories.${entry.category}`, { defaultValue: entry.category })}</Badge></TableCell>
        <TableCell className="text-end tabular-nums"><bdi dir="ltr">{delta}</bdi></TableCell>
        <TableCell className="w-10 pe-3">
          <Button type="button" variant="ghost" size="icon-xs" aria-label={t('entryLabel', { name: entry.item_name, delta })} aria-expanded={open} aria-controls={open ? detailId : undefined} onClick={event => { event.stopPropagation(); setOpen(!open) }}>
            <HugeiconsIcon icon={ArrowRight01Icon} size={14} className={open ? 'rotate-90' : 'rtl:rotate-180'} />
          </Button>
        </TableCell>
      </TableRow>
      {open && <TableRow className="bg-muted/20 hover:bg-muted/20">
        <TableCell colSpan={5} className="whitespace-normal p-4">
          <dl id={detailId} className="space-y-2 text-xs">
            <Detail label={t('occurredAt')}>{formatBillingDate(entry.occurred_at, i18n.language, true)}</Detail>
            <Detail label={t('category')}>{t(`categories.${entry.category}`, { defaultValue: entry.category })}</Detail>
            <Detail label={t('entryType')}>{t(`entryTypes.${entry.entry_type}`, { defaultValue: entry.entry_type })}</Detail>
            <Detail label={t('delta')}><bdi dir="ltr">{delta}</bdi></Detail>
            <Detail label={<HintLabel label={t('balanceAfter')} hint={t('balanceAfterHint')} />}><bdi dir="ltr">{formatCredits(entry.balance_after, i18n.language)}</bdi></Detail>
            {entry.mode && <Detail label={t('mode')}>{t(`modes.${entry.mode}`, { defaultValue: entry.mode })}</Detail>}
            {entry.transaction_id && <Detail label={t('transaction')}>
              <bdi dir="ltr" className="font-mono">{entry.transaction_id}</bdi>
              <Button variant="ghost" size="icon-xs" className="ms-1" aria-label={t('copyTransaction')} title={t('copyTransaction')} onClick={async () => {
                try { await writeClipboard(entry.transaction_id!); showToast({ status: 'success', title: t('copied') }) }
                catch { showToast({ status: 'error', title: t('copyFailed') }) }
              }}><HugeiconsIcon icon={Copy01Icon} size={14} /></Button>
            </Detail>}
          </dl>
        </TableCell>
      </TableRow>}
    </>
  )
}


export function CreditHistory({ history, user, onRetry }: { history: History; user: string; onRetry(): void }) {
  const { t, i18n } = useTranslation('creditHistory')
  const { showToast } = useAppToast()
  const [authorizing, setAuthorizing] = useState(false)
  const { entries, loading: entriesLoading, issue, stale, filters, page, setFilters, setPage, refresh } = history
  const pages = entries ? pageCount(entries.total) : page
  const filtered = filters.content.trim() || filters.category !== 'all' || filters.entryType !== 'all' || filters.period !== '30d'
  async function authorize() {
    setAuthorizing(true)
    try { location.assign(await beginDeviceAuthorization(user)) }
    catch { setAuthorizing(false); showToast({ status: 'error', title: t('errors.unavailable') }) }
  }
  const error = issue && <HistoryError issue={issue} disabled={entriesLoading || authorizing} retry={onRetry} authorize={() => void authorize()} />
  return (
      <section className="credit-history mt-3 min-w-0 space-y-4" aria-label={t('entries')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium"><HintLabel label={t('entries')} hint={t('entriesHint')} /></h3>
          {stale && entries && <Button variant="link" size="sm" className="h-auto p-0 text-xs" disabled={entriesLoading} onClick={refresh}>{t('recordsUpdated')}</Button>}
        </div>
        <BillingFiltersForm filters={filters} setFilters={setFilters} />
        {Boolean(entries?.items.length) && error}
        {entriesLoading && entries && <span role="status" className="sr-only">{t('loading')}</span>}
        <div className="overflow-hidden rounded-lg border" aria-busy={entriesLoading}>
          <Table aria-label={t('entries')}>
            <TableHeader>
              <TableRow className="bg-muted/30 hover:bg-muted/30">
                <TableHead className="ps-4 text-start text-xs font-normal text-muted-foreground history-time-column">{t('time')}</TableHead>
                <TableHead className="text-start text-xs font-normal text-muted-foreground history-item">{t('item')}</TableHead>
                <TableHead className="text-start text-xs font-normal text-muted-foreground history-category">{t('category')}</TableHead>
                <TableHead className="text-end text-xs font-normal text-muted-foreground">{t('delta')}</TableHead>
                <TableHead className="w-10"><span className="sr-only">{t('details')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries?.items.length ? entries.items.map(entry => <EntryRow key={entry.id} entry={entry} />) : <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="whitespace-normal px-4 py-10">
                  {error ? error :
                    <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                      <p>{t(entries ? 'empty' : 'loading')}</p>
                      {entries && filtered && <Button variant="link" size="sm" onClick={() => setFilters(defaultBillingFilters())}>{t('clearFilters')}</Button>}
                    </div>}
                </TableCell>
              </TableRow>}
            </TableBody>
          </Table>
        </div>
        {entries && <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>{t('total', { count: entries.total })}</span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon-sm" aria-label={t('previous')} disabled={entriesLoading || page <= 1} onClick={() => setPage(page - 1)}><HugeiconsIcon icon={ArrowLeft01Icon} size={14} className="rtl:rotate-180" /></Button>
            <bdi dir="ltr" className="tabular-nums">{page.toLocaleString(i18n.language)} / {pages.toLocaleString(i18n.language)}</bdi>
            <Button variant="outline" size="icon-sm" aria-label={t('next')} disabled={entriesLoading || page >= pages} onClick={() => setPage(page + 1)}><HugeiconsIcon icon={ArrowRight01Icon} size={14} className="rtl:rotate-180" /></Button>
          </div>
        </div>}
      </section>
  )
}

function HistoryError({ issue, disabled, retry, authorize }: { issue: EntriesIssue; disabled: boolean; retry(): void; authorize(): void }) {
  const { t } = useTranslation('creditHistory')
  return <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
    <span>{t('errors.' + issue)}</span>
    {issue !== 'invalid_dates' && issue !== 'search_too_long' && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={issue === 'unauthorized' ? authorize : retry}>{t(issue === 'unauthorized' ? 'signIn' : 'retry')}</Button>}
  </div>
}

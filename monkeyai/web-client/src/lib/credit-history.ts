import { CREDIT_HISTORY_CACHE_KEY, restoreDeviceGrant } from './workspace-oauth.ts'

export const categories = ['model', 'tool', 'image', 'environment', 'other'] as const
export const pageSize = 20
export const pageCount = (total: number) => Math.max(1, Math.min(100_000, Math.ceil(total / pageSize)))

/** 整数部分可以超过安全整数范围。小数单独排版，保留前导零和当地数字。 */
function creditParts(whole: bigint, digits: string, sign: '' | '+' | '−', locale: string) {
  const formatter = new Intl.NumberFormat(locale, { signDisplay: sign === '+' ? 'always' : 'auto' })
  const value = sign === '−' ? (whole === 0n ? -0 : -whole) : whole
  const integer = formatter.formatToParts(value).map(part => part.type === 'minusSign' ? '−' : part.value).join('')
  if (!digits) return { integer, fraction: '' }
  const fraction = new Intl.NumberFormat(locale, { minimumFractionDigits: digits.length, maximumFractionDigits: digits.length })
    .formatToParts(Number('0.' + digits)).filter(part => part.type === 'decimal' || part.type === 'fraction').map(part => part.value).join('')
  return { integer, fraction }
}

export function formatCredits(value: string, locale: string, signed = false): string {
  // 估价由单价乘规格得到，整数位数可以超过单笔账务字段的上限。
  const match = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return value
  const whole = BigInt(match[2]!)
  const digits = (match[3] ?? '').replace(/0+$/, '')
  const nonzero = whole !== 0n || digits.length > 0
  const sign = nonzero && match[1] ? '−' : nonzero && signed ? '+' : ''
  const { integer, fraction } = creditParts(whole, digits, sign, locale)
  return integer + fraction
}

export function formatBillingDate(value: string, locale: string, precise = false): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(precise ? { second: '2-digit', timeZoneName: 'short' } as const : {}) }).format(date)
}

export interface BillingFilters {
  period: 'today' | '7d' | '30d' | 'all' | 'custom'
  content: string
  category: typeof categories[number] | 'all'
  entryType: 'charge' | 'refund' | 'all'
  from: string
  until: string
}
export const defaultBillingFilters = (): BillingFilters => ({ period: '30d', content: '', category: 'all', entryType: 'all', from: '', until: '' })

function localDate(value: string): Date {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) throw new Error('invalid_dates')
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year!, month! - 1, day!)
  if (date.getFullYear() !== year || date.getMonth() !== month! - 1 || date.getDate() !== day) throw new Error('invalid_dates')
  return date
}

/** 本地日历的日界，不能用固定的 24 小时跨越夏令时。 */
export function creditEntriesQuery(filters: BillingFilters, page = 1, now = new Date()) {
  const content = filters.content.trim()
  if (new TextEncoder().encode(content).length > 200) throw new Error('search_too_long')
  const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
  if (content) query.set('content', content)
  if (filters.category !== 'all') query.set('category', filters.category)
  if (filters.entryType !== 'all') query.set('entry_type', filters.entryType)
  if (filters.period !== 'all') {
    const start = filters.period === 'custom' ? localDate(filters.from) : new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const end = filters.period === 'custom' ? localDate(filters.until) : new Date(now.getFullYear(), now.getMonth(), now.getDate())
    end.setDate(end.getDate() + 1)
    if (filters.period === '7d') start.setDate(start.getDate() - 6)
    if (filters.period === '30d') start.setDate(start.getDate() - 29)
    if (start >= end) throw new Error('invalid_dates')
    query.set('from', start.toISOString())
    query.set('until', end.toISOString())
  }
  return query
}


export interface CreditEntry {
  id: string
  transaction_id: string | null
  entry_type: string
  category: string
  item_name: string
  credit_delta: string
  balance_after: string
  mode: string
  occurred_at: string
}
export interface EntriesPage { items: CreditEntry[]; total: number }
export type EntriesIssue = 'invalid_dates' | 'search_too_long' | 'entriesUnsupported' | 'unauthorized' | 'forbidden' | 'unavailable' | 'invalid_response'

function shortText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length > 0 && new TextEncoder().encode(v).length <= max
}
function amount(v: unknown): v is string {
  return typeof v === 'string' && /^-?\d{1,18}(?:\.\d{1,6})?$/.test(v)
}
function readEntry(value: unknown): CreditEntry | null {
  if (!value || typeof value !== 'object') return null
  const { id, transaction_id, entry_type, category, item_name, credit_delta, balance_after, mode, occurred_at } = value as Record<string, unknown>
  if (!shortText(id, 128) || !shortText(entry_type, 64) || !amount(balance_after) || !amount(credit_delta) ||
    typeof occurred_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(occurred_at) || !Number.isFinite(Date.parse(occurred_at))) return null
  if (/[1-9]/.test(credit_delta) && ((entry_type === 'charge' && !credit_delta.startsWith('-')) || (entry_type === 'refund' && credit_delta.startsWith('-')))) return null
  return { id, transaction_id: shortText(transaction_id, 128) ? transaction_id : null, entry_type,
    category: shortText(category, 64) ? category : 'other', item_name: typeof item_name === 'string' ? item_name : '',
    credit_delta, balance_after, mode: shortText(mode, 64) ? mode : '', occurred_at }
}
export function readEntriesPage(data: unknown, expectedPage: number): EntriesPage {
  if (!data || typeof data !== 'object') throw new Error('invalid_response')
  const { items, total, page, page_size } = data as Record<string, unknown>
  if (!Array.isArray(items) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
    page !== expectedPage || page_size !== pageSize || items.length > pageSize || items.length > total) throw new Error('invalid_response')
  const rows = items.map(readEntry).filter((row): row is CreditEntry => row !== null)
  if ((items.length && !rows.length) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('invalid_response')
  return { items: rows, total }
}
// 仅保存默认查询的第一页，不把筛选词和浏览过的流水页累积在浏览器中。
export function lastCreditHistory(user: string, now = new Date()): EntriesPage | null {
  try {
    const raw = sessionStorage.getItem(CREDIT_HISTORY_CACHE_KEY)
    if (!raw) return null
    const saved = JSON.parse(raw)
    const expected = creditEntriesQuery(defaultBillingFilters(), 1, now).toString()
    if (saved?.user !== user || saved.query !== expected || !restoreDeviceGrant(user)) return null
    return readEntriesPage(saved.data, 1)
  } catch { return null }
}

export function rememberCreditHistory(user: string, filters: BillingFilters, page: number, data: EntriesPage, now: Date) {
  if (page !== 1) return
  const query = creditEntriesQuery(filters, page, now).toString()
  if (query !== creditEntriesQuery(defaultBillingFilters(), 1, now).toString()) return
  try {
    sessionStorage.setItem(CREDIT_HISTORY_CACHE_KEY, JSON.stringify({ user, query, data: { ...data, page, page_size: pageSize } }))
  } catch { /* 缓存不可用不影响本次查询。 */ }
}

export function forgetCreditHistory() {
  try { sessionStorage.removeItem(CREDIT_HISTORY_CACHE_KEY) } catch { /* 浏览器禁用了存储。 */ }
}

export async function fetchEntries(user: string, filters: BillingFilters, page: number, signal: AbortSignal, now = new Date()) {
  const query = creditEntriesQuery(filters, page, now)
  const token = restoreDeviceGrant(user)?.token
  if (!token) throw new Error('unauthorized')
  const response = await fetch('/api/v1/billing/entries?' + query, {
    headers: { Authorization: 'Bearer ' + token }, credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
  })
  if (!response.ok) throw new Error(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' :
    [404, 501].includes(response.status) ? 'entriesUnsupported' : 'unavailable')
  let data: unknown
  try { data = await response.json() } catch { throw new Error('invalid_response') }
  signal.throwIfAborted()
  if (restoreDeviceGrant(user)?.token !== token) throw new Error('unauthorized')
  return readEntriesPage(data, page)
}
export function entriesIssue(err: unknown): EntriesIssue {
  const expected: EntriesIssue[] = ['invalid_dates', 'search_too_long', 'entriesUnsupported', 'unauthorized', 'forbidden', 'invalid_response']
  return err instanceof Error && expected.includes(err.message as EntriesIssue) ? err.message as EntriesIssue : 'unavailable'
}

import assert from 'node:assert/strict'
import test from 'node:test'
import { creditEntriesQuery, defaultBillingFilters, fetchEntries, formatCredits, lastCreditHistory, pageCount, readEntriesPage, rememberCreditHistory } from '../src/lib/credit-history.ts'
import { clearDeviceGrant, CREDIT_HISTORY_CACHE_KEY, saveDeviceGrant } from '../src/lib/workspace-oauth.ts'

const filters = defaultBillingFilters()
const refund = { id: 'r', transaction_id: null, entry_type: 'refund', category: 'environment', item_name: '云电脑',
  credit_delta: '0.000001', balance_after: '999999999999999999.999999', mode: 'remote', occurred_at: '2026-12-02T10:11:12+08:00' }
const responsePage = { page: 1, page_size: 20, total: 1, items: [refund] }

test('相对时间和自定义区间使用本地日界，结束日期含全天', () => {
  const now = new Date(2026, 0, 2, 12)
  for (const [period, start] of [['today', new Date(2026, 0, 2)], ['7d', new Date(2025, 11, 27)], ['30d', new Date(2025, 11, 4)]]) {
    const q = creditEntriesQuery({ ...filters, period }, 1, now)
    assert.equal(q.get('from'), start.toISOString())
    assert.equal(q.get('until'), new Date(2026, 0, 3).toISOString())
  }
  const custom = (from, until) => creditEntriesQuery({ ...filters, period: 'custom', from, until })
  assert.equal(custom('2026-03-08', '2026-03-08').get('until'), new Date(2026, 2, 9).toISOString())
  for (const dates of [['', ''], ['2026-02-30', '2026-03-01'], ['2026-12-02', '2026-12-01']]) {
    assert.throws(() => custom(...dates), /invalid_dates/)
  }
})

test('服务端筛选不传默认值；搜索按 UTF-8 字节数而非字符数限制', () => {
  const q = creditEntriesQuery({ ...filters, period: 'all', content: ' 中文 & ? ', category: 'tool', entryType: 'refund' }, 2)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(q.toString())), { page: '2', page_size: '20', content: '中文 & ?', category: 'tool', entry_type: 'refund' })
  assert.ok(!creditEntriesQuery(filters).has('category'))
  assert.doesNotThrow(() => creditEntriesQuery({ ...filters, content: '汉'.repeat(66) + 'ab' }))
  assert.throws(() => creditEntriesQuery({ ...filters, content: '汉'.repeat(67) }), /search_too_long/)
})

test('精确保留微额和超出安全整数范围的金额，零值不带方向', () => {
  assert.equal(formatCredits(refund.credit_delta, 'zh-CN', true), '+0.000001')
  assert.equal(formatCredits(refund.balance_after, 'zh-CN'), '999,999,999,999,999,999.999999')
  assert.equal(formatCredits('-0.001200', 'zh-CN', true), '−0.0012')
  assert.equal(formatCredits('-0.000000', 'zh-CN', true), '0')
})

test('校验服务端页码、总数与流水，同时保留可显示的未知枚举', () => {
  const future = { ...refund, id: 'f', entry_type: 'adjustment', category: 'audio', mode: 'future' }
  const items = [refund, { ...refund, id: 'bad', credit_delta: '-1' }, future]
  assert.deepEqual(readEntriesPage({ ...responsePage, total: 3, items }, 1), { total: 3, items: [refund, future] })
  for (const bad of [{ page: 2 }, { page_size: 30 }, { total: 0 }, { items: null }, { total: 2, items: [refund, refund] }, { items: [{ ...refund, balance_after: 1.1 }] }]) {
    assert.throws(() => readEntriesPage({ ...responsePage, ...bad }, 1), /invalid_response/)
  }
  assert.equal(pageCount(0), 1); assert.equal(pageCount(21), 2); assert.equal(pageCount(3_000_000), 100_000)
})

function withStorage(t) {
  const storage = new Map()
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k),
  } })
  t.after(() => { if (prev) Object.defineProperty(globalThis, 'sessionStorage', prev); else delete globalThis.sessionStorage })
  return storage
}

test('恢复本账号当日默认首页，后续翻页或搜索不会覆盖它，真实空结果可以覆盖', t => {
  withStorage(t)
  const today = new Date(2026, 11, 5, 14)
  saveDeviceGrant('alice', { token: 'unit-test', expiresAt: Date.now() + 60_000 })
  const result = readEntriesPage(responsePage, 1)
  rememberCreditHistory('alice', filters, 1, result, today)
  const empty = { total: 0, items: [] }
  rememberCreditHistory('alice', filters, 2, empty, today)
  rememberCreditHistory('alice', { ...filters, content: '另一笔' }, 1, empty, today)
  assert.equal(lastCreditHistory('bob', today), null)
  assert.equal(lastCreditHistory('alice', new Date(2026, 11, 6)), null)
  assert.deepEqual(lastCreditHistory('alice', today), result)
  rememberCreditHistory('alice', filters, 1, empty, today)
  assert.deepEqual(lastCreditHistory('alice', today), empty)
})

test('注销、换授权和无效缓存都不再预显流水', t => {
  const storage = withStorage(t)
  const now = new Date()
  const grant = () => saveDeviceGrant('alice', { token: 'unit-test', expiresAt: Date.now() + 60_000 })
  const save = () => rememberCreditHistory('alice', filters, 1, readEntriesPage(responsePage, 1), now)
  grant(); save(); clearDeviceGrant()
  assert.equal(storage.has(CREDIT_HISTORY_CACHE_KEY), false)
  grant(); save(); grant()
  assert.equal(lastCreditHistory('alice', now), null)
  save(); storage.delete('monkeyai.web.device-grant')
  assert.equal(lastCreditHistory('alice', now), null)
  grant(); save()
  const value = JSON.parse(storage.get(CREDIT_HISTORY_CACHE_KEY))
  value.data.page_size = -1
  storage.set(CREDIT_HISTORY_CACHE_KEY, JSON.stringify(value))
  assert.equal(lastCreditHistory('alice', now), null)
  storage.set(CREDIT_HISTORY_CACHE_KEY, '{')
  assert.equal(lastCreditHistory('alice', now), null)
})

test('记录接口只用当前账号的工作台授权；不把服务端正文显示给用户', async t => {
  withStorage(t)
  const signal = new AbortController().signal
  const load = () => fetchEntries('alice', { ...filters, period: 'all' }, 1, signal)
  const grant = user => saveDeviceGrant(user, { token: 'unit-test', expiresAt: Date.now() + 60_000 })
  const request = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/v1/billing/entries?page=1&page_size=20')
    assert.deepEqual(init, { headers: { Authorization: 'Bearer unit-test' }, credentials: 'omit', redirect: 'error', cache: 'no-store', signal })
    return Response.json(responsePage)
  })
  grant('bob'); await assert.rejects(load(), /unauthorized/); assert.equal(request.mock.callCount(), 0)
  grant('alice'); assert.deepEqual(await load(), { total: 1, items: [refund] })
  for (const [status, message] of [[401, 'unauthorized'], [403, 'forbidden'], [404, 'entriesUnsupported'], [501, 'entriesUnsupported'], [503, 'unavailable'], [200, 'invalid_response']]) {
    request.mock.mockImplementationOnce(() => new Response('不应显示的响应', { status }))
    await assert.rejects(load(), { message })
  }
})

import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import {
  createTaskPreview,
  summarizeTaskPreview,
  taskOutcomes,
  taskPreviewModels,
  createSessionOverviewFixture,
  emptySessionOverviewFixture,
} from "./fixtures/task-analysis.ts"

const executablePath = process.env.CHROME_BIN
if (!executablePath) throw new Error("请设置 CHROME_BIN；先执行 npm run build")
const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const routePath = "/admin/statistics/sessions"
const overviewPath =
  "/api/admin/v1/statistics/session-reporting/sessions/overview"
const now = new Date("2026-11-03T12:00:00Z")
const turns = createTaskPreview(now)
const apiOverview = createSessionOverviewFixture(now)
const emptyOverview = emptySessionOverviewFixture(now)
const serverOverview = {
  ...emptyOverview,
  active_by_range: { 7: 10, 30: 10, 90: 10 },
  hours: emptyOverview.hours.map((row, index) =>
    index === 0
      ? { ...row, new_sessions: 2, active_sessions: 10, messages: 25 }
      : row
  ),
  total_sessions: 100,
  new_sessions_24h: 2,
  active_sessions_24h: 10,
  total_messages: 1000,
  last_24h: {
    ...emptyOverview.last_24h,
    messages: 25,
    outcomes: { ...emptyOverview.last_24h.outcomes, complete: 25 },
    duration_seconds: { average: 0, p10: 0, p90: 0 },
    messages_per_session: { average: 2.5, p10: 1, p90: 4 },
    models: [{ id: null, name: null, messages: 25 }],
  },
  days: emptyOverview.days.map((day, index) =>
    index === 89
      ? { ...day, new_sessions: 2, active_sessions: 10, messages: 25 }
      : day
  ),
}
const recentTurns = turns.filter(
  (turn) =>
    Date.parse(turn.startedAt) >= now.getTime() - 86_400_000 &&
    Date.parse(turn.startedAt) < now.getTime()
)
const last24h = recentTurns.length
const rankedModels = taskPreviewModels
  .map((model) => ({
    id: model.id,
    total: recentTurns.filter((turn) => turn.modelId === model.id).length,
  }))
  .filter((model) => model.total > 0)
  .sort((a, b) => b.total - a.total)
const expected24h = summarizeTaskPreview(recentTurns)
const sessionMessageCounts = [
  ...new Set(recentTurns.map((turn) => turn.taskId)),
]
  .map((id) => recentTurns.filter((turn) => turn.taskId === id).length)
  .sort((a, b) => a - b)
const messageMetricLabels = ["平均消息数", "P10 消息数", "P90 消息数"]
const browser = await chromium.launch({
  executablePath,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
})
try {
  for (const [width, theme] of [
    [1440, "light"],
    [1440, "dark"],
    [390, "dark"],
    [320, "light"],
  ]) {
    if (process.env.WIDTH && Number(process.env.WIDTH) !== width) continue
    const page = await browser.newPage({
      viewport: { width, height: 1000 },
      locale: "zh-CN",
      timezoneId: process.env.BROWSER_TIMEZONE || "Asia/Shanghai",
      reducedMotion: "reduce",
    })
    page.setDefaultTimeout(15000)
    await page.clock.setFixedTime(now)
    await page.addInitScript((theme) => {
      localStorage.setItem("monkeyai-admin-language", "zh-CN")
      localStorage.setItem("theme", theme)
    }, theme)
    const errors = [],
      apiRequests = []
    let mode = "success"
    let releaseOverview
    const overviewReady = new Promise((resolve) => {
      releaseOverview = resolve
    })
    page.on("pageerror", (error) => errors.push(error.message))
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url())
      if (url.pathname.startsWith("/api/")) {
        apiRequests.push(url.pathname)
        assert.equal(request.method(), "GET")
        if (url.pathname === "/api/admin/v1/statistics/groups")
          return route.fulfill({ json: { items: [] } })
        if (url.pathname === overviewPath) {
          assert.equal(url.search, "")
          await overviewReady
          if (mode === "error")
            return route.fulfill({
              status: 503,
              json: {
                error: {
                  code: "test_statistics_unavailable",
                  message: "测试统计暂不可用",
                },
              },
            })
          return route.fulfill({
            json:
              mode === "empty"
                ? emptyOverview
                : mode === "server"
                  ? serverOverview
                  : apiOverview,
          })
        }
        let body = {}
        if (url.pathname.endsWith("/session"))
          body = {
            authenticated: true,
            user: {
              id: "admin",
              name: "管理员",
              role: "admin",
              status: "active",
            },
          }
        else if (url.pathname.endsWith("/branding"))
          body = { product_name: "百智办公" }
        else if (url.pathname.endsWith("/license/status"))
          body = { state: "valid" }
        assert(
          !url.pathname.includes("/statistics/"),
          `unexpected analytics API: ${url.pathname}`
        )
        return route.fulfill({ json: body })
      }
      const requested = path.resolve(dist, `.${url.pathname}`)
      const exists =
        requested.startsWith(dist) &&
        (await stat(requested).catch(() => null))?.isFile()
      const file = exists ? requested : path.join(dist, "index.html")
      const mime = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
        ".png": "image/png",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
      }
      return route.fulfill({
        contentType: mime[path.extname(file)] || "application/octet-stream",
        body: await readFile(file),
      })
    })
    try {
      await page.goto(`http://task-preview.test${routePath}`)
      await page.getByRole("status", { name: "正在加载累计会话" }).waitFor()
      const card = (name) => page.getByRole("group", { name, exact: true })
      const region = (name) => page.getByRole("region", { name, exact: true })
      assert.equal(await card("累计会话").count(), 0)
      releaseOverview()
      await region("消息结果").waitFor()
      assert.equal(await page.getByText("示例数据", { exact: true }).count(), 0)
      assert.equal(
        await page.getByRole("combobox", { name: "筛选模型" }).count(),
        0
      )
      const number = new Intl.NumberFormat("zh-CN")
      const metric = (label) =>
        page
          .locator("dt")
          .filter({ hasText: new RegExp("^" + label + "$") })
          .locator("xpath=following-sibling::dd")
      const readMetric = (label) => metric(label).innerText()
      const checkTotals = async (data) => {
        for (const [label, value] of [
          ["累计会话", data.total_sessions],
          ["累计消息", data.total_messages],
        ]) {
          await card(label).locator("strong").waitFor()
          assert.equal(
            await card(label).locator("strong").getAttribute("title"),
            number.format(value)
          )
        }
      }
      const checkWindow = async (days, data) => {
        const period = days === 1 ? "近 24 小时" : "近 " + days + " 天"
        await page.getByLabel("时间范围", { exact: true }).click()
        await page.getByRole("option", { name: period, exact: true }).click()
        await region(period + "会话指标").waitFor()
        const rows = days === 1 ? data.hours : data.days.slice(-days)
        for (const [label, value] of [
          [
            "新建会话",
            days === 1
              ? data.new_sessions_24h
              : rows.reduce((n, r) => n + r.new_sessions, 0),
          ],
          [
            "活跃会话",
            days === 1 ? data.active_sessions_24h : data.active_by_range[days],
          ],
          [
            "新建消息",
            days === 1
              ? data.last_24h.messages
              : rows.reduce((n, r) => n + r.messages, 0),
          ],
        ])
          assert.equal(
            await metric(label).locator("strong").getAttribute("title"),
            number.format(value)
          )
        for (const [name, fields] of [
          ["新建消息趋势", ["messages"]],
          ["会话趋势", ["new_sessions", "active_sessions"]],
        ]) {
          const chart = region(name)
          await chart.getByText(period, { exact: true }).waitFor()
          await page.waitForFunction(
            ([name, count]) =>
              document
                .querySelector('[role="region"][aria-label="' + name + '"]')
                ?.querySelectorAll(".recharts-bar-rectangle").length === count,
            [
              name,
              rows.reduce(
                (n, row) => n + fields.filter((key) => row[key] > 0).length,
                0
              ),
            ]
          )
        }
      }
      await checkTotals(apiOverview)
      await region("近 30 天会话指标").waitFor()
      await checkWindow(90, apiOverview)
      await checkWindow(7, apiOverview)
      await checkWindow(1, apiOverview)
      if (width >= 1024) {
        const bounds = await Promise.all(
          [
            card("累计会话"),
            card("累计消息"),
            region("近 24 小时会话指标"),
          ].map((c) => c.boundingBox())
        )
        assert(bounds.every((b) => Math.abs(b.y - bounds[0].y) <= 1))
      }
      for (const label of ["活跃会话数", "消息次数"])
        assert.equal(
          await page.getByRole("region", { name: label, exact: true }).count(),
          0
        )
      const displayDuration = (value) => {
        const seconds = Math.round(value)
        const minutes = Math.floor(seconds / 60)
        const rest = seconds % 60
        return minutes
          ? rest
            ? `${minutes} 分 ${rest} 秒`
            : `${minutes} 分`
          : `${rest} 秒`
      }
      const check24hMetrics = async () => {
        const summary = expected24h
        for (const [label, field] of [
          ["平均耗时", "average"],
          ["P10 耗时", "p10"],
          ["P90 耗时", "p90"],
        ])
          assert.equal(await readMetric(label), displayDuration(summary[field]))
        for (const [label, value] of [
          [
            "平均消息数",
            new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(
              last24h / sessionMessageCounts.length
            ),
          ],
          [
            "P10 消息数",
            number.format(
              sessionMessageCounts[
                Math.ceil(sessionMessageCounts.length * 0.1) - 1
              ]
            ),
          ],
          [
            "P90 消息数",
            number.format(
              sessionMessageCounts[
                Math.ceil(sessionMessageCounts.length * 0.9) - 1
              ]
            ),
          ],
        ])
          assert.equal(await readMetric(label), value)
        const counts = page.getByRole("region", {
          name: "消息结果",
          exact: true,
        })
        assert.equal(
          await counts
            .locator('[data-slot="conversation-success-rate"]')
            .count(),
          0
        )
        for (const label of ["消息成功率", "消息数"])
          assert.equal(
            await counts.getByText(label, { exact: true }).count(),
            0
          )
        const legend = counts.locator('[data-slot="distribution-legend"]')
        const labels = legend.locator('[data-slot="distribution-label"]')
        await labels.first().waitFor()
        assert.deepEqual(await labels.allTextContents(), [
          "成功",
          "失败",
          "用户取消",
          "达到轮次上限",
          "达到输出限制",
          "未知",
        ])
        assert.doesNotMatch(await legend.innerText(), /\d/)
        const tops = await labels.evaluateAll((items) =>
          items.map((item) => item.getBoundingClientRect().top)
        )
        if (width >= 1024)
          assert(
            tops.every((top) => Math.abs(top - tops[0]) <= 1),
            "legend must stay on one row"
          )
        assert.equal(
          await counts
            .locator('[data-slot="distribution-bar"]')
            .evaluate((bar) => bar.getBoundingClientRect().height),
          12
        )
        const segments = await counts
          .locator('[data-slot="distribution-bar"] path[data-segment]')
          .evaluateAll((items) =>
            items.map((item) => ({
              outcome: item.dataset.segment,
              count: Number(item.dataset.count),
              width:
                (100 * item.getBBox().width) /
                item.ownerSVGElement.viewBox.baseVal.width,
              color: getComputedStyle(item).fill,
            }))
          )
        assert.deepEqual(
          segments.map((item) => item.outcome),
          taskOutcomes.filter((outcome) => summary[outcome] > 0)
        )
        for (const segment of segments) {
          assert.equal(segment.count, summary[segment.outcome])
          assert(
            Math.abs(segment.width - (segment.count / summary.total) * 100) <
              0.0001
          )
          assert.notEqual(segment.color, "rgba(0, 0, 0, 0)")
          assert.notEqual(segment.color, "none")
        }
        assert.equal(
          segments.reduce((sum, item) => sum + item.count, 0),
          summary.total
        )
        assert(
          Math.abs(segments.reduce((sum, item) => sum + item.width, 0) - 100) <
            0.0001
        )
        await page
          .getByRole("heading", { name: "消息分析" })
          .locator("..")
          .getByText("近 24 小时")
          .waitFor()
      }
      await check24hMetrics()
      const modelUsage = region("模型使用分布")
      const modelBar = modelUsage.locator('[data-slot="distribution-bar"]')
      const segments = modelBar.locator("path[data-segment]")
      assert.deepEqual(
        await segments.evaluateAll((items) =>
          items.map((el) => ({
            id: el.dataset.segment,
            total: Number(el.dataset.count),
          }))
        ),
        rankedModels
      )
      const legend = modelUsage.locator(
        '[data-slot="distribution-legend"] [data-slot="distribution-label"]'
      )
      assert.equal(await legend.count(), rankedModels.length)
      for (const [i, item] of rankedModels.entries()) {
        const model = taskPreviewModels.find((m) => m.id === item.id)
        const name = await segments.nth(i).getAttribute("aria-label")
        assert.ok(
          name.includes(model.name) && name.includes(item.total + " 条消息")
        )
        assert.ok((await legend.nth(i).innerText()).includes(model.name))
        const fraction = await segments
          .nth(i)
          .evaluate(
            (el) =>
              (100 * el.getBBox().width) /
              el.ownerSVGElement.viewBox.baseVal.width
          )
        assert.ok(Math.abs(fraction - (item.total * 100) / last24h) < 0.001)
      }
      if (width >= 1024) {
        const [a, b] = await Promise.all([
          modelUsage.boundingBox(),
          region("消息结果").boundingBox(),
        ])
        assert.ok(
          Math.abs(a.y - b.y) <= 1 && Math.abs(a.height - b.height) <= 1
        )
      }
      for (const segment of [
        segments.first(),
        region("消息结果").locator("path[data-segment]").first(),
      ]) {
        await segment.hover()
        await page
          .locator('[data-slot="distribution-bar"] .recharts-tooltip-wrapper')
          .getByText(await segment.getAttribute("aria-label"), { exact: true })
          .waitFor()
        await page.keyboard.press("Escape")
      }
      for (const [label, hint] of [
        ["P90 耗时", "近 24 小时内，90% 的消息在此时间内结束。"],
        [
          "P90 消息数",
          "近 24 小时有消息的会话，其消息数的第 90 百分位。仅统计此期间的消息。",
        ],
      ]) {
        await metric(label).locator("[tabindex]").focus()
        await page
          .locator('[data-slot="tooltip-content"][data-open]')
          .getByText(hint, { exact: true })
          .waitFor()
        await page.keyboard.press("Escape")
      }
      await segments.first().click()
      await check24hMetrics()
      assert.deepEqual(
        apiRequests.filter((p) => p.includes("/statistics/")).sort(),
        ["/api/admin/v1/statistics/groups", overviewPath].sort()
      )
      await page.evaluate(() => document.fonts.ready)
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
      )
      assert.equal(
        await page.evaluate(() =>
          document.documentElement.classList.contains("dark")
        ),
        theme === "dark"
      )
      mode = "empty"
      await page.reload()
      await checkTotals(emptyOverview)
      await checkWindow(1, emptyOverview)
      for (const label of [
        "平均耗时",
        "P10 耗时",
        "P90 耗时",
        ...messageMetricLabels,
      ])
        assert.equal(await readMetric(label), "—")
      assert.equal(await segments.count(), 0)
      assert.equal(
        await region("消息结果").locator("[data-segment]").count(),
        0
      )
      mode = "server"
      await page.reload()
      await checkTotals(serverOverview)
      await checkWindow(1, serverOverview)
      for (const [name, value] of [
        ["平均耗时", "0 秒"],
        ["P10 耗时", "0 秒"],
        ["P90 耗时", "0 秒"],
        ["平均消息数", "2.5"],
        ["P10 消息数", "1"],
        ["P90 消息数", "4"],
      ])
        assert.equal(await readMetric(name), value)
      assert.equal(await segments.getAttribute("data-segment"), "unknown")
      assert.equal(await segments.getAttribute("data-count"), "25")
      assert.equal(
        await region("消息结果")
          .locator("[data-segment]")
          .getAttribute("data-count"),
        "25"
      )
      mode = "error"
      await page.reload()
      const error = page
        .getByRole("alert")
        .filter({ hasText: "测试统计暂不可用" })
        .filter({ has: page.getByRole("button", { name: "重试" }) })
      await error.waitFor()
      assert.equal(await card("累计会话").count(), 0)
      assert.equal(await region("消息结果").count(), 0)
      const before = apiRequests.filter((p) => p === overviewPath).length
      mode = "success"
      await error.getByRole("button", { name: "重试" }).click()
      await checkTotals(apiOverview)
      await checkWindow(1, apiOverview)
      await check24hMetrics()
      assert.equal(
        apiRequests.filter((p) => p === overviewPath).length,
        before + 1
      )
      assert.deepEqual(errors, [])
      console.log(
        width,
        theme,
        "会话共享快照、时间窗口、分位数、消息与模型分布、空状态和整页重试通过"
      )
    } finally {
      releaseOverview()
      await page.close()
    }
  }
} finally {
  await browser.close()
}

import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  const page = await browser.newPage({ locale: "zh-CN" })
  const errors = []
  const groupQueries = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.addInitScript(() =>
    localStorage.setItem("monkeyai-admin-language", "zh-CN")
  )
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname.endsWith("/statistics/groups"))
      return route.fulfill({ json: { items: [{ id: "team", name: "研发部" }] } })
    if (u.pathname.endsWith("/resources/panel")) {
      if (u.searchParams.has("scope_group_id")) groupQueries.push(u.searchParams)
      const kind = u.searchParams.get("kind")
      const skill = kind === "skill"
      const observed = kind !== "knowledge_base" && kind !== "expert"
      return route.fulfill({
        json: {
          enabled: true,
          summary_observed: observed,
          summary: skill
            ? { resources: 1, users: 1, tasks: 9, uses: 12 }
            : { resources: 0, users: 0, tasks: 0, uses: 0 },
          items: skill
            ? [
                {
                  key: "id",
                  name: "验收技能",
                  observed: true,
                  source: "builtin",
                  users: 1,
                  tasks: 9,
                  uses: 12,
                  failed: 1,
                  known: 12,
                  available: 20,
                  adopted: 8,
                },
              ]
            : kind === "rule"
              ? [
                  {
                    key: "missing",
                    name: "未覆盖规则",
                    observed: false,
                    users: null,
                    tasks: null,
                    uses: null,
                  },
                  {
                    key: "zero",
                    name: "已覆盖规则",
                    observed: true,
                    users: 0,
                    tasks: 0,
                    uses: 0,
                  },
                ]
              : [],
          coverage_from: "2026-11-01",
          usage_from: kind === "rule" ? "2026-11-01" : null,
          trend: skill
            ? [{ day: "2026-11-01", tasks: 9, users: 1, uses: 12 }]
            : [],
          tools: [],
        },
      })
    }
    if (u.pathname.startsWith("/api/"))
      return route.fulfill({
        json: u.pathname.endsWith("/session")
          ? {
              authenticated: true,
              user: {
                id: "admin",
                name: "管理员",
                role: "admin",
                status: "active",
              },
            }
          : u.pathname.endsWith("/license/status")
            ? { state: "valid" }
            : {},
      })
    const p = path.resolve(dist, "." + u.pathname)
    const f =
      p.startsWith(dist) && (await stat(p).catch(() => null))?.isFile()
        ? p
        : path.join(dist, "index.html")
    return route.fulfill({
      body: await readFile(f),
      contentType:
        {
          ".js": "text/javascript",
          ".html": "text/html",
          ".css": "text/css",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
        }[path.extname(f)] || "application/octet-stream",
    })
  })
  await page.goto("http://task-preview.test/admin/statistics/ai-behavior")
  await page
    .getByRole("heading", { name: "资源", exact: true, level: 1 })
    .waitFor()
  const ranking = page.getByRole("list", { name: "技能 TOP 10" })
  await ranking.getByRole("button", { name: /验收技能/ }).click()
  await page.getByRole("heading", { name: "每日使用趋势 · 验收技能" }).waitFor()
  assert.equal(
    await page
      .getByRole("columnheader", { name: /^(可用任务|已采用|采用率)$/ })
      .count(),
    0
  )
  await page
    .getByRole("row")
    .filter({ hasText: "验收技能" })
    .getByRole("button")
    .click()
  await page.getByRole("heading", { name: "每日使用趋势 · 验收技能" }).waitFor()
  const nextActivity = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return (
      url.pathname.endsWith("/resources/panel") &&
      url.searchParams.get("block") === "activity" &&
      url.searchParams.get("days") === "1"
    )
  })
  await page.getByLabel("时间范围", { exact: true }).click()
  await page.getByRole("option", { name: "近 24 小时" }).click()
  const query = new URL((await nextActivity).url()).searchParams
  assert.ok(!query.get("resource"), "切换时间范围后不应保留资源筛选")
  await page
    .getByRole("heading", { name: "每小时使用趋势", exact: true })
    .waitFor()
  assert.equal(await page.getByRole("button", { name: "查看全部" }).count(), 0)
  await page.getByLabel("时间范围", { exact: true }).click()
  await page.getByRole("option", { name: "近 30 天" }).click()
  await page.getByRole("tab", { name: "连接器", exact: true }).click()
  await page.getByRole("heading", { name: "连接器 TOP 10" }).waitFor()
  assert.equal(
    await page.getByRole("heading", { name: "可用与已采用任务" }).count(),
    0
  )
  for (const kind of ["专家", "知识库", "规则"]) {
    await page.getByRole("tab", { name: kind, exact: true }).click()
    await page.getByRole("heading", { name: kind + " TOP 10" }).waitFor()
    const metric = page.getByRole("group", { name: "活跃" + kind + "数" })
    await metric
      .getByText(kind === "规则" ? "0" : "未采集", { exact: true })
      .waitFor()
  }
  const missing = page.getByRole("row").filter({ hasText: "未覆盖规则" })
  await missing.getByText("未采集", { exact: true }).waitFor()
  assert.equal(
    await page
      .getByRole("row")
      .filter({ hasText: "已覆盖规则" })
      .getByText("0", { exact: true })
      .count(),
    3
  )
  await missing.getByRole("button").click()
  await page
    .getByRole("heading", { name: "每日使用趋势 · 未覆盖规则" })
    .waitFor()
  await page.getByLabel("时间范围", { exact: true }).click()
  await page.getByRole("option", { name: "近 7 天" }).click()
  await page.getByLabel("趋势指标", { exact: true }).click()
  await page.getByRole("option", { name: "应用轮数" }).click()
  await missing.getByRole("button").click()
  await page.getByRole("heading", { name: "每日使用趋势 · 未覆盖规则" }).waitFor()
  await page.getByLabel("统计分组").click()
  await page.getByRole("option", { name: "研发部" }).click()
  await page.getByRole("heading", { name: "每日使用趋势", exact: true }).waitFor()
  await missing.getByText("未采集", { exact: true }).waitFor()
  assert.equal(await page.getByRole("button", { name: "查看全部" }).count(), 0)
  await page.getByLabel("趋势指标", { exact: true }).getByText("应用轮数").waitFor()
  assert.deepEqual(groupQueries.map((q) => q.get("block")).sort(), ["activity", "items"])
  for (const q of groupQueries) {
    assert.equal(q.get("scope_group_id"), "team")
    assert.equal(q.get("kind"), "rule")
    assert.equal(q.get("days"), "7")
    assert.ok(!q.get("resource"))
  }
  assert.deepEqual(errors, [])
  console.log("资源明细列、趋势下钻和各类排行榜验证通过")
} finally {
  await browser.close()
}

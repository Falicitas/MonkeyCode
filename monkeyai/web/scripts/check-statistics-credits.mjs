import assert from "node:assert/strict"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 1680, height: 980 },
  })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.addInitScript(() =>
    localStorage.setItem("monkeyai-admin-language", "zh-CN")
  )
  const point = { model_calls: 1, input_tokens: 2, output_tokens: 3 }
  const model = {
    days: ["0.100000", "0.2"].map((credits, i) => ({
      ...point,
      date: "2026-12-1" + i,
      credits,
    })),
    previous_usage: { 30: { ...point, credits: "0.300000" } },
    message_distributions: { 30: { total_messages: 0, models: [] } },
    last_30m: { rpm: 0, tpm: 0 },
  }
  await page.route("**/*", async (route) => {
    const p = new URL(route.request().url()).pathname
    const json = (body) => route.fulfill({ json: body })
    if (p.endsWith("/session"))
      return json({
        authenticated: true,
        user: { id: "admin", name: "管理员", role: "admin", status: "active" },
      })
    if (p.endsWith("/license/status")) return json({ state: "valid" })
    if (p.endsWith("/models/overview")) return json(model)
    if (p.endsWith("/members/overview")) {
      const active = { active_members: 1 }
      return json({
        total_members: 1,
        selected_active: 1,
        days: [],
        last_7d: active,
        previous_7d: active,
        last_24h: active,
        previous_24h: active,
      })
    }
    if (p.endsWith("/members/member-1"))
      return json({
        member: { id: "member-1", name: "测试成员", groups: [] },
        summary: { tasks: 1, conversations: 20, credits: "1" },
        created_resources: {
          models: 0,
          knowledge_bases: null,
          skills: 0,
          experts: 0,
          connectors: 0,
          rules: 0,
        },
        recent_tasks: [],
        activity: { until: "2026-12-17", days: [] },
        token_trend: [],
      })
    if (p.endsWith("/users")) return json({ items: [], has_next: false })
    if (p === "/api/admin/v1/statistics/overview") {
      const days = Number(
        new URL(route.request().url()).searchParams.get("days")
      )
      const date = days === 30 ? "2026-12-16" : "2026-12-17"
      return json({
        models: { days: [{ ...point, date, model_calls: days }] },
        members: { days: [], total_members: 100, selected_active: days + 1 },
        sessions: {
          days: [{ date, messages: days + 2 }],
          active_by_range: { [days]: 1 },
        },
      })
    }
    if (p.endsWith("/billing/quotas"))
      return json({ groups: [], users: [], revision: 1 })
    if (p === "/api/admin/v1/billing/settings")
      return json({
        next_refresh_at: "2026-12-18T00:00:00+08:00",
        timezone: "Asia/Shanghai",
        wallet: { configured: false },
        policy: {
          charging_mode: "local",
          enabled: true,
          revision: 1,
          quota_refresh_cycle: "daily",
          input_credits_per_million_tokens: "1",
          cached_input_credits_per_million_tokens: "1",
          output_credits_per_million_tokens: "1",
          environment: {
            cpu_credits_per_core_hour: "100",
            memory_credits_per_gib_hour: "50",
          },
        },
      })
    if (p.startsWith("/api/")) return json({})
    const file = path.resolve(dist, "." + p)
    return route.fulfill({
      path:
        file.startsWith(dist) && (await stat(file).catch(() => null))?.isFile()
          ? file
          : path.join(dist, "index.html"),
    })
  })
  await page.goto("http://admin.test/admin/statistics/models")
  await page
    .getByRole("region", { name: "模型运行质量" })
    .getByText("近 30 分钟暂无已完成的模型调用", { exact: true })
    .waitFor()
  const credits = page.getByRole("group", { name: "积分消耗量", exact: true })
  await credits.getByText("持平", { exact: true }).waitFor()
  assert.equal(await credits.locator("strong").getAttribute("title"), "0.3")
  model.days[0].credits = "999999999999.000001"
  model.days[1].credits = "-0.000001"
  model.previous_usage[30].credits = "999999999998.999999"
  await page.reload()
  await credits
    .getByText("上升", { exact: true })
    .waitFor({ state: "attached" })
  assert.equal(
    await credits.locator("strong").getAttribute("title"),
    "999,999,999,999"
  )
  const chart = page.getByRole("region", { name: "积分消耗趋势" })
  await chart.locator(".recharts-bar-rectangle").first().hover()
  await chart.getByText("999,999,999,999.000001", { exact: true }).waitFor()
  model.days[0].credits = "0.01"
  model.days[1].credits = "-0.000001"
  await page.reload()
  await credits
    .locator("strong")
    .getByText("0.009999", { exact: true })
    .waitFor()
  await chart.locator(".recharts-bar-rectangle").first().hover()
  await chart.getByText("0.01", { exact: true }).waitFor()
  await page.goto("http://admin.test/admin/statistics/overview")
  const cards = page.locator(".overview-metrics")
  await cards.getByRole("group", { name: "成员总数" }).waitFor()
  assert.equal(await cards.getByRole("group").count(), 5)
  assert.equal(await page.getByText("本期积分消耗").count(), 0)
  await cards
    .getByRole("group", { name: "模型调用次数" })
    .getByText("30", { exact: true })
    .waitFor()
  await page.getByLabel("时间范围", { exact: true }).click()
  await page.getByRole("option", { name: "近 7 天" }).click()
  for (const [name, value] of [
    ["模型调用次数", "7"],
    ["活跃用户", "8"],
    ["消息数", "9"],
  ])
    await cards
      .getByRole("group", { name })
      .getByText(value, { exact: true })
      .waitFor()
  await page.goto("http://admin.test/admin/statistics/members?user_id=member-1")
  await page.getByLabel("时间范围", { exact: true }).click()
  await page.getByRole("option", { name: "近 7 天" }).click()
  const details = page.locator("#member-details")
  await details.getByText("近 7 天", { exact: true }).first().waitFor()
  for (const label of ["会话数", "消息数", "消耗积分"]) {
    const summary = details.getByRole("group", { name: label + " · 近 30 天" })
    await summary.getByText("近 30 天", { exact: true }).waitFor()
  }
  await page.goto("http://admin.test/admin/billing/settings")
  const pricing = page.getByRole("region", { name: "云电脑扣费规则" })
  const cpu = pricing.getByLabel("CPU", { exact: true })
  const memory = pricing.getByLabel("内存", { exact: true })
  await cpu.fill("101")
  const save = pricing.getByRole("button", { name: "保存" })
  await save.waitFor()
  for (const mode of ["不计费", "直接计费"]) {
    await page.getByRole("combobox", { name: "计费方式" }).click()
    await page.getByRole("option", { name: mode, exact: true }).click()
    for (const control of [cpu, memory, save])
      assert.equal(await control.isDisabled(), mode === "不计费")
  }
  assert.deepEqual(errors, [])
  console.log("积分金额与环比、总览时间联动、成员汇总周期和云电脑价格禁用联动验证通过")
} finally {
  await browser.close()
}

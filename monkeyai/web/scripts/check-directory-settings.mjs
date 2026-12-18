import assert from "node:assert/strict"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const pem = [
  "-----BEGIN CERTIFICATE-----",
  ...Array(24).fill("A".repeat(64)),
  "-----END CERTIFICATE-----",
].join("\n")
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 720 : 844 },
      locale: "zh-CN",
      colorScheme: width === 390 ? "dark" : "light",
    })
    page.setDefaultTimeout(6000)
    const calls = []
    const errors = []
    page.on("pageerror", (e) => errors.push(e.message))
    const entry = {
      name: "Alice",
      email: "alice@example.test",
      subject: "test-subject",
    }
    let unavailable = true
    const state = { enabled: false, revision: 0, config: {} }
    await page.route("**/*", async (route) => {
      const req = route.request(),
        p = new URL(req.url()).pathname
      if (p.startsWith("/api/")) {
        const json = (body) => route.fulfill({ json: body })
        if (p === "/api/auth/v1/session")
          return json({
            authenticated: true,
            user: {
              id: "admin",
              email: "admin@example.test",
              role: "admin",
              name: "管理员",
            },
          })
        if (p === "/api/admin/v1/ldap") {
          if (unavailable) {
            return route.fulfill({
              status: 503,
              json: { error: { message: "目录配置不可用" } },
            })
          }
          return json(state)
        }
        if (p.startsWith("/api/admin/v1/ldap/")) {
          const action = p.split("/").pop(),
            body = req.postDataJSON()
          calls.push(action)
          assert.equal(body.revision, state.revision)
          if (action === "test") {
            if (body.config.url.startsWith("ldap://")) {
              assert.equal(body.config.start_tls, false)
              assert.equal(body.config.ca, "")
            }
            return json(entry)
          }
          if (action === "save") {
            assert.equal(body.config.ca, pem)
            assert.equal(body.config.id_attribute, "objectGUID")
            assert.equal(body.config.auto_register, false)
            assert.equal(body.config.auto_bind_by_email, true)
            Object.assign(state, {
              revision: state.revision + 1,
              enabled: true,
              config: body.config,
            })
            return json({ saved: true })
          }
          if (action === "lookup")
            return json({
              entry,
              member_id: "local-member",
              member_email: entry.email,
              member_name: "Alice",
              member_role: "user",
            })
          if (action === "bind") {
            assert.equal(body.memberID, "local-member")
            assert.equal(body.subject, entry.subject)
            return json({ bound: true })
          }
          if (action === "disable") {
            state.enabled = false
            state.revision++
            return json({ saved: true })
          }
          if (action === "delete") {
            state.enabled = false
            state.revision++
            state.config = {}
            return json({ saved: true })
          }
          throw Error(action)
        }
        return json({
          settings: [],
          items: [],
          tags: [],
          groups: [],
          users: [],
        })
      }
      const candidate = path.resolve(dist, "." + p)
      const file =
        candidate.startsWith(dist) &&
        (await stat(candidate)
          .then((s) => s.isFile())
          .catch(() => false))
          ? candidate
          : path.join(dist, "index.html")
      return route.fulfill({ path: file })
    })
    await page.goto("http://ldap.test/admin/settings/other")
    const card = page.locator("#directory")
    const selectAction = async (name) => {
      await card.getByRole("button", { name: /企业目录认证.*更多/ }).click()
      await page.getByRole("menuitem", { name, exact: true }).click()
    }
    const add = page.getByRole("button", { name: "添加登录方式" })
    const ldap = page.getByRole("option", { name: /企业目录认证/ })
    const dlg = page.getByRole("dialog")
    const provider = dlg.locator("#oauth-provider")
    const openProviders = async () => {
      await add.click()
      await dlg.getByRole("heading", { name: "添加第三方登录" }).waitFor()
      await provider.getByText("GitHub").waitFor()
      await provider.click()
    }
    const checkNoLdapOption = async () => {
      await openProviders()
      await page.getByRole("option", { name: "Google" }).waitFor()
      assert.equal(await ldap.count(), 0)
      await page.keyboard.press("Escape")
      await page.getByRole("listbox").waitFor({ state: "hidden" })
      await dlg.getByRole("button", { name: "取消" }).click()
      await dlg.waitFor({ state: "hidden" })
    }
    await page.getByText("目录配置不可用").waitFor()
    await checkNoLdapOption()
    unavailable = false
    await page
      .locator("#authentication")
      .getByRole("button", { name: "重试" })
      .click()
    await openProviders()
    await ldap.waitFor()
    assert.equal(await card.count(), 0)
    await ldap.click()
    await dlg.locator("#ldap-template").waitFor()
    await dlg.locator("#oauth-provider:focus").waitFor()
    assert.equal(await dlg.count(), 1)
    assert.equal(await dlg.locator("#oauth-client-id").count(), 0)
    await provider.click()
    await page.getByRole("option", { name: "Google" }).click()
    await provider.getByText("Google").waitFor()
    await dlg.locator("#oauth-client-id").waitFor()
    assert.equal(await dlg.locator("#ldap-template").count(), 0)
    await provider.click()
    await ldap.click()
    await dlg.getByLabel("目录地址").fill("ldaps://draft.example.test")
    await dlg.getByRole("button", { name: "取消" }).click()
    await dlg.waitFor({ state: "hidden" })
    assert.equal(await card.count(), 0)
    await openProviders()
    await ldap.click()
    assert.equal(await dlg.getByLabel("目录地址").inputValue(), "")
    await dlg.locator("#ldap-template").click()
    await page.getByRole("option", { name: "Active Directory" }).click()
    await dlg.getByLabel("目录地址").fill("ldaps://ldap.example.test:636")
    await dlg.getByLabel("Base DN").fill("dc=example,dc=test")
    await dlg.getByLabel("Bind DN").fill("cn=reader,dc=example,dc=test")
    await dlg.getByLabel("服务账号密码").fill("test-fixture")
    const ca = dlg.getByLabel("企业 CA（PEM）")
    await ca.fill(pem)
    assert.ok(
      await ca.evaluate(
        (el) => el.scrollHeight > el.clientHeight && el.clientHeight <= 160
      ),
      "长 PEM 应在证书输入框内滚动"
    )
    await dlg.getByLabel("样例目录登录名").fill("alice")
    const loginField = dlg.locator("#ldap-login_attribute")
    const toggle = dlg.getByText("用户属性与过滤条件", { exact: true })
    await toggle.click()
    const attribute = await loginField.inputValue()
    await loginField.fill("")
    await toggle.click()
    assert.equal(await loginField.isVisible(), false)
    await dlg.getByRole("button", { name: "仅测试" }).click()
    await dlg.locator("#ldap-login_attribute:focus").waitFor()
    assert.ok(await loginField.isVisible())
    assert.equal(await loginField.getAttribute("aria-invalid"), "true")
    await dlg.getByRole("alert").filter({ hasText: /.+/ }).waitFor()
    assert.deepEqual(calls, [])
    await loginField.fill(attribute)
    assert.equal(await loginField.getAttribute("aria-invalid"), null)
    await toggle.click()
    await dlg.getByLabel("目录地址").fill("ldap://ldap.example.test:389")
    const startTLS = dlg.getByRole("switch", { name: "StartTLS" })
    assert.equal(await startTLS.getAttribute("aria-checked"), "false")
    await dlg.getByText(/以明文传输/).waitFor()
    assert.equal(await ca.count(), 0)
    await dlg.getByRole("button", { name: "仅测试" }).click()
    await dlg.getByText("已找到样例用户").waitFor()
    await dlg.getByLabel("目录地址").fill("ldaps://ldap.example.test:636")
    const body = dlg.locator('[data-slot="scroll-area-viewport"]')
    assert.ok(
      await body.evaluate(
        (el) =>
          el.scrollHeight > el.clientHeight &&
          el.scrollWidth <= el.clientWidth + 1
      ),
      "表单正文应只沿纵向滚动"
    )
    const bounds = await dlg.boundingBox()
    for (const item of [
      dlg.getByRole("heading"),
      dlg.getByRole("button", { name: "验证并启用" }),
    ]) {
      const box = await item.boundingBox()
      assert.ok(
        box &&
          box.x >= bounds.x &&
          box.x + box.width <= bounds.x + bounds.width + 1 &&
          box.y >= bounds.y &&
          box.y + box.height <= bounds.y + bounds.height + 1,
        "滚动到末尾时标题和操作按钮应仍完整可见"
      )
    }
    const autoBind = dlg.getByRole("switch", {
      name: "自动绑定同邮箱的已有成员",
    })
    assert.equal(await autoBind.getAttribute("aria-checked"), "false")
    await autoBind.focus()
    await page.keyboard.press("Space")
    await dlg.getByRole("button", { name: "仅测试" }).click()
    await dlg.getByText("已找到样例用户").waitFor()
    assert.deepEqual(calls, ["test", "test"])
    assert.ok(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await dlg.getByRole("button", { name: "验证并启用" }).click()
    await card.getByText("已启用", { exact: true }).waitFor()
    await checkNoLdapOption()
    await selectAction("绑定已有成员")
    await dlg.getByLabel("本地成员邮箱").fill(entry.email)
    await dlg.getByLabel("目录登录名").fill("alice")
    await dlg.getByRole("button", { name: "核对双方身份" }).click()
    await dlg.getByRole("button", { name: "已核实，确认绑定" }).waitFor()
    await dlg.getByLabel("目录登录名").fill("alice2")
    assert.equal(
      await dlg.getByRole("button", { name: "已核实，确认绑定" }).count(),
      0
    )
    await dlg.getByRole("button", { name: "核对双方身份" }).click()
    await dlg.getByRole("button", { name: "已核实，确认绑定" }).click()
    await selectAction("禁用")
    const alert = page.getByRole("alertdialog")
    await alert.getByRole("button", { name: "取消" }).click()
    assert.ok(!calls.includes("disable"))
    await selectAction("禁用")
    await alert.getByRole("button", { name: "禁用", exact: true }).click()
    await card.getByText("已禁用", { exact: true }).waitFor()
    await checkNoLdapOption()
    await selectAction("删除")
    await alert.getByRole("button", { name: "取消" }).click()
    assert.ok(!calls.includes("delete"))
    await selectAction("配置")
    await dlg.locator("#ldap-replace").waitFor()
    const rightEdges = await dlg
      .locator("#ldap-auto, #ldap-auto-bind, #ldap-replace")
      .evaluateAll((switches) =>
        switches.map((control) => control.getBoundingClientRect().right)
      )
    assert.equal(rightEdges.length, 3)
    assert.ok(Math.max(...rightEdges) - Math.min(...rightEdges) < 1)
    assert.equal(
      await dlg.getByLabel("目录地址").inputValue(),
      "ldaps://ldap.example.test:636"
    )
    await dlg.getByLabel("样例目录登录名").fill("alice")
    await dlg.getByRole("button", { name: "验证并启用" }).click()
    await card.getByText("已启用", { exact: true }).waitFor()
    assert.equal(await card.count(), 1)
    await selectAction("删除")
    await alert.getByRole("button", { name: "删除", exact: true }).click()
    await card.waitFor({ state: "detached" })
    await openProviders()
    await ldap.click()
    assert.equal(await dlg.getByLabel("目录地址").inputValue(), "")
    assert.equal(await dlg.locator("#ldap-replace").count(), 0)
    assert.equal(
      await dlg.locator("#ldap-secret").evaluate((el) => el.required),
      true
    )
    assert.deepEqual(calls, [
      "test",
      "test",
      "save",
      "lookup",
      "lookup",
      "bind",
      "disable",
      "save",
      "delete",
    ])
    assert.deepEqual(errors, [])
    await page.close()
    console.log(
      width + "px：LDAP 添加、试连、绑定、停用、重新启用、删除和开关对齐通过"
    )
  }
} finally {
  await browser.close()
}

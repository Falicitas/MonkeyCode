import assert from "node:assert/strict"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { chromium } from "playwright-core"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
})
const zip = await new JSZip()
  .file("manifest.json", '{"client_dist":{}}')
  .generateAsync({ type: "nodebuffer" })
const button = (root, name) => root.getByRole("button", { name, exact: true })
const base = "/api/admin/v1/client-distribution"
const storage = "/api/admin/v1/settings/object-storage"
const uploads = "/api/admin/v1/resource-import-uploads"
try {
  for (const { width, legacy = false } of [{ width: 1280 }, { width: 390 }, { width: 1280, legacy: true }]) {
    const hasEmail = width === 1280 && !legacy
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      locale: "zh-CN",
    })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on("pageerror", (e) => errors.push(e.message))
    const release = (n) => ({
      id: String(n),
      version: "2.0." + n,
      targets: ["desktop/win/x64", "desktop/mac/arm64"],
      storage_kind: "instance",
      created_at: "2026-12-12T09:00:00Z",
    })
    const state = {
      mode: "online",
      revision: 1,
      storage_kind: "instance",
      active: "5",
      version: "2.0.5",
      releases: [5, 3, 2, 1].map(release),
    }
    const activate = (id) => {
      state.active = id
      state.version = state.releases.find((r) => r.id === id).version
      state.revision++
    }
    let destination = { kind: "instance" }
    let pending = null
    let chunksWritten = 0
    let previewTarget
    let rejectAuthentication = false
    let emailRemoved = false
    await page.route("**/*", async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const p = url.pathname
      const json = (body) => route.fulfill({ json: body })
      if (p.startsWith("/api/")) {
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
        if (p === "/api/admin/v1/ldap")
          return json({ enabled: false, revision: 0, config: {} })
        if (p === "/api/admin/v1/settings")
          return json({
            settings: [
              {
                key: "authentication",
                value: {
                  email_code_enabled: hasEmail || legacy,
                  email_code_auto_registration_enabled: true,
                },
              },
              ...(hasEmail ? [{ key: "email", value: {} }] : []),
            ],
          })
        if (p === "/api/admin/v1/settings/email") {
          if (req.method() === "DELETE") {
            emailRemoved = true
            return route.fulfill({ status: 204 })
          }
          const { value } = req.postDataJSON()
          delete value.smtp_password
          return json({ value })
        }
        if (p === "/api/admin/v1/settings/authentication") {
          if (rejectAuthentication) {
            return route.fulfill({
              status: 400,
              json: { error: { message: "保存邮件登录设置失败" } },
            })
          }
          return json(req.postDataJSON())
        }
        if (p === base + "/") return json(state)
        if (p === storage) {
          if (req.method() === "PUT") {
            const body = req.postDataJSON()
            assert.equal(body.revision, state.revision)
            destination = body.destination
            state.storage_kind = destination.kind
            state.revision++
          }
          return json({
            destination,
            revision: state.revision,
            has_secret: destination.kind === "oss",
          })
        }
        if (p === uploads) {
          if (req.method() === "GET") return json({ items: pending ? [pending] : [] })
          const { files, purpose } = req.postDataJSON()
          assert.equal(purpose, "client")
          pending = {
            files,
            purpose,
            id: "upload",
            status: "uploading",
            expires_at: "2030-01-01T00:00:00Z",
            chunks: [],
            chunk_size: 65536,
            total_size: zip.length,
          }
          return json(pending)
        }
        if (p === uploads + "/upload") return json(pending)
        if (p === uploads + "/upload/chunks/0") {
          chunksWritten++
          pending.chunks.push({ index: 0, size: zip.length, sha256: req.headers()["x-content-sha256"] })
          return route.fulfill({ status: 204 })
        }
        if (p === base + "/preview") {
          const kind = req.postDataJSON().destination ?? destination.kind
          previewTarget = kind
          return json({
            ...release(4),
            destination: kind,
            revision: state.revision,
            publisher_id: "test",
            package_sha256: "digest",
          })
        }
        if (p.startsWith(base + "/releases/")) {
          assert.equal(req.method(), "DELETE")
          assert.equal(url.searchParams.get("revision"), String(state.revision))
          assert.notEqual(p.split("/").at(-1), state.active)
          state.releases = state.releases.filter((r) => !p.endsWith("/" + r.id))
          state.revision++
          return json({})
        }
        if (
          p === base + "/publish" ||
          p === base + "/mode" ||
          p === base + "/rollback"
        ) {
          const body = req.postDataJSON()
          assert.equal(body.revision, state.revision)
          if (p.endsWith("/publish")) {
            assert.equal(body.destination, previewTarget)
            pending = null
            const kind = body.destination ?? destination.kind
            const current = state.releases.find((r) => r.id === state.active)
            state.releases.unshift({ ...release(4), storage_kind: kind })
            if (current?.storage_kind === kind) activate("4")
            else state.revision++
            return json({ id: "4", active: state.active, mode: state.mode })
          } else {
            if (body.mode) state.mode = body.mode
            if (body.mode === "online") {
              assert.equal(body.target, undefined)
              state.revision++
            } else activate(body.target)
          }
          return json({})
        }
        return json({ items: [], tags: [], users: [], groups: [] })
      }
      const entry = path.resolve(dist, "." + p)
      return route.fulfill({
        path:
          entry.startsWith(dist) &&
          (await stat(entry)
            .then((s) => s.isFile())
            .catch(() => false))
            ? entry
            : path.join(dist, "index.html"),
      })
    })
    await page.goto("http://dist.test/admin/settings/other")
    const card = page.locator("#client-distribution")
    const email = page.locator("#email")
    const dialog = page.getByRole("dialog")
    const alert = page.getByRole("alertdialog")
    const mode = card.locator("#dist-mode")
    const select = async (name) => {
      await mode.click()
      await page.getByRole("option").first().waitFor()
      assert.equal(await page.getByRole("option").count(), 3)
      await page.getByRole("option", { name }).click()
      await page.getByRole("listbox").waitFor({ state: "detached" })
    }
    await mode.getByText("官方更新源").waitFor()
    const sender = email.locator('[data-slot="item"]').filter({ hasText: "发信配置" })
    const more = sender.getByRole("button", { name: /更多/ })
    const domains = button(
      email.locator('[data-slot="item"]').filter({ hasText: "域名白名单" }),
      "配置"
    )
    await domains.waitFor()
    assert.equal(await email.getByRole("switch").count(), 2)
    const emailCode = email.getByRole("switch", { name: "使用邮箱验证码登录" })
    if (legacy) {
      assert.ok(await emailCode.isChecked())
      assert.ok(await emailCode.isEnabled())
      assert.ok(await domains.isDisabled())
      rejectAuthentication = true
      await emailCode.click()
      await page.getByText("保存邮件登录设置失败").first().waitFor()
      assert.ok(await emailCode.isChecked())
      rejectAuthentication = false
      const saved = page.waitForRequest((r) =>
        r.method() === "PUT" && new URL(r.url()).pathname === "/api/admin/v1/settings/authentication"
      )
      await emailCode.click()
      const value = (await saved).postDataJSON().value
      assert.equal(value.email_code_enabled, false)
      assert.equal(value.email_code_auto_registration_enabled, false)
      assert.equal(value.password_enabled, true)
      await email.getByRole("switch", { name: "使用邮箱验证码登录", checked: false }).waitFor()
      assert.ok(await emailCode.isDisabled())
      assert.equal(emailRemoved, false)
      assert.deepEqual(errors, [])
      console.log("无 SMTP 时可关闭遗留验证码开关、拒绝回滚及禁止重新开启验证通过")
      await page.close()
      continue
    }
    assert.equal(
      await email.locator('[data-slot="item"][aria-disabled="true"]').count(),
      hasEmail ? 0 : 4
    )
    for (const control of [
      domains,
      email.locator("#test-recipient"),
      ...(await email.getByRole("switch").all()),
      email.getByRole("button", { name: /测试/ }),
    ])
      assert.equal(await control.isDisabled(), !hasEmail)
    assert.equal(await button(card, "配置").count(), 0)
    const packageRow = (version) =>
      card.locator('[data-slot="item-group"] > [data-slot="item"]').filter({ hasText: version })
    await packageRow("2.0.5").getByText("备用离线版本").waitFor()
    assert.equal(await button(packageRow("2.0.5"), "删除").count(), 0)
    await button(packageRow("2.0.3"), "回退").click()
    await button(alert, "回退").click()
    await packageRow("2.0.3").getByText("备用离线版本").waitFor()
    assert.equal(state.mode, "online")
    assert.equal(state.active, "3")
    await button(packageRow("2.0.5"), "删除").click()
    await button(alert, "删除").click()
    await packageRow("2.0.5").waitFor({ state: "detached" })
    await mode.getByText("官方更新源").waitFor()
    assert.equal(state.mode, "online")
    assert.equal(state.active, "3")
    assert.equal(state.releases.length, 3)
    if (process.env.SCREEN_DIR)
      for (const id of ["branding", "email", "client-distribution"])
        await page.locator("#" + id).screenshot({
          path: path.join(process.env.SCREEN_DIR, id + width + ".png"),
        })
    if (hasEmail) {
      await more.click()
      await page.getByRole("menuitem", { name: "配置" }).click()
    } else {
      await button(sender, "配置").click()
    }
    for (const [id, value] of Object.entries({
      "smtp-host": "smtp.example.test",
      "smtp-username": "test",
      "smtp-password": "example",
      "sender-name": "Admin",
      "sender-email": "mail@example.test",
    }))
      await dialog.locator("#" + id).fill(value)
    await dialog.getByRole("button", { name: /保存/ }).click()
    await dialog.waitFor({ state: "hidden" })
    assert.ok(await email.locator("#test-recipient").isEnabled())
    assert.ok(await email.getByRole("button", { name: /测试/ }).isEnabled())
    const autoRegister = email.getByRole("switch", {
      name: "用户不存在时自动注册",
    })
    if (width === 390) {
      assert.ok(await autoRegister.isDisabled())
      assert.ok(await domains.isDisabled())
      await emailCode.click()
    }
    await email.getByRole("switch", { name: "使用邮箱验证码登录", checked: true }).waitFor()
    assert.equal(await alert.count(), 0)
    assert.ok(await autoRegister.isEnabled())
    assert.ok(await domains.isEnabled())
    await autoRegister.click()
    await domains.waitFor({ state: "detached" })
    assert.equal(await alert.count(), 0)
    assert.ok(!(await autoRegister.isChecked()))
    rejectAuthentication = true
    await emailCode.click()
    await page.getByText("保存邮件登录设置失败").first().waitFor()
    assert.ok(await emailCode.isChecked())
    rejectAuthentication = false
    await emailCode.click()
    await email.getByRole("switch", { name: "使用邮箱验证码登录", checked: false }).waitFor()
    assert.ok(await autoRegister.isDisabled())
    assert.ok(await email.locator("#test-recipient").isEnabled())
    await more.click()
    await page.getByRole("menuitem", { name: "移除" }).click()
    await button(alert, "移除").click()
    await button(sender, "配置").waitFor()
    assert.ok(emailRemoved)
    assert.equal(
      await email.locator('[data-slot="item"][aria-disabled="true"]').count(),
      4
    )
    await select("当前实例")
    assert.equal(await button(card, "配置").count(), 0)
    await button(card, "保存").click()
    await button(card, "保存").waitFor({ state: "hidden" })
    await mode.getByText("当前实例").waitFor()
    assert.equal(await button(card, "回退").count(), 2)
    assert.equal(state.mode, "offline")
    assert.equal(state.active, "3")
    await select("外部对象存储")
    await button(card, "配置").waitFor()
    assert.ok(await button(card, "测试连接").isDisabled())
    assert.ok(await button(card, "导入客户端包").isDisabled())
    if (process.env.SCREEN_DIR)
      await card.screenshot({
        path: path.join(process.env.SCREEN_DIR, "oss" + width + ".png"),
      })
    await button(card, "配置").click()
    assert.equal(await dialog.locator("#oss-kind").count(), 0)
    for (const [id, value] of Object.entries({
      endpoint: "https://s3.example.test",
      bucket: "client-packages",
      access_key: "test",
      secret: "example",
    }))
      await dialog.locator("#oss-" + id).fill(value)
    await button(dialog, "保存").click()
    await card.getByText("client-packages").waitFor()
    await button(card, "导入客户端包").click()
    assert.equal(await dialog.getByText("选择解压目录").count(), 0)
    const fileInput = dialog.locator('input[accept=".zip"]')
    await fileInput.setInputFiles({
      name: "resources.zip",
      mimeType: "application/zip",
      buffer: await new JSZip()
        .file("manifest.json", "{}")
        .generateAsync({ type: "nodebuffer" }),
    })
    await button(dialog, "上传并预览").click()
    await dialog
      .getByRole("alert")
      .filter({ hasText: "请选择一个客户端 ZIP 包。" })
      .waitFor()
    await fileInput.setInputFiles({
      name: "client.zip",
      mimeType: "application/zip",
      buffer: zip,
    })
    await button(dialog, "上传并预览").click()
    await button(dialog, "确认发布").click()
    await page.getByText(/版本已登记，当前版本未变/).first().waitFor()
    await card.getByText("保存后将使用版本 2.0.4。").waitFor()
    assert.equal(state.active, "3")
    await button(card, "保存").click()
    await button(card, "保存").waitFor({ state: "hidden" })
    await mode.getByText("外部对象存储（OSS）").waitFor()
    assert.equal(state.mode, "offline")
    assert.equal(state.active, "4")
    await button(card, "回退").last().click()
    await button(alert, "回退").click()
    await mode.getByText("当前实例").waitFor()
    assert.equal(state.active, "1")
    await button(card, "删除").first().click()
    await button(alert, "取消").click()
    assert.equal(state.releases.length, 4)
    await button(card, "删除").first().click()
    await button(alert, "删除").click()
    await alert.waitFor({ state: "hidden" })
    await card.getByText("2.0.4").waitFor({ state: "detached" })
    await mode.waitFor()
    assert.equal(state.releases.length, 3)
    assert.equal(await card.getByText("2.0.4").count(), 0)
    state.releases.find((r) => r.id === state.active).storage_kind = "unknown"
    await page.reload()
    await mode.getByText("历史存储来源未确认").waitFor()
    await mode.click()
    await page.getByRole("option", { name: "当前实例" }).click()
    assert.ok(await button(card, "保存").isDisabled())
    await card.getByLabel("选择生效版本").click()
    await page.getByRole("option", { name: /2.0.2/ }).click()
    assert.equal(state.active, "1")
    await button(card, "保存").click()
    await button(card, "保存").waitFor({ state: "hidden" })
    await packageRow("2.0.2").getByText("当前版本").waitFor()
    assert.equal(state.active, "2")
    await button(card, "恢复实例存储").click()
    await button(alert, "取消").click()
    assert.equal(destination.kind, "oss")
    await button(card, "恢复实例存储").click()
    await button(alert, "恢复实例存储").click()
    await button(card, "恢复实例存储").waitFor({ state: "detached" })
    await mode.getByText("当前实例").waitFor()
    assert.deepEqual(destination, { kind: "instance" })
    assert.equal(state.active, "2")
    assert.equal(state.mode, "offline")
    state.releases = state.releases.filter((r) => r.id === "1")
    activate("1")
    await page.reload()
    await mode.getByText("历史存储来源未确认").waitFor()
    await mode.click()
    await page.getByRole("option", { name: "官方更新源" }).click()
    await button(card, "保存").click()
    await mode.getByText("官方更新源").waitFor()
    await packageRow("2.0.1").getByText("备用离线版本").waitFor()
    await mode.click()
    await page.getByRole("option", { name: "历史存储来源未确认" }).click()
    assert.ok(await button(card, "保存").isDisabled())
    await card.getByLabel("选择生效版本").click()
    await page.getByRole("option", { name: /2.0.1/ }).click()
    assert.equal(state.mode, "online")
    await button(card, "保存").click()
    await packageRow("2.0.1").getByText("当前版本").waitFor()
    assert.equal(state.mode, "offline")
    assert.equal(state.active, "1")
    for (const [updateMode, kind, expected] of [
      ["offline", "unknown", /版本已登记，当前版本未变/],
      ["online", "instance", /备用离线版本已更新/],
      ["offline", "instance", /新版本已生效/],
    ]) {
      state.mode = updateMode
      state.releases = [{ ...release(1), storage_kind: kind }]
      activate("1")
      await page.goto("http://dist.test/admin/resources/imports")
      await button(page, "导入资源包").click()
      await dialog.locator('input[type="file"][multiple]').setInputFiles({
        name: "client.zip",
        mimeType: "application/zip",
        buffer: zip,
      })
      await button(dialog, "上传并预览").click()
      await dialog.getByText(/发布不会切换更新源/).waitFor()
      await button(dialog, "确认发布").click()
      await dialog.getByText(expected).waitFor()
      assert.equal(state.active, kind === "unknown" ? "1" : "4")
      assert.equal(state.mode, updateMode)
      const manage = dialog.getByRole("link", { name: "前往系统设置" })
      if (kind === "unknown" || updateMode === "online") {
        await manage.click()
        await mode.waitFor()
        assert.equal(new URL(page.url()).hash, "#distribution")
        assert.equal(state.mode, updateMode)
      } else assert.equal(await manage.count(), 0)
    }
    destination = { kind: "oss", bucket: "external" }
    state.storage_kind = "oss"
    await page.goto("http://dist.test/admin/settings/other")
    await mode.getByText("当前实例").waitFor()
    await button(card, "导入客户端包").click()
    await fileInput.setInputFiles({name:"client.zip",mimeType:"application/zip",buffer:zip})
    await button(dialog,"上传并预览").click()
    await button(dialog,"确认发布").waitFor()
    assert.equal(previewTarget, "instance")
    const written = chunksWritten
    await button(dialog,"稍后继续").click()
    await page.goto("http://dist.test/admin/resources/imports")
    await button(page,"继续确认").click()
    const preview = button(dialog,"解析并预览")
    assert.ok(await preview.isDisabled())
    for(const [label,kind] of [["外部对象存储（OSS）","oss"],["当前实例","instance"]]) {
      await dialog.getByLabel("存储方式").click()
      await page.getByRole("option",{name:label,exact:true}).click()
      await preview.click()
      await button(dialog,"确认发布").waitFor()
      assert.equal(previewTarget,kind)
    }
    await button(dialog,"确认发布").click()
    await dialog.getByText(/新版本已生效/).waitFor()
    assert.equal(state.releases[0].storage_kind,"instance")
    assert.equal(chunksWritten,written)
    assert.deepEqual(errors, [])
    console.log(
      width + "px 邮件、更新源、OSS、续传目标重选、发布、指定版本回退与删除通过"
    )
    await page.close()
  }
} finally {
  await browser.close()
}

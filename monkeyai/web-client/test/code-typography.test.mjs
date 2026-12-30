import assert from "node:assert/strict"
import { readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import test from "node:test"
import postcss from "postcss"
import config from "../postcss.config.cjs"

const require = createRequire(import.meta.url)
const sheet = from => postcss.parse(readFileSync(from, "utf8"), { from })
const declarations = rule => Object.fromEntries(rule.nodes.map(d => [d.prop, d.value]))

test("Maple 两种字重按 unicode-range 加载，分片不内联，基础字符优先用本地核心字体", async () => {
  const from = require.resolve("../src/index.css")
  const css = sheet(from)
  // 还原导入后的声明来源，确保插件只匹配包内分片，不改写应用自己的字体 URL。
  css.walkAtRules("import", rule => {
    if (rule.params.includes("@automann/")) rule.replaceWith(sheet(require.resolve(JSON.parse(rule.params))).nodes.slice())
  })
  const { root } = await postcss(config.plugins).process(css, { from })
  const shards = new Set(), cores = new Set()
  root.walkAtRules("font-face", rule => {
    const face = declarations(rule)
    if (face["font-family"] !== '"Maple Mono CN"') return
    const weight = face["font-weight"]
    assert.equal(face["font-display"], "swap")
    assert.match(face["unicode-range"], /^U\+/)
    const [, file, query] = /^url\("([^"?]+\.woff2)(\?no-inline)?"\)/.exec(face.src)
    const size = statSync(resolve(dirname(rule.source.input.file), file)).size
    if (rule.source.input.file === from) {
      assert.equal(query, undefined)
      assert.ok(size >= 4096)
      assert.match(face["unicode-range"], /U\+0020-007E/)
      cores.add(weight)
    } else {
      assert.equal(query, "?no-inline")
      assert.ok(!cores.has(weight), "同字重的核心字体应在分片之后声明")
      shards.add(weight)
    }
  })
  assert.deepEqual(shards, new Set(["300", "400"]))
  assert.deepEqual(cores, shards)
})

test("用户围栏、助手代码及行号共用两格制表位，折叠过程保留助手和引用的字重", async () => {
  const from = require.resolve("../src/pages/client/device-chat.css")
  const { root } = await postcss(config.plugins).process(sheet(from), { from })
  const styles = selector => {
    const values = {}
    root.walkRules(rule => { if (rule.selectors.includes(selector)) Object.assign(values, declarations(rule)) })
    return values
  }
  for (const selector of [".dc-user-bubble .dc-markdown pre", ".dc-markdown .dc-code-scroll pre", ".dc-code-scroll .dc-lines"]) {
    const code = styles(selector)
    assert.equal(code.font, "var(--code-block-font)")
    assert.equal(code["font-variant-ligatures"], "none")
    assert.equal(code["tab-size"], "2")
  }
  const body = '.dc-message[data-role="assistant"] .dc-markdown'
  assert.equal(styles(body + " :not(pre) > code")["font-weight"], "var(--dc-inline-code-weight, var(--weight-code-block))")
  assert.equal(styles(body + " blockquote")["--dc-inline-code-weight"], "400")
})

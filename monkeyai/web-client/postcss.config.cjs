const legacySelectors = {
  postcssPlugin: "admin-chrome86-selectors",
  Once(root) {
    root.walkRules((rule) => {
      // Chrome 86 predates :where(). The following preset expands :is() into
      // ordinary selectors. Restrict this to generated selectors, not class names.
      rule.selector = rule.selector.replace(/:where\(/g, ":is(")
    })
  },
}

module.exports = {
  plugins: [
    require("tailwindcss"),
    require("./scripts/postcss-logical-fallbacks.cjs"),
    legacySelectors,
    {
      postcssPlugin: "web-client-maple-font-shards",
      Declaration: {
        src(decl) {
          // 小分片也应按 unicode-range 请求，避免 Vite 将它们转成首屏 CSS 里的 base64。
          if (!/[\\/]@automann[\\/]maple-mono-cn[\\/]/.test(decl.source?.input.file)) return
          decl.value = decl.value.replace(/\.woff2(?=["']?\))/g, ".woff2?no-inline")
        },
      },
    },
    require("postcss-preset-env")({
      browsers: ["Chrome >= 86"],
      stage: false,
      features: {
        "nesting-rules": true,
        "is-pseudo-class": true,
        "has-pseudo-class": { preserve: true },
        // Keep native direction-aware declarations; the fixed-LTR transform breaks RTL.
        "logical-properties-and-values": false,
        "media-query-ranges": true,
      },
    }),
    require("autoprefixer")({ overrideBrowserslist: ["Chrome >= 86"] }),
    {
      postcssPlugin: "web-client-generated-declaration-source",
      OnceExit(root) {
        // Vite resolves asset URLs relative to the declaration's source file.
        root.walkDecls((decl) => {
          if (decl.source?.input.file) return
          for (let parent = decl.parent; parent; parent = parent.parent) {
            if (parent.source?.input.file) {
              decl.source = parent.source
              break
            }
          }
        })
      },
    },
  ],
}

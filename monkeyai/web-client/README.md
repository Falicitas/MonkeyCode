# MonkeyAI Web Client

这个工程负责浏览器里的 Client 工作台、设备连接与会话。源码、依赖锁、样式和静态资源都在本目录内。登录页、授权页和管理后台仍在老 web 工程。

在本目录使用与原工程相同的 Node 和 pnpm 10.12.4：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开开发服务器输出地址的 `/client/` 路径。会话、登录和设备 OAuth 仍依赖现有站点。开发时可用 `MONKEYAI_DEV_BACKEND_URL` 指向完整测试站点（默认 `http://localhost:8080`）；若设备 API 使用不同上游，另设 `MONKEYAI_DEV_API_URL`。

`pnpm test` 运行客户端单测；`pnpm build` 类型检查并生成 `dist/`，静态资源前缀是 `/client/`。路由保留 `/client/devices/:machineId` 和 `/client/oauth/callback`，不额外设置路由前缀。

## 本地双 Vite 联调

只开发 Client 时，可以单独启动本工程。要从本地登录页验证「个人工作台 / 管理后台」分流，需要同时运行两个 Vite：老 `web` 是浏览器入口（5173），`web-client` 提供工作台（5174）。浏览器始终使用 5173，因为当前测试后端登记的本机 OAuth 回调来源是 `http://localhost:5173`。

首次联调请在本机 `monkeyai/web/vite.config.ts` 的 `server.proxy` 中补上这条规则（已有则跳过）。它不在仓库默认配置中；只设环境变量不会自动开启转发：

```ts
...(process.env.MONKEYAI_DEV_CLIENT_URL ? {
  "^/client(?:/|[?]|$)": { target: process.env.MONKEYAI_DEV_CLIENT_URL, changeOrigin: true, ws: true },
} : {}),
```

分别在两个终端启动；老 `web` 沿用平时的测试后端配置：

```sh
# 终端一，在 monkeyai/web-client 下
pnpm install --frozen-lockfile && pnpm dev --port 5174 --strictPort

# 终端二，在 monkeyai/web 下
pnpm install --frozen-lockfile && MONKEYAI_DEV_CLIENT_URL=http://localhost:5174 pnpm dev --port 5173 --strictPort
```

从 `http://localhost:5173/login` 登录。普通成员在当前窗口进入 `/client/`；分组主管和超管点 Client 开新窗口，点管理后台留在原窗口。只有 `/client` 和 `/client/` 下的请求转给 5174，`/client-login` 和 API 仍走原路径。

## 给工作台接入一台独立 Linux 设备

打开「设置 → 设备 → 添加设备 → 独立运行」，选择目标机器的 x64 或 ARM64。页面会从当前站点读取设备授权能力、验证发行签名、检查安装文件。检查通过后，可以复制安装命令，或下载已校验的安装包，传到目标机后在文件所在目录运行页面给出的命令。按终端提示用同一工作台账号确认设备码。设备上线后，粘贴安装终端显示的设备 ID 打开工作区；已有设备应保持不变。

配置在 `public/runtime-install.json`，构建后对应 `/client/runtime-install.json`。只放公开信息，不放令牌或私钥：

| 字段 | 用途 |
| --- | --- |
| `readBase` | 浏览器读取清单、探测并下载文件的根路径。默认是同源的 `/client/runtime-releases/`。 |
| `downloadBase` | **新设备**下载文件的根地址，默认是桌面端的正式发行目录。不要填写开发机的 localhost。两个地址应提供同一份发行文件。 |
| `publicKey` | 与发行渠道相符的 Ed25519 SPKI PEM 公钥，对应 `runtime-v1`。不从清单里读取公钥。 |

**本地联调**：使用上面的 `pnpm dev` 即可，不必改 `vite.config.ts`。代理位于 `/client/` 下，工作台从 5173 打开时也不需要改 Origin 或放开任意来源。用其他端口时，让登录站点的 `MONKEYAI_DEV_CLIENT_URL` 指向该客户端即可。更换代理上游可设 `MONKEYAI_RUNTIME_RELEASE_URL`，设为空可关闭；修改开发代理目标后需重新启动自己的开发服务。

**测试或生产站点**：Vite 的代理不会进入静态包。在现有网关将 `/client/runtime-releases/` 前缀换成 `downloadBase` 后转发，允许匿名 GET、HEAD 和单字节范围读取，不转发工作台 Cookie 或 Authorization。也可以将 `readBase` 指向已允许工作台跨域读取的镜像；跨域镜像若只支持范围请求，须暴露 `Content-Range` 响应头。根地址下的布局为 `linux/{x64,arm64}/latest.json` 和同目录的版本化安装包。服务器的 OAuth 发现文档须公布新机器可达的地址，支持设备码授权和运行时中转。

验收时先切两种架构，确认显示的版本和命令对应所选架构，命令里没有开发机地址或登录令牌。仅看到版本代表发行包可用；新旧设备同时在列表中、新设备在线且能打开工作区，才表示第二台机器接入成功。

## 测试服务器与生产部署

双 Vite 只用于本地源码联调。发布时，`web/dist/` 放进静态根目录，`web-client/dist/` 放进其 `client/` 子目录。仍使用原 `admin` 前端镜像和静态容器，不新增服务；API、OAuth 和设备 WebSocket 沿用入口网关的原代理。

仅在本机构建镜像，不上传或切换服务（从仓库根目录执行）：

```sh
make -C monkeyai image-admin ADMIN_IMAGE=monkeyai-admin:split-check
```

若要先在本机检查静态分流，可运行 `docker run --rm -p 127.0.0.1:8180:8080 monkeyai-admin:split-check`。在另一个终端检查，`/client`、`/client/`、设备深链和 `/client/oauth/callback` 应与 `/client/index.html` 返回同一份 HTML；`/admin/`、`/client-login`、`/device` 应与 `/index.html` 相同；不存在的 `/client/assets/missing.js` 应返回 404。该静态容器不包含后端，完整登录与 OAuth 需经测试站点网关验收。

部署沿用维护者自己的脚本。若脚本直接调用 `docker buildx build`，从 `monkeyai/` 目录构建时保留 `./web` 为主上下文，并传入 `--build-context web-client=./web-client`；使用 `make image-admin` 则已包含该参数。

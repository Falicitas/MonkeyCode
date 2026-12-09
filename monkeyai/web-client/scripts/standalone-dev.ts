import { readFileSync } from 'node:fs';
import { mergeConfig, type ProxyOptions } from 'vite';
import base from '../vite.config.ts';

// 放在 /client/ 下，现有 5173 工作台转到任意客户端端口时仍是同源请求。
const prefix = '/client/runtime-releases/';
const route = '^' + prefix + 'linux/(x64|arm64)/(?:latest\\.json|monkeyai-runtime-\\d+\\.\\d+\\.\\d+-linux-\\1)$';
function proxyFor(upstream: URL): ProxyOptions {
  return {
    target: upstream.origin, changeOrigin: true, followRedirects: false,
    rewrite: path => upstream.pathname.replace(/\/$/, '') + '/' + path.slice(prefix.length),
    bypass: req => req.method === 'GET' || req.method === 'HEAD' ? undefined : false,
    configure(server) {
      // 请求只去固定的公共文件地址，工作台的登录信息不应发给发行站。
      server.on('proxyReq', req => {
        for (const name of req.getHeaderNames()) {
          if (!['host', 'accept', 'range', 'user-agent'].includes(name)) req.removeHeader(name);
        }
      });
      server.on('proxyRes', res => { delete res.headers['set-cookie']; });
    },
  };
}

function devConfig() {
  try {
    const config = JSON.parse(readFileSync(new URL('../public/runtime-install.json', import.meta.url), 'utf8'));
    const target = process.env.MONKEYAI_RUNTIME_RELEASE_URL ?? config.downloadBase;
    if (config.readBase !== prefix || !target) return base;
    const upstream = new URL(target);
    if (!['https:', 'http:'].includes(upstream.protocol) || upstream.username || upstream.password || upstream.search || upstream.hash) return base;
    return mergeConfig(base, { server: { proxy: { [route]: proxyFor(upstream) } } });
  } catch { return base; } // 缺少安装配置时仍允许开发工作台，其余请求沿用原配置。
}

export default devConfig();

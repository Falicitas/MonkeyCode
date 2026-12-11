import { InstallIssue, record, releasePublicKey, runtimeFeed, verifyRelease } from './standalone-release.ts';
import type { LinuxArch, RuntimeRelease } from './standalone-release.ts';

interface InstallTarget {
  readonly server: string;
  readonly serverId: string;
  readonly userId: string;
}

export interface InstallOffer extends InstallTarget, RuntimeRelease {
  readonly download: string;
}

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const UNSUPPORTED = '当前服务器不支持设备码授权或远程连接。';
const CONFIG_PATH = '/client/runtime-install.json';
const BRANDING_PATH = '/api/auth/v1/branding';
const DISCOVERY_PATH = '/.well-known/oauth-authorization-server';
const MAX_DOCUMENT = 96 * 1024;
const REQUEST: RequestInit = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store' };
// 发行目录可用 307 指向实际对象；不把工作台凭据带给下载站。
const RELEASE_REQUEST: RequestInit = { ...REQUEST, redirect: 'follow' };

async function readDocument(url: URL, signal: AbortSignal, missing: string, failed: string, init = REQUEST): Promise<unknown> {
  const response = await fetch(url, { ...init, headers: { Accept: 'application/json' }, signal });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_DOCUMENT) {
    await response.body?.cancel();
    throw new InstallIssue(response.status === 404 ? missing : failed);
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_DOCUMENT);
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (used + value.length > MAX_DOCUMENT) { await reader.cancel(); throw new InstallIssue(failed); }
      bytes.set(value, used);
      used += value.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used)));
  } catch { throw new InstallIssue(failed); }
  finally { reader.releaseLock(); }
}

function loopback(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '[::1]' || host === '0.0.0.0';
}

/** 联调时浏览器可能在 localhost，执行机应使用同源发现文档声明的公开服务器地址。 */
function installTarget(raw: unknown, userId: string): InstallTarget {
  if (!UUID.test(userId)) throw new InstallIssue('请先使用工作台账号登录。');
  if (!record(raw) || typeof raw.issuer !== 'string' || typeof raw.device_authorization_endpoint !== 'string' ||
      !Array.isArray(raw.grant_types_supported) || !raw.grant_types_supported.includes('urn:ietf:params:oauth:grant-type:device_code') ||
      !record(raw.monkeyai_runtime)) throw new InstallIssue(UNSUPPORTED);
  const { server_id: serverId, features } = raw.monkeyai_runtime;
  if (typeof serverId !== 'string' || !UUID.test(serverId) || !record(features) ||
      features.device_grant !== true || features.runtime_relay !== true) throw new InstallIssue(UNSUPPORTED);
  let server: URL, endpoint: URL;
  try { server = new URL(raw.issuer); endpoint = new URL(raw.device_authorization_endpoint); }
  catch { throw new InstallIssue(UNSUPPORTED); }
  if (!['http:', 'https:'].includes(server.protocol) || server.search || server.hash || server.username || server.password ||
      endpoint.origin !== server.origin || endpoint.username || endpoint.password) throw new InstallIssue(UNSUPPORTED);
  if (loopback(server.hostname)) throw new InstallIssue('服务器公布的是本机地址，请管理员改成新设备能访问的地址。');
  return { server: server.href.replace(/\/$/, ''), serverId, userId };
}

async function checkFile(url: URL, size: number, signal: AbortSignal): Promise<void> {
  let response = await fetch(url, { ...RELEASE_REQUEST, method: 'HEAD', signal });
  if (response.status === 405 || response.status === 501) {
    await response.body?.cancel();
    response = await fetch(url, { ...RELEASE_REQUEST, headers: { Range: 'bytes=0-0' }, signal });
  }
  await response.body?.cancel();
  if (response.status === 404) throw new InstallIssue('已找到发行清单，但安装包尚未发布。');
  if (!response.ok) throw new InstallIssue('无法检查安装包，请确认下载源可访问后重试。');
  const length = response.headers.get('content-length');
  const partial = response.status === 206;
  if ((!partial && response.status !== 200) || (partial && response.headers.get('content-range') !== 'bytes 0-0/' + size) ||
      (length !== null && (!/^\d+$/.test(length) || Number(length) !== (partial ? 1 : size))) ||
      /text\/html/i.test(response.headers.get('content-type') ?? '')) {
    throw new InstallIssue('下载源返回的文件与发行清单不符。');
  }
}

interface OfferRequest {
  readonly pageOrigin: string;
  readonly userId: string;
  readonly arch: LinuxArch;
  readonly signal: AbortSignal;
}

/** 本站配置和授权发现使用同源 Cookie；发行源探测不携带工作台凭据。 */
export async function loadInstallOffer(request: OfferRequest): Promise<InstallOffer> {
  const { pageOrigin, userId, arch, signal } = request;
  const [branding, config, discovery] = await Promise.all([
    readDocument(new URL(BRANDING_PATH, pageOrigin), signal, '本站未提供客户端分发设置。', '无法读取本站的客户端分发设置。',
      { ...REQUEST, credentials: 'same-origin' }),
    readDocument(new URL(CONFIG_PATH, pageOrigin), signal, '工作台缺少安装包配置。', '无法读取工作台的安装包配置。',
      { ...REQUEST, credentials: 'same-origin' }),
    readDocument(new URL(DISCOVERY_PATH, pageOrigin), signal, UNSUPPORTED, '无法读取当前服务器的设备授权信息。',
      { ...REQUEST, credentials: 'same-origin' }),
  ]);
  const base = runtimeFeed(branding);
  const publicKey = releasePublicKey(config);
  const target = installTarget(discovery, userId);
  const manifest = await readDocument(new URL('linux/' + arch + '/latest.json', base), signal,
    '本站发行源未发布 Linux ' + arch + ' 的发行清单。', '下载源没有返回有效的发行清单。', RELEASE_REQUEST);
  const release = await verifyRelease(manifest, publicKey, arch);
  const download = new URL(release.path, base);
  if (loopback(download.hostname)) throw new InstallIssue('安装包下载地址指向本机，请配置新设备能访问的下载源。');
  await checkFile(download, release.size, signal);
  return { ...target, ...release, download: download.href };
}

/** 只有用户点下载时才读取包体；达到声明长度且摘要正确后才允许保存。 */
export async function verifiedInstaller(offer: InstallOffer, signal: AbortSignal): Promise<Blob> {
  const { sha256 } = await import('@noble/hashes/sha2.js');
  const response = await fetch(offer.download, { ...RELEASE_REQUEST, signal });
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > offer.size) {
    await response.body?.cancel();
    throw new InstallIssue('无法取得完整安装包，请重试。');
  }
  const hash = sha256.create(), chunks: BlobPart[] = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > offer.size) { await reader.cancel(); break; }
      hash.update(value);
      chunks.push(value);
    }
    const digest = Array.from(hash.digest(), byte => byte.toString(16).padStart(2, '0')).join('');
    if (size !== offer.size || digest !== offer.sha256) throw new InstallIssue('安装包校验失败，文件没有保存。');
    return new Blob(chunks, { type: 'application/octet-stream' });
  } finally { reader.releaseLock(); hash.destroy(); }
}

function quote(value: string): string { return "'" + value.replace(/'/g, "'\\''") + "'"; }

/** 浏览器不知道文件是否真的保存。由目标机选择来源，只执行私有目录中已校验的副本。 */
export function installationCommand(offer: InstallOffer): string {
  const localFile = quote('./' + offer.filename);
  const executable = '"$dir/monkeyai-runtime"';
  const setup = executable + ' setup --server ' + quote(offer.server) + ' --server-id ' + quote(offer.serverId) + ' --user ' + quote(offer.userId);
  return [
    '(', '  set -eu',
    '  [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = ' + (offer.arch === 'x64' ? 'x86_64' : 'aarch64') +
      ' ] || { echo "请使用匹配的 Linux 架构" >&2; exit 1; }',
    '  dir="$(mktemp -d)"', '  trap \'rm -rf "$dir"\' EXIT',
    '  if [ -f ' + localFile + ' ]; then',
    '    cp ' + localFile + ' ' + executable,
    '  else',
    '    curl --fail --silent --show-error --location --max-redirs 5 --proto-redir =https --retry 2 --connect-timeout 15 --max-time 300 --max-filesize ' + offer.size +
      ' --output ' + executable + ' ' + quote(offer.download),
    '  fi',
    '  printf \'%s  %s\\n\' ' + quote(offer.sha256) + ' ' + executable +
      ' | sha256sum --check --status || { echo "安装包校验失败，未执行安装。" >&2; exit 1; }',
    '  chmod 700 ' + executable,
    '  if [ "$(id -u)" -eq 0 ]; then ' + setup + '; else sudo -- ' + setup + '; fi', ')',
  ].join('\n');
}

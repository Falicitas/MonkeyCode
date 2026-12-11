import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadInstallOffer, installationCommand, verifiedInstaller } from '../src/lib/standalone-install.ts'
import { releasePublicKey, verifyRelease } from '../src/lib/standalone-release.ts'

const pageOrigin = 'http://localhost:5173', server = 'https://server.example', mirror = 'https://packages.example/runtime/'
const userId = '00000000-0000-4000-8000-000000000001', serverId = '00000000-0000-4000-8000-000000000002'
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const config = { publicKey: publicKey.export({ format: 'pem', type: 'spki' }) }
const key = releasePublicKey(config)
const offlineFeed = server + '/client-dl/desktop/runtime/'
const branding = (mode, runtime) => ({client_updates: { mode, feed_urls: { runtime } }})
const discovery = { issuer: server, device_authorization_endpoint: server + '/oauth/device/authorization',
  grant_types_supported: ['urn:ietf:params:oauth:grant-type:device_code'],
  monkeyai_runtime: { server_id: serverId, features: { device_grant: true, runtime_relay: true } } }
const file = Buffer.from('#!/bin/sh\nprintf "%s\\n" "$@" > "$CHECK_ROOT/setup.args"\n')
const sha256 = createHash('sha256').update(file).digest('hex')
function manifest(arch = 'x64') {
  return { schema: 1, version: '1.2.3', runtimeRevision: 'r', engineRevision: 'e',
    createdAt: new Date(Date.now() - 3600000).toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
    artifacts: [{ os: 'linux', arch, path: 'linux/' + arch + '/monkeyai-runtime-1.2.3-linux-' + arch, sha256, size: file.length }] }
}
function signed(doc) {
  const payload = Buffer.from(JSON.stringify(doc))
  return { keyId: 'runtime-v1', payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') }
}
function routes(t, arch, options = {}) {
  const base = options.base ?? mirror
  const requests = [], payload = manifest(arch), artifact = new URL(payload.artifacts[0].path, base).href
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    url = String(url); requests.push([init.method ?? 'GET', url])
    const siteConfig = [
      '/api/auth/v1/branding', '/client/runtime-install.json', '/.well-known/oauth-authorization-server',
    ].some(path => url === pageOrigin + path)
    assert.equal(init.credentials, siteConfig ? 'same-origin' : 'omit')
    assert.equal(init.redirect, url.startsWith(base) ? 'follow' : 'error')
    assert.equal(new Headers(init.headers).has('Authorization'), false)
    if (url === pageOrigin + '/client/runtime-install.json') return Response.json(options.config ?? config)
    if (url === pageOrigin + '/api/auth/v1/branding') return Response.json(options.branding ?? branding('online', mirror))
    if (url === pageOrigin + '/.well-known/oauth-authorization-server') return Response.json(options.discovery ?? discovery)
    if (url === new URL('linux/' + arch + '/latest.json', base).href) return Response.json(options.envelope ?? signed(payload), { status: options.manifestStatus ?? 200 })
    if (url === artifact && init.method === 'HEAD') return new Response(null, { status: options.headStatus ?? 200, headers: { 'content-length': String(options.length ?? file.length) } })
    if (url === artifact && new Headers(init.headers).get('Range') === 'bytes=0-0') return new Response(file.subarray(0, 1), { status: 206, headers: { 'Content-Range': 'bytes 0-0/' + (options.rangeLength ?? file.length), 'Content-Length': '1' } })
    if (url === artifact && !init.method) return new Response(options.file ?? file)
    throw new Error('意外请求 ' + url)
  })
  return { requests, load: () => loadInstallOffer({ pageOrigin, arch, userId, signal: new AbortController().signal }) }
}

for (const [mode, base] of [['offline', offlineFeed], ['online', mirror]]) for (const arch of ['x64', 'arm64']) test(mode + '/' + arch + '：从本站公布的地址读取清单、探测和下载安装包', async t => {
  const { load, requests } = routes(t, arch, { base, branding: branding(mode, base.slice(0, -1)) })
  const offer = await load(); assert.equal(offer.arch, arch); assert.equal(offer.version, '1.2.3')
  assert.equal(offer.download, base + offer.path)
  assert.deepEqual(requests.slice(-2), [['GET', base + 'linux/' + arch + '/latest.json'], ['HEAD', offer.download]])
  const blob = await verifiedInstaller(offer, new AbortController().signal)
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), file); assert.deepEqual(requests.at(-1), ['GET', offer.download])
  const cmd = installationCommand(offer)
  assert.ok(cmd.includes(offer.download)); assert.match(cmd, /--location --max-redirs 5 --proto-redir =https/)
  assert.equal(spawnSync('sh', ['-n'], { input: cmd }).status, 0); assert.doesNotMatch(cmd, /localhost|Bearer/)
  assert.ok(cmd.includes("--server '" + server + "' --server-id '" + serverId + "' --user '" + userId + "'"))
  assert.ok(cmd.includes(sha256)); assert.ok(cmd.includes(arch === 'x64' ? 'x86_64' : 'aarch64'))
})

test('不信任换掉的公钥、签名、架构或签名清单中的文件路径', async () => {
  const envelope = signed(manifest())
  const fake = Buffer.from(envelope.signature, 'base64'); fake[0] ^= 1
  const wrongKey = releasePublicKey({ publicKey: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }) })
  await assert.rejects(verifyRelease(envelope, wrongKey, 'x64'), /未通过/)
  for (const invalid of [{ ...envelope, keyId: 'other' }, { ...envelope, signature: fake.toString('base64') },
    { ...envelope, payload: signed(manifest('arm64')).payload }]) await assert.rejects(verifyRelease(invalid, key, 'x64'), /未通过/)
  await assert.rejects(verifyRelease(envelope, key, 'arm64'), /未通过/)
  const doc = manifest(); doc.artifacts[0].path = '../../other'; await assert.rejects(verifyRelease(signed(doc), key, 'x64'), /未通过/)
})

test('过期、未来或过长有效期的已签名清单也不可用', async () => {
  const time = offset => new Date(Date.now() + offset).toISOString()
  for (const [createdAt, expiresAt, reason] of [[time(-2000), time(-1000), /过期/], [time(600000), time(1000000), /未通过/],
    [time(-1000), time(181 * 86400000), /未通过/]]) {
    await assert.rejects(verifyRelease(signed({ ...manifest(), createdAt, expiresAt }), key, 'x64'), reason)
  }
})

for (const [title, options, error] of [
  ['老服务端没有分发字段', { branding: {} }, /未公布/],
  ['离线分发缺少 runtime，不回退公网', { branding: branding('offline', '') }, /未公布/],
  ['账号凭据不能出现在下载地址', { branding: branding('online', 'https://name:pass@packages.example/') }, /地址无效/],
  ['服务端未启用中转', { discovery: { ...discovery, monkeyai_runtime: { server_id: serverId, features: { device_grant: true } } } }, /不支持/],
  ['授权端点与服务器不匹配', { discovery: { ...discovery, device_authorization_endpoint: 'https://other.example/oauth' } }, /不支持/],
  ['没有设备授权类型', { discovery: { ...discovery, grant_types_supported: [] } }, /不支持/],
  ['服务器只公布回环地址', { discovery: { ...discovery, issuer: pageOrigin, device_authorization_endpoint: pageOrigin + '/oauth/device/authorization' } }, /本机地址/],
  ['镜像未发布指定清单', { manifestStatus: 404 }, /未发布 Linux x64 的发行清单/],
  ['包体尚未发布', { headStatus: 404 }, /尚未发布/], ['包体长度不符', { length: 1 }, /不符/],
  ['单字节探测的总长度错误', { headStatus: 405, rangeLength: 300 }, /不符/],
]) test(title + '时不给出安装信息', async t => { await assert.rejects(routes(t, 'x64', options).load(), error) })

test('不支持 HEAD 时检查一个字节；用户下载时再校验整个文件的 SHA-256', async t => {
  const { load, requests } = routes(t, 'arm64', { headStatus: 405 }); const offer = await load()
  assert.equal(requests.length, 6); const blob = await verifiedInstaller(offer, new AbortController().signal)
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), file); assert.equal(requests.length, 7)
})
test('拒绝保存等长但摘要不同的文件', async t => {
  const { load } = routes(t, 'x64', { file: Buffer.alloc(file.length) }); const offer = await load()
  await assert.rejects(verifiedInstaller(offer, new AbortController().signal), /校验失败/)
})

// 运行页面真正生成的 sh 命令；下载、提权和安装程序仅在临时目录里记录调用。
for (const [label, local, downloadOK, machine, success] of [
  ['未保存安装包时在线安装', null, true, 'x86_64', true],
  ['当前目录有匹配包时离线安装', file, false, 'x86_64', true],
  ['本地包损坏时停止，不悄悄改用网络', Buffer.alloc(file.length), true, 'x86_64', false],
  ['下载到的包损坏时不执行', null, false, 'x86_64', false],
  ['目标架构不符时不下载或安装', null, true, 'aarch64', false],
]) test(label, async t => {
  const offer = await routes(t, 'x64').load()
  const root = mkdtempSync(join(tmpdir(), 'runtime 安装-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, 'bin'), scratch = join(root, 'tmp')
  mkdirSync(bin); mkdirSync(scratch)
  const stub = (name, body) => writeFileSync(join(bin, name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o700 })
  stub('uname', 'case "$1" in -s) echo Linux;; -m) echo "$CHECK_MACHINE";; *) exit 1;; esac')
  stub('id', 'echo 1000')
  stub('sudo', '[ "$1" = -- ]; shift; : > "$CHECK_ROOT/sudo"; exec "$@"')
  stub('curl', [
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = --output ]; then shift; out=$1; fi',
    '  last=$1; shift',
    'done',
    'printf "%s" "$last" > "$CHECK_ROOT/request.url"',
    'cp "$CHECK_ROOT/remote" "$out"',
  ].join('\n'))
  if (process.platform === 'darwin') stub('sha256sum', 'exec shasum -a 256 "$@"')
  writeFileSync(join(root, 'remote'), downloadOK ? file : Buffer.alloc(file.length))
  const localPath = join(root, offer.filename)
  if (local) writeFileSync(localPath, local, { mode: 0o600 })
  const result = spawnSync('/bin/sh', ['-c', installationCommand(offer)], {
    cwd: root, env: { PATH: bin + ':/usr/bin:/bin', TMPDIR: scratch, CHECK_ROOT: root, CHECK_MACHINE: machine },
    encoding: 'utf8', timeout: 5000,
  })
  assert.ifError(result.error); assert.notEqual(result.status, null)
  assert.equal(result.status === 0, success, result.stderr)
  const request = join(root, 'request.url')
  assert.equal(existsSync(request), local === null && machine === 'x86_64')
  if (existsSync(request)) assert.equal(readFileSync(request, 'utf8'), offer.download)
  assert.equal(existsSync(join(root, 'sudo')), success)
  assert.equal(existsSync(join(root, 'setup.args')), success)
  if (success) assert.deepEqual(readFileSync(join(root, 'setup.args'), 'utf8').trimEnd().split('\n'),
    ['setup', '--server', server, '--server-id', serverId, '--user', userId])
  if (local) assert.equal(statSync(localPath).mode & 0o111, 0)
  assert.deepEqual(readdirSync(scratch), [])
})

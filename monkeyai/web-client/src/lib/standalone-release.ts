/** 桌面 Runtime 的签名清单。公钥只取自工作台自己的配置，不信任发行站返回的密钥。 */
export type LinuxArch = 'x64' | 'arm64';

export interface RuntimeRelease {
  readonly arch: LinuxArch;
  readonly version: string;
  readonly filename: string;
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  readonly expiresAt: number;
}

export class InstallIssue extends Error {}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const INVALID = '发行清单未通过校验，没有生成安装命令。';
const INVALID_CONFIG = '工作台的发行公钥无效，请联系管理员。';

function base64(value: unknown, limit: number): Uint8Array {
  if (typeof value !== 'string' || !value || value.length > 4 * Math.ceil(limit / 3)) {
    throw new InstallIssue(INVALID);
  }
  const decoded = atob(value);
  if (decoded.length > limit || btoa(decoded) !== value) throw new InstallIssue(INVALID);
  return Uint8Array.from(decoded, char => char.charCodeAt(0));
}

/** 在线、离线由本站决定，网页只消费同一个 runtime 目录字段。 */
export function runtimeFeed(branding: unknown): URL {
  const updates = record(branding) ? branding.client_updates : undefined;
  const raw = record(updates) && record(updates.feed_urls) ? updates.feed_urls.runtime : undefined;
  if (typeof raw !== 'string' || !raw.trim()) throw new InstallIssue('本站未公布独立运行安装包的发行地址，请检查客户端分发设置。');
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url;
  } catch { throw new InstallIssue('本站公布的运行时发行地址无效。'); }
}

export function releasePublicKey(raw: unknown): Uint8Array {
  if (!record(raw)) throw new InstallIssue(INVALID_CONFIG);
  try {
    const pem = typeof raw.publicKey === 'string' && raw.publicKey.trim().match(
      /^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+?)\s+-----END PUBLIC KEY-----$/,
    );
    if (!pem) throw new InstallIssue(INVALID_CONFIG);
    const der = base64(pem[1].replace(/\s/g, ''), 44);
    // RFC 8410 Ed25519 SubjectPublicKeyInfo，后 32 字节是原始公钥。
    const prefix = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
    if (der.length !== 44 || !prefix.every((byte, i) => byte === der[i])) throw new InstallIssue(INVALID_CONFIG);
    return der.slice(prefix.length);
  } catch { throw new InstallIssue(INVALID_CONFIG); }
}

function fields(value: unknown, allowed: string): Record<string, unknown> {
  if (!record(value) || Object.keys(value).some(key => !allowed.split(' ').includes(key))) {
    throw new InstallIssue(INVALID);
  }
  return value;
}

function releaseTime(value: unknown): bigint {
  const parts = typeof value === 'string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!parts) throw new InstallIssue(INVALID);
  const [, clock, fraction = '', zone] = parts;
  const millis = Date.parse(clock + zone);
  if (!Number.isFinite(millis) || new Date(clock + 'Z').toISOString().slice(0, 19) !== clock) {
    throw new InstallIssue(INVALID);
  }
  return BigInt(millis) * 1_000_000n + BigInt(fraction.slice(0, 9).padEnd(9, '0'));
}

/** 先验证原始字节的 Ed25519 签名，再解析唯一的 Linux 发行文件。 */
export async function verifyRelease(raw: unknown, publicKey: Uint8Array, arch: LinuxArch): Promise<RuntimeRelease> {
  try {
    const envelope = fields(raw, 'keyId payload signature');
    if (envelope.keyId !== 'runtime-v1') throw new InstallIssue(INVALID);
    const payload = base64(envelope.payload, 65536);
    const signature = base64(envelope.signature, 64);
    const { ed25519 } = await import('@noble/curves/ed25519.js');
    if (!ed25519.verify(signature, payload, publicKey, { zip215: false })) throw new InstallIssue(INVALID);
    const manifest = fields(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)),
      'schema version runtimeRevision engineRevision createdAt expiresAt artifacts');
    const { version, artifacts } = manifest;
    if (manifest.schema !== 1 || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
      typeof manifest.runtimeRevision !== 'string' || !manifest.runtimeRevision ||
      typeof manifest.engineRevision !== 'string' || !manifest.engineRevision ||
      !Array.isArray(artifacts) || artifacts.length !== 1) throw new InstallIssue(INVALID);

    const created = releaseTime(manifest.createdAt), expires = releaseTime(manifest.expiresAt);
    const now = BigInt(Date.now()) * 1_000_000n, second = 1_000_000_000n;
    if (created > now + 300n * second || expires <= created || expires - created > 180n * 86400n * second) {
      throw new InstallIssue(INVALID);
    }
    if (expires <= now) throw new InstallIssue('发行清单已过期，请管理员更新清单后重试。');
    const file = fields(artifacts[0], 'os arch path sha256 size');
    const filename = 'monkeyai-runtime-' + version + '-linux-' + arch;
    const path = 'linux/' + arch + '/' + filename;
    if (file.os !== 'linux' || file.arch !== arch || file.path !== path ||
      typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) ||
      typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 1024 ** 3) {
      throw new InstallIssue(INVALID);
    }
    return { arch, version, filename, path, sha256: file.sha256, size: file.size, expiresAt: Number(expires / 1_000_000n) };
  } catch (error) {
    if (error instanceof InstallIssue) throw error;
    throw new InstallIssue(INVALID);
  }
}

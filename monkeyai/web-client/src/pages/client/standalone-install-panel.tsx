import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { writeClipboard } from '@/lib/clipboard';
import { installationCommand, loadInstallOffer, verifiedInstaller } from '@/lib/standalone-install';
import type { InstallOffer } from '@/lib/standalone-install';
import { InstallIssue, type LinuxArch } from '@/lib/standalone-release';

interface Props { readonly user: string; readonly accountName: string; readonly onConnect: () => void }
type Result = { kind: 'loading' } | { kind: 'ready'; offer: InstallOffer } | { kind: 'error'; message: string };

/** 架构、账号或弹窗切换时卸载本次查询，旧结果不能回填另一台设备的命令。 */
export function StandaloneInstallPanel(props: Props) {
  const [arch, setArch] = useState<LinuxArch>('x64');
  const [attempt, setAttempt] = useState(0);
  return <div className="space-y-4">
    <div role="group" aria-label="目标设备架构" className="space-y-2">
      <p className="text-sm text-muted-foreground">目标设备架构</p>
      <div className="flex gap-2">{(['x64', 'arm64'] as const).map(value => <Button key={value} type="button" size="sm"
        variant={arch === value ? 'default' : 'outline'} aria-pressed={arch === value} onClick={() => setArch(value)}>
        Linux {value === 'arm64' ? 'ARM64' : 'x64'}</Button>)}</div>
    </div>
    <InstallSteps key={props.user + ':' + arch + ':' + attempt} {...props} arch={arch} retry={() => setAttempt(n => n + 1)} />
  </div>;
}

function InstallSteps({ arch, user, accountName, onConnect, retry }: Props & { arch: LinuxArch; retry(): void }) {
  const [result, setResult] = useState<Result>({ kind: 'loading' });
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const pendingDownload = useRef<AbortController | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const request = new AbortController();
    const timer = window.setTimeout(() => {
      request.abort(); setResult({ kind: 'error', message: '检查超时，请确认工作台能访问下载源后重试。' });
    }, 20_000);
    void loadInstallOffer({ pageOrigin: location.origin, userId: user, arch, signal: request.signal }).then(offer => {
      if (!request.signal.aborted) setResult({ kind: 'ready', offer });
    }).catch((reason: unknown) => {
      if (!request.signal.aborted) setResult({ kind: 'error', message: reason instanceof InstallIssue ? reason.message :
        '无法读取安装信息，请检查服务器网络，以及下载源是否允许工作台访问。' });
    }).finally(() => { clearTimeout(timer); request.abort(); });
    return () => { clearTimeout(timer); request.abort(); pendingDownload.current?.abort(); };
  }, [arch, user]);

  const offer = result.kind === 'ready' ? result.offer : null;
  useEffect(() => {
    if (!offer) return;
    // 浏览器的定时器最多约 24 天，而清单可能有效 90 天。
    let timer: number;
    const check = () => {
      const remaining = offer.expiresAt - Date.now();
      if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 2_000_000_000));
      else { pendingDownload.current?.abort(); setResult({ kind: 'error', message: '发行清单已过期，请重新检查。' }); }
    };
    check();
    return () => clearTimeout(timer);
  }, [offer]);

  if (!offer) return result.kind === 'error'
    ? <div className="space-y-2"><p role="alert" className="text-sm text-destructive">{result.message}</p>
      <Button type="button" size="sm" variant="outline" onClick={retry}>重新检查</Button></div>
    : <p role="status" className="py-3 text-sm text-muted-foreground">正在检查安装包和服务器…</p>;
  const command = installationCommand(offer);
  async function copy() {
    try { await writeClipboard(command); setCopied(true); setError(''); }
    catch { if (details.current) details.current.open = true; setError('浏览器无法复制，请手动复制下方命令。'); }
  }
  async function download(current: InstallOffer) {
    if (pendingDownload.current) return;
    const controller = new AbortController(); pendingDownload.current = controller;
    const timer = window.setTimeout(() => { setError('下载超时，请重试。'); controller.abort(); }, 300_000);
    setDownloading(true); setError('');
    try {
      const blob = await verifiedInstaller(current, controller.signal);
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a'); link.href = href; link.download = current.filename; link.click();
      } finally { window.setTimeout(() => URL.revokeObjectURL(href), 60_000); }
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof InstallIssue ? reason.message : '下载失败，请重试。');
    } finally { clearTimeout(timer); pendingDownload.current = null; setDownloading(false); }
  }
  return <div className="min-w-0 space-y-3 text-sm">
    <p role="status" className="text-muted-foreground">Linux {arch === 'arm64' ? 'ARM64' : 'x64'} · {offer.version}</p>
    <ol className="list-decimal space-y-2 pl-5 leading-relaxed">
      <li>在新设备的终端运行安装命令。如已传入安装包，在它所在的目录运行即可。
        <span className="block text-muted-foreground">建议用日常 Linux 账号执行，按提示使用 sudo；直接用 root 安装时，任务也会以 root 运行。</span></li>
      <li className="break-words">按终端提示打开授权页，用「{accountName}」确认设备码。服务器：{offer.server}</li>
      <li>设备上线后，可通过终端显示的设备 ID 打开工作区。若提示手动启动，请先按终端说明启动。</li>
    </ol>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" onClick={() => void copy()}>{copied ? '已复制' : '复制安装命令'}</Button>
      <Button type="button" size="sm" variant="outline" loading={downloading} onClick={() => void download(offer)}>
        {downloading ? '正在下载并校验' : '下载安装包'}</Button>
    </div>
    <details ref={details} className="text-muted-foreground"><summary className="cursor-pointer">查看安装命令</summary>
      <pre dir="ltr" className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{command}</pre></details>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <Button type="button" size="sm" variant="link" className="px-0" onClick={onConnect}>已安装，通过设备 ID 连接</Button>
  </div>;
}

import { translator, type Messages } from "@/i18n/translate";
import { useEffect, useRef, useState } from "react";
import { detectDevicePlatform } from "@/lib/device-platform";
import { ArrowRight, ArrowUpRight, ChevronDown, Info, Monitor, PanelsTopLeft, Smartphone } from 'lucide-react';

export type ClientOption = { label: string; href: string; arch?: string };
type Client = {
  deviceLabel: string;
  label: string;
  icon: string;
  href?: string;
  description?: string;
  downloadOptions?: readonly ClientOption[];
};

function LinuxMenu({ options, messages }: { options: readonly ClientOption[]; messages: Messages }) {
  const t = translator(messages);
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);
  return <div className="studio-client-linux-formats" ref={root} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null);
  }}>
    {['x64', 'arm64'].map(arch => <div key={arch}
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') setOpen(arch);
      }}
      onPointerLeave={event => {
        if (event.pointerType === 'mouse' && !event.currentTarget.querySelector('a:focus')) {
          setOpen(previous => previous === arch ? null : previous);
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setOpen(null);
          event.currentTarget.querySelector('button')?.focus();
        }
      }}>
      <button type="button" aria-expanded={open === arch} aria-label={'Linux ' + arch + ' · ' + t('选择下载格式')}
        onClick={event => {
          const mouse = (event.nativeEvent as PointerEvent).pointerType === 'mouse';
          setOpen(open === arch && !mouse ? null : arch);
        }}>
        {arch}<ChevronDown size={14} aria-hidden="true" />
      </button>
      <div className="studio-client-linux-menu" hidden={open !== arch}>
        {options.filter(item => item.arch === arch).map(option =>
          <a key={option.href} href={option.href} target="_blank" rel="noopener noreferrer"
            aria-label={'Linux ' + arch + ' · ' + option.label}>{option.label}</a>)}
      </div>
    </div>)}
  </div>;
}

function PlatformMark({ icon }: { icon: string }) {
  return <span className="studio-client-icon" aria-hidden="true">
    {icon === "harmony" ? <svg viewBox="0 0 24 24"><circle cx="12" cy="10" r="6.75" fill="none" stroke="currentColor" strokeWidth="2.3"/><path d="M6 21h12" stroke="#147ae4" strokeWidth="2.3" strokeLinecap="butt"/></svg>
      : icon === "chrome" ? <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#34a853" />
          <path fill="#ea4335" d="M2.47 6.5a11 11 0 0 1 19.06 0H12L7.24 14.75Z" />
          <path fill="#fbbc04" d="M21.53 6.5A11 11 0 0 1 12 23l4.76-8.25L12 6.5Z" />
          <circle cx="12" cy="12" r="4.85" fill="#4285f4" stroke="white" strokeWidth="1.3" />
        </svg>
      : icon === "web" ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.3" ry="9.5"/><path d="M3 12h18"/></svg>
      : icon === "win" ? <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true"><path fill="#087bc4" d="M2 2h9.3v9.3H2zm10.7 0H22v9.3h-9.3zM2 12.7h9.3V22H2zm10.7 0H22V22h-9.3z"/></svg>
      : icon === "mac" ? <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true"><path fill="#182926" d="M17.1 1c.1 2.6-2 5.1-4.6 5 .02-2.45 2.23-4.9 4.6-5ZM20.9 8.1c-3.6 2.2-3.3 7.05.6 8.6-.7 2-2.9 6.2-5.1 6-1.48 0-2.2-1-4.1-1-1.8 0-2.9 1.1-4.14 1.1-2.44 0-5.7-5.7-5.7-10.25 0-4.45 3.4-7.1 6.8-6.16 1.4.32 2.2.94 3.17.94 2 0 5-3.2 8.47.77Z"/></svg>
      : icon === "android" ? <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true"><path fill="none" stroke="#259954" strokeWidth="1.2" strokeLinecap="round" d="m5 4 2.6 4M19 4l-2.6 4"/><path fill="#31b965" d="M1 17a11 11 0 0 1 22 0z"/><path fill="none" stroke="white" strokeWidth="2" d="M7 13h.1m9.8 0h.1"/></svg>
      : <svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true"><g><path fill="#1d2e2c" d="M7 8C7-1 17-1 17 8c0 4 6 8 4 11-2 3-16 3-18 0-2-3 4-7 4-11Z"/><ellipse cx="12" cy="15.3" rx="5.4" ry="5.8" fill="white"/><ellipse cx="10.3" cy="7" rx="1.4" ry="2" fill="white"/><ellipse cx="13.7" cy="7" rx="1.4" ry="2" fill="white"/><circle cx="10.6" cy="7.3" r=".75"/><circle cx="13.5" cy="7.3" r=".75"/><path fill="#f0a820" d="M8.9 9Q12 6 15 9l-3 2zm-7 11 3-4 5 5q-1 2-8-1zm20.2 0-3-4-5 5q1 2 8-1z"/></g></svg>}
  </span>
}

export function ClientPlatformButton({ label, icon, href, description, downloadOptions, messages, current }: Client & { messages: Messages; current?: boolean }) {
  const t = translator(messages);
  const ActionIcon = icon === 'web' ? ArrowRight : ArrowUpRight;
  return <li className="studio-client" data-current-device={current || undefined}>
    <PlatformMark icon={icon} />
    <div>
      <div className="studio-client-heading">
        <strong>{label}</strong>
        {current && <span className="studio-client-device-badge">{t('当前设备')}</span>}
      </div>
      {icon === 'linux' ? <LinuxMenu options={downloadOptions ?? []} messages={messages} /> :
        <div className="studio-client-downloads">
          {downloadOptions?.map(option => <a key={option.href} href={option.href} target="_blank" rel="noopener noreferrer">{option.label}</a>)}
          {href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label + ' · ' + description}>
            {description}{icon !== 'android' && <ActionIcon size={14} aria-hidden="true" />}
          </a>}
        </div>}
    </div>
  </li>;
}

function currentPlatform(device: ReturnType<typeof detectDevicePlatform>) {
  if (!device) return;
  if (device.name.startsWith('macOS')) return 'macOS';
  if (device.name.startsWith('Windows')) return 'Windows';
  if (device.name.startsWith('Linux') || ['统信 UOS', '银河麒麟'].includes(device.name)) return 'Linux';
  if (device.name === '鸿蒙') return device.label ?? '鸿蒙桌面';
  return device.label;
}

export function ClientPlatforms({ groups, messages }: { groups: { key: "web" | "desktop" | "mobile"; label?: string; items: Client[] }[]; messages: Messages }) {
  const [device, setDevice] = useState<ReturnType<typeof detectDevicePlatform>>()
  useEffect(() => {
    const info = { userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints }
    setDevice(detectDevicePlatform(info))
  }, [])
  const current = currentPlatform(device);
  const t = translator(messages);
  return <div className="studio-client-groups">{groups.map(group => {
    const GroupIcon = { web: PanelsTopLeft, desktop: Monitor, mobile: Smartphone }[group.key];
    return <div key={group.key} className="studio-client-group">
      <h3><GroupIcon size={21} aria-hidden="true" />{group.label}</h3>
      <ul className="studio-client-platforms" aria-label={group.label}>
        {group.items.map(client => <ClientPlatformButton key={client.deviceLabel} messages={messages} {...client} current={current === client.deviceLabel} />)}
        {group.key === 'desktop' && <li className="studio-client-store-note">
          <Info size={16} aria-hidden="true" />
          {t("银河麒麟、统信 UOS 已上架官方应用商店，可在商店中搜索下载，也可以从上面的 Linux 链接下载 DEB 安装包 或 AppImage 独立版本。")}
        </li>}
      </ul>
    </div>;
  })}</div>;
}

import androidIcon from '@/assets/platforms/android.svg?url';
import appleIcon from '@/assets/platforms/apple.svg?url';
import harmonyIcon from '@/assets/platforms/harmonyos.webp?url';
import linuxIcon from '@/assets/platforms/linux.svg?url';
import windowsIcon from '@/assets/platforms/windows11.svg?url';
import { translator, type Messages } from "@/i18n/translate";
import { useEffect, useRef, useState } from "react";
import { detectDevicePlatform } from "@/lib/device-platform";
import { ArrowUpRight, ChevronDown, Info, Monitor, PanelsTopLeft, Smartphone } from 'lucide-react';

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

const platformIcons: Record<string, string> = {
  android: androidIcon,
  harmony: harmonyIcon,
  linux: linuxIcon,
  mac: appleIcon,
  win: windowsIcon,
};

function PlatformMark({ icon }: { icon: string }) {
  return <span className="studio-client-icon" aria-hidden="true">
    {platformIcons[icon] ? <img className={icon === 'harmony' ? 'rounded-[4px]' : undefined} src={platformIcons[icon]} alt="" width={32} height={32} />
      : icon === "chrome" ? <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="11" fill="#34a853" />
          <path fill="#ea4335" d="M2.47 6.5a11 11 0 0 1 19.06 0H12L7.24 14.75Z" />
          <path fill="#fbbc04" d="M21.53 6.5A11 11 0 0 1 12 23l4.76-8.25L12 6.5Z" />
          <circle cx="12" cy="12" r="4.85" fill="#4285f4" stroke="white" strokeWidth="1.3" />
        </svg>
      : null}
  </span>
}

export function ClientPlatformButton({ label, icon, href, description, downloadOptions, messages, current }: Client & { messages: Messages; current?: boolean }) {
  const t = translator(messages);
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
            {description}{icon !== 'android' && <ArrowUpRight size={14} aria-hidden="true" />}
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

import {
  Building2Icon,
  CloudIcon,
  GitBranchIcon,
  GitMergeIcon,
  GlobeIcon,
  KeyRoundIcon,
  PanelsTopLeftIcon,
  type LucideIcon,
} from "lucide-react"

const icons = {
  password: KeyRoundIcon,
  ldap: Building2Icon,
  github: GitBranchIcon,
  gitlab: GitMergeIcon,
  google: GlobeIcon,
  microsoft: PanelsTopLeftIcon,
  baizhiyun: CloudIcon,
  oidc: GlobeIcon,
}

export function LoginMethodIcon({
  provider,
}: {
  provider: keyof typeof icons
}) {
  return <SettingsItemIcon icon={icons[provider] ?? GlobeIcon} />
}

export function SettingsItemIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground"
    >
      <Icon className="size-4" strokeWidth={1.8} />
    </span>
  )
}

import {
  CloudIcon,
  GithubIcon,
  GitlabIcon,
  Globe02Icon,
  GoogleIcon,
  Key01Icon,
  MicrosoftIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

const icons = {
  password: Key01Icon,
  github: GithubIcon,
  gitlab: GitlabIcon,
  google: GoogleIcon,
  microsoft: MicrosoftIcon,
  baizhiyun: CloudIcon,
  oidc: Globe02Icon,
}

export function LoginMethodIcon({
  provider,
}: {
  provider: keyof typeof icons
}) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground"
    >
      <HugeiconsIcon
        icon={icons[provider] ?? Globe02Icon}
        className="size-4"
        strokeWidth={1.8}
      />
    </span>
  )
}

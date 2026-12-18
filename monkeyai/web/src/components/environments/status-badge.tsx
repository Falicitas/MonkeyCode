import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import { environmentState, type Environment } from "@/lib/environments"

const hostVariants = {
  online: "default",
  offline: "destructive",
  pending: "outline",
  expired: "outline",
  revoked: "secondary",
} as const

export function HostStatus({ status }: { status: keyof typeof hostVariants }) {
  const { t } = useTranslation()
  return (
    <Badge variant={hostVariants[status]}>
      {t(`pages.engineHosts.${status}`)}
    </Badge>
  )
}

export function EnvironmentStatus({
  environment,
}: {
  environment: Environment
}) {
  const { t } = useTranslation()
  const state = environmentState(environment)
  const variant =
    state === "running"
      ? "default"
      : state === "failed"
        ? "destructive"
        : state === "stopped" || state === "deleted"
          ? "secondary"
          : "outline"
  return (
    <Badge variant={variant}>
      {t(`environmentAdmin.states.${state}`)}
    </Badge>
  )
}

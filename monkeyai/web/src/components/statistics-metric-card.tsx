import { StatSkeleton } from "@/components/statistics-skeleton"
import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import type { LucideIcon } from "lucide-react"
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { cn } from "@/lib/utils"

export function StatisticsMetricCard({
  label,
  value,
  valueLabel,
  secondary,
  icon: Icon,
  period,
  hint,
  comparison,
  compact = false,
  loading = false,
  to,
  valueClassName,
  accessibleLabel = label,
}: {
  label: string
  value: string
  valueLabel?: string
  secondary?: {
    label: string
    value: string
    hint?: string
    valueClassName?: string
  }
  icon?: LucideIcon
  period?: string
  hint?: string
  comparison?: ReactNode
  compact?: boolean
  loading?: boolean
  to?: string
  valueClassName?: string
  accessibleLabel?: string
}) {
  const { t } = useTranslation()
  return (
    <Card
      role="group"
      aria-label={accessibleLabel}
      aria-busy={loading}
      size={compact ? "sm" : "default"}
      className="relative min-w-0"
    >
      <CardHeader>
        <CardTitle className="flex min-w-0 items-center gap-2">
          {Icon && <Icon className="size-4 shrink-0" aria-hidden="true" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        </CardTitle>
        {period && (
          <CardAction className="self-center text-xs text-muted-foreground">
            {period}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="mt-auto flex-row flex-wrap items-center justify-between">
        {loading ? (
          <StatSkeleton shape="metric" label={t("statistics.loading")} />
        ) : (
          <>
            {valueLabel && (
              <span className="text-muted-foreground">{valueLabel}</span>
            )}
            <strong
              title={hint}
              className={cn(
                "stat-value min-w-0 break-words tabular-nums",
                valueClassName
              )}
            >
              {to ? (
                <Link
                  to={to}
                  aria-label={label}
                  className="rounded-sm after:absolute after:inset-0 after:rounded-2xl hover:underline focus-visible:outline-ring"
                >
                  {value}
                </Link>
              ) : (
                value
              )}
            </strong>
            {comparison}
          </>
        )}
      </CardContent>
      {secondary && !loading && (
        <CardFooter className="flex-wrap justify-between gap-2">
          <span className="text-muted-foreground">{secondary.label}</span>
          <span
            title={secondary.hint}
            className={cn("font-medium tabular-nums", secondary.valueClassName)}
          >
            {secondary.value}
          </span>
        </CardFooter>
      )}
    </Card>
  )
}

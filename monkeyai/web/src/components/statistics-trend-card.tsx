import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { StatSkeleton } from "@/components/statistics-skeleton"
import type { LucideIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export type StatisticsTrendPoint = { date: string; count: number }

export function StatisticsTrendCard({
  icon: Icon,
  title,
  valueLabel = title,
  periodLabel,
  points,
  color,
  loading,
  formatValue,
}: {
  icon: LucideIcon
  title: string
  valueLabel?: string
  periodLabel: string
  points?: StatisticsTrendPoint[]
  color: string
  loading: boolean
  formatValue?: (value: number) => string
}) {
  const { t } = useTranslation()
  return (
    <Card className="min-w-0" role="figure" aria-label={title}>
      <CardHeader className="flex min-h-7 flex-row items-center gap-3">
        <Icon
          className="shrink-0 text-muted-foreground"

          size={16}
          strokeWidth={2}
        />
        <CardTitle className="min-w-0 flex-1">{title}</CardTitle>
        <span className="ms-auto shrink-0 font-mono text-xs text-muted-foreground/70">
          {periodLabel}
        </span>
      </CardHeader>
      <CardContent aria-busy={loading}>
        {loading ? (
          <StatSkeleton shape="chart" label={t("statistics.loading")} />
        ) : points ? (
          <StatisticsBarChart
            data={points}
            series={[{ key: "count", label: valueLabel, color }]}
            compact
            className="h-32"
            formatValue={formatValue}
          />
        ) : (
          <div className="flex h-32 items-center justify-center text-sm text-muted-foreground">
            —
          </div>
        )}
      </CardContent>
    </Card>
  )
}

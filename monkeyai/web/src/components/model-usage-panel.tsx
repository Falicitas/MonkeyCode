import { StatisticsTrendCard } from "@/components/statistics-trend-card"
import { statsColor } from "@/components/statistics-palette"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import { Activity, Coins, CircleDot, MessageSquare } from "lucide-react"
import { useTranslation } from "react-i18next"

import { MetricComparison } from "@/components/metric-comparison"
import { credits, creditUnits, formatCreditUnits } from "@/lib/billing"

import { formatStatCount, type ModelOverview } from "@/lib/statistics"

const modelColors = {
  credits: statsColor.credits,
  model_calls: statsColor.volume,
  input_tokens: statsColor.input,
  output_tokens: statsColor.output,
}
const modelIcons = {
  model_calls: Activity,
  credits: Coins,
  input_tokens: CircleDot,
  output_tokens: MessageSquare,
}
const metrics = [
  ["model_calls", "modelCalls"],
  ["input_tokens", "inputTokens"],
  ["output_tokens", "outputTokens"],
  ["credits", "modelConsumption"],
] as const
const charts = [
  ["model_calls", "callsTrend"],
  ["credits", "creditsTrend"],
  ["input_tokens", "inputTrend"],
  ["output_tokens", "outputTrend"],
] as const
export function ModelUsagePanel({
  model,
  days,
}: {
  model: Pick<ModelOverview, "hours" | "days" | "previous_usage">
  days: number
}) {
  const { t, i18n } = useTranslation()

  const hourly = days === 1
  const points = hourly ? model.hours : model.days.slice(-days)
  const previous = model.previous_usage?.[days]
  const prior = { ...previous, credits: creditUnits(previous?.credits) }
  const locale = i18n.resolvedLanguage ?? i18n.language
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const formatCount = (value: number) => formatStatCount(value, compact)
  const formatMetric = (value: number | bigint) =>
    typeof value === "bigint"
      ? formatCreditUnits(value, locale)
      : formatCount(value)
  const totals = {
    model_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    credits: 0n,
  }
  for (const row of points) {
    totals.model_calls += row.model_calls
    totals.input_tokens += row.input_tokens
    totals.output_tokens += row.output_tokens
    totals.credits += creditUnits(row.credits) ?? 0n
  }
  const labels = Object.fromEntries(
    metrics.map(([k, id]) => [k, t("pages.realtimeStatus.metrics." + id)])
  )
  const periodLabel = hourly
    ? t("analytics.lastDay")
    : t("pages.sessionReporting.taskAnalysis.period", { count: days })
  const chartData = points.map((r) => ({
    ...r,
    rawCredits: r.credits,
    credits: Number(r.credits),
  }))
  return (
    <section aria-label={t("analytics.history")} className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(([k]) => (
          <StatisticsMetricCard
            key={k}
            icon={modelIcons[k]}
            label={labels[k]}
            value={formatMetric(totals[k])}
            hint={
              k === "credits"
                ? formatCreditUnits(totals.credits, locale)
                : totals[k].toLocaleString(locale)
            }
            comparison={
              <MetricComparison
                value={totals[k]}
                prior={prior[k]}
                formatPrior={formatMetric}
              />
            }
          />
        ))}
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {charts.map(([k, titleKey]) => (
          <StatisticsTrendCard
            key={k}
            role="region"
            title={t("analytics." + titleKey)}
            periodLabel={periodLabel}
            points={chartData}
            series={[
              {
                key: k,
                label: labels[k],
                color: modelColors[k],
              },
            ]}
            formatValue={
              k === "credits"
                ? (_, row) => credits(String(row.rawCredits), locale)
                : formatCount
            }
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {hourly ? t("analytics.hourly") : t("analytics.daily")}
      </p>
    </section>
  )
}

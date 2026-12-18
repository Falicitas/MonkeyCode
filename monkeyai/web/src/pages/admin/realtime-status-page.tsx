import { SkeletonCard, MetricSkeletons } from "@/components/statistics-skeleton"
import { statsColor } from "@/components/statistics-palette"
import {
  Activity,
  MessageSquare,
  Clock,
  Gauge,
  ListCheck,
  CircleDot,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Card, CardContent } from "@/components/ui/card"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import { StatisticsTrendCard as TrendCard } from "@/components/statistics-trend-card"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { StatisticsBlock } from "@/components/statistics-block"
import { StatisticsDistributionCard } from "@/components/statistics-distribution-card"
import { modelDistribution } from "@/components/message-distribution"
import { useState } from "react"
import { ModelUsagePanel } from "@/components/model-usage-panel"
import { StatisticsPeriodComparison as MetricComparison } from "@/components/statistics-period-comparison"
import { useStatistics } from "@/hooks/use-statistics"
import { formatStatCount, type ModelOverview } from "@/lib/statistics"

const metricColors = {
  good: "text-[var(--success)]",
  warning: "text-[var(--warning)]",
  bad: "text-[var(--destructive)]",
}

function rateColor(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return undefined
  if (value > 90) return metricColors.good
  if (value > 70) return metricColors.warning
  return metricColors.bad
}

function durationColor(
  value: number | null | undefined,
  goodThroughMs: number,
  warningThroughMs: number
) {
  if (value == null || !Number.isFinite(value)) return undefined
  if (value <= goodThroughMs) return metricColors.good
  if (value <= warningThroughMs) return metricColors.warning
  return metricColors.bad
}

function ModelHealth({ quality }: { quality?: ModelOverview["last_30m"] }) {
  const { t, i18n } = useTranslation()
  if (!quality || quality.rpm === 0) {
    return (
      <Card>
        <CardContent role="status" className="text-muted-foreground">
          {quality ? t("analytics.noCalls") : t("analytics.unavailable")}
        </CardContent>
      </Card>
    )
  }
  const number = new Intl.NumberFormat(i18n.resolvedLanguage, {
    maximumFractionDigits: 1,
  })
  const percent = (v: number | null) =>
    v == null ? t("analytics.unobserved") : number.format(v) + "%"
  const seconds = (v: number | null) =>
    v == null
      ? t("analytics.unobserved")
      : t("pages.realtimeStatus.units.seconds", {
          count: number.format(v / 1000),
        })
  return (
    <div className="grid min-w-0 gap-3 lg:grid-cols-3">
      <StatisticsMetricCard
        label={t("analytics.performance")}
        icon={ListCheck}
        valueLabel={t("pages.realtimeStatus.metrics.modelSuccessRate")}
        value={percent(quality.model_success_rate)}
        valueClassName={rateColor(quality.model_success_rate)}
        secondary={{
          label: t("pages.realtimeStatus.metrics.cacheHitRate"),
          value: percent(quality.cache_hit_rate),
        }}
      />
      <StatisticsMetricCard
        label={t("analytics.speed")}
        icon={Clock}
        valueLabel={t("analytics.firstToken")}
        value={seconds(quality.avg_first_token_time)}
        valueClassName={durationColor(quality.avg_first_token_time, 3000, 6000)}
        secondary={{
          label: t("analytics.responseTime"),
          value: seconds(quality.avg_response_time),
          valueClassName: durationColor(
            quality.avg_response_time,
            10000,
            30000
          ),
        }}
      />
      <StatisticsMetricCard
        label={t("analytics.throughput")}
        icon={Gauge}
        valueLabel={t("analytics.tpm")}
        value={formatStatCount(quality.tpm, number)}
        hint={"TPM · " + t("analytics.tpm")}
        secondary={{
          label: t("analytics.rpm"),
          value: formatStatCount(quality.rpm, number),
          hint: "RPM · " + t("analytics.rpm"),
        }}
      />
    </div>
  )
}

const METRICS = [
  { key: "model_calls", labelKey: "modelCalls", icon: Activity },
  { key: "input_tokens", labelKey: "inputTokens", icon: CircleDot },
  { key: "output_tokens", labelKey: "outputTokens", icon: MessageSquare },
] as const satisfies readonly {
  key: keyof ModelOverview["last_24h"]
  labelKey: string
  icon: LucideIcon
}[]

export function RealtimeStatusPage({
  overviewOnly = false,
}: {
  overviewOnly?: boolean
}) {
  return overviewOnly ? <ModelOverviewCards /> : <ModelPageBlocks />
}
const modelPath = "/api/admin/v1/statistics/models/overview?block="
function ModelPageBlocks() {
  const { t, i18n } = useTranslation()
  const health = t("pages.realtimeStatus.sections.modelHealth")
  const distribution = t(
    "pages.sessionReporting.taskAnalysis.modelMessageDistribution"
  )
  const [days, setDays] = useState(30)
  return (
    <section className="flex w-full min-w-0 flex-col gap-6 px-4 py-5 sm:px-6">
      <StatisticsTimeRange days={days} onChange={setDays} />
      <StatisticsBlock<Pick<ModelOverview, "hours" | "days" | "previous_usage">>
        path={modelPath + "usage"}
        label={t("analytics.history")}
        skeleton={
          <div className="space-y-4">
            <MetricSkeletons
              columns="grid-cols-2 lg:grid-cols-4"
              labels={[
                "modelCalls",
                "inputTokens",
                "outputTokens",
                "modelConsumption",
              ].map((id) => t("pages.realtimeStatus.metrics." + id))}
            />
            <div className="grid gap-4 lg:grid-cols-2">
              {[
                t("analytics.callsTrend"),
                t("analytics.creditsTrend"),
                t("analytics.inputTrend"),
                t("analytics.outputTrend"),
              ].map((label) => (
                <SkeletonCard key={label} shape="chart" label={label} />
              ))}
            </div>
          </div>
        }
      >
        {(data) => <ModelUsagePanel model={data} days={days} />}
      </StatisticsBlock>
      <StatisticsBlock<Pick<ModelOverview, "message_distributions">>
        path={modelPath + "distribution"}
        label={distribution}
        skeleton={<SkeletonCard shape="distribution" label={distribution} />}
      >
        {(data) => (
          <StatisticsDistributionCard
            {...modelDistribution(
              t,
              i18n.resolvedLanguage ?? i18n.language,
              days,
              data.message_distributions?.[days]
            )}
          />
        )}
      </StatisticsBlock>
      <section className="space-y-3" aria-label={health}>
        <header className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-base font-semibold">{health}</h2>
          <span className="text-xs text-muted-foreground">
            {t("analytics.last30m")}
          </span>
        </header>
        <StatisticsBlock<Pick<ModelOverview, "last_30m">>
          path={modelPath + "quality"}
          label={health}
          skeleton={
            <MetricSkeletons
              columns="lg:grid-cols-3"
              labels={[
                t("analytics.performance"),
                t("analytics.speed"),
                t("analytics.throughput"),
              ]}
            />
          }
        >
          {(data) => <ModelHealth quality={data.last_30m} />}
        </StatisticsBlock>
      </section>
    </section>
  )
}
function ModelOverviewCards() {
  const { i18n, t } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const tokenFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  })
  const formatTrendAmount = (value: number) =>
    formatStatCount(value, tokenFormatter)
  const modelRequest = useStatistics<ModelOverview>(
    "/api/admin/v1/statistics/models/overview",
    0,
    { retryAction: false }
  )
  const model = modelRequest.data
  const summary = model?.last_24h
  const modelDays =
    model?.days?.length === 90 &&
    model.days.every(
      (day) =>
        typeof day.date === "string" &&
        Number.isFinite(day.model_calls) &&
        Number.isFinite(day.input_tokens) &&
        Number.isFinite(day.output_tokens) &&
        typeof day.credits === "string" &&
        day.credits.trim() !== "" &&
        Number.isFinite(Number(day.credits))
    )
      ? model.days
      : undefined
  const modelInputTrend = modelDays?.map((day) => ({
    date: day.date,
    count: day.input_tokens,
  }))
  const modelOutputTrend = modelDays?.map((day) => ({
    date: day.date,
    count: day.output_tokens,
  }))
  const renderMetric = (metric: (typeof METRICS)[number]) => {
    return (
      <StatisticsMetricCard
        key={metric.key}
        icon={metric.icon}
        label={t("pages.realtimeStatus.metrics." + metric.labelKey)}
        value={
          summary?.[metric.key] == null
            ? "—"
            : formatTrendAmount(summary[metric.key])
        }
        loading={modelRequest.loading}
        period={t("pages.realtimeStatus.period24h")}
        comparison={
          <MetricComparison
            current={summary?.[metric.key]}
            previous={model?.previous_24h?.[metric.key]}
          />
        }
      />
    )
  }

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-5">
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {METRICS.map(renderMetric)}
        </div>
        <div className="flex flex-col gap-2">
          <div className="grid gap-5 lg:grid-cols-2">
            <TrendCard
              icon={CircleDot}
              title={t("pages.realtimeStatus.metrics.inputTokens")}
              periodLabel={t("pages.realtimeStatus.period90d")}
              points={modelInputTrend}
              loading={modelRequest.loading}
              formatValue={formatTrendAmount}
              color={statsColor.input}
            />
            <TrendCard
              icon={MessageSquare}
              title={t("pages.realtimeStatus.metrics.outputTokens")}
              periodLabel={t("pages.realtimeStatus.period90d")}
              points={modelOutputTrend}
              loading={modelRequest.loading}
              formatValue={formatTrendAmount}
              color={statsColor.output}
            />
          </div>
        </div>
      </div>
    </section>
  )
}

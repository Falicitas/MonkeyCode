import { StatisticsTrendCard } from "@/components/statistics-trend-card"
import { SkeletonCard, StatSkeleton } from "@/components/statistics-skeleton"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import { statsColor } from "@/components/statistics-palette"
import { MetricComparison } from "@/components/metric-comparison"
import { useState, type ReactNode } from "react"
import { StatisticsBlock } from "@/components/statistics-block"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { useTranslation } from "react-i18next"
import { MessageSquare, Clock, Gauge, ListCheck } from "lucide-react"
import type { LucideIcon } from "lucide-react"

import { TaskOverviewCards } from "@/components/task-overview-cards"
import { StatisticsDistributionCard } from "@/components/statistics-distribution-card"
import {
  modelDistribution,
  outcomeDistribution,
} from "@/components/message-distribution"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { useStatistics } from "@/hooks/use-statistics"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { formatStatCount, type SessionOverview } from "@/lib/statistics"
import { cn } from "@/lib/utils"

const key = "pages.sessionReporting.taskAnalysis"

function AnalysisCard({
  title,
  icon: Icon,
  children,
}: {
  title: string
  icon: LucideIcon
  children: ReactNode
}) {
  return (
    <Card className="min-w-0 gap-4" role="region" aria-label={title}>
      <CardHeader className="flex min-h-7 flex-row items-center gap-2 px-5 py-0">
        <Icon
          className="shrink-0 text-muted-foreground"
          size={16}
          strokeWidth={2}
        />
        <CardTitle className="min-w-0 flex-1">{title}</CardTitle>
      </CardHeader>
      <CardContent className="min-w-0 flex-1 px-5">{children}</CardContent>
    </Card>
  )
}

export function TaskAnalysisPage({
  overviewOnly = false,
}: {
  overviewOnly?: boolean
}) {
  return overviewOnly ? <SessionOverviewCards /> : <SessionBlocks />
}
const sessionPath =
  "/api/admin/v1/statistics/session-reporting/sessions/overview"
const summaryGrid =
  "grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,3fr)]"
function SessionBlocks() {
  const { t } = useTranslation()
  const [days, setDays] = useState(30)
  return (
    <section className="flex w-full min-w-0 flex-1 flex-col gap-5 px-4 py-5 sm:px-6">
      <StatisticsTimeRange days={days} onChange={setDays} />
      <StatisticsBlock<SessionOverview>
        path={sessionPath}
        label={t("analytics.sessions")}
        skeleton={
          <>
            <div className={summaryGrid}>
              <SkeletonCard label={t("analytics.allSessions")} shape="metric" />
              <SkeletonCard label={t("analytics.allMessages")} shape="metric" />
              <Card className="col-span-2 gap-3 p-4 lg:col-span-1">
                <div className="grid grid-cols-3 gap-3">
                  {[
                    t("pages.realtimeStatus.metrics.newTasks"),
                    t("pages.realtimeStatus.metrics.activeTasks"),
                    t(key + ".newMessages"),
                  ].map((label) => (
                    <StatSkeleton key={label} shape="metric" label={label} />
                  ))}
                </div>
              </Card>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <SkeletonCard label={t("analytics.newMessages")} shape="chart" />
              <SkeletonCard label={t("analytics.sessionTrend")} shape="chart" />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              {[
                t("analytics.duration"),
                t("analytics.perSession"),
                t(key + ".modelMessageDistribution"),
                t(key + ".conversationResults"),
              ].map((label, i) => (
                <SkeletonCard
                  key={label}
                  label={label}
                  shape={i < 2 ? "metric" : "distribution"}
                />
              ))}
            </div>
          </>
        }
      >
        {(data) => (
          <>
            <TaskAnalysisContent days={days} overview={data} />
            <MessageAnalysis overview={data} />
          </>
        )}
      </StatisticsBlock>
    </section>
  )
}
function SessionOverviewCards() {
  const { t } = useTranslation()
  const request = useStatistics<SessionOverview>(sessionPath, 0, {
    retryAction: false,
  })
  if (request.loading || request.data)
    return (
      <section className="flex min-w-0 flex-col gap-5">
        <TaskOverviewCards
          overview={request.data}
          loading={request.loading}
          modelUsage={null}
          overviewOnly
        />
      </section>
    )
  if (!request.data)
    return (
      <section
        className={cn(
          "flex flex-col items-center justify-center gap-3 text-center",
          "min-h-20"
        )}
        role="alert"
      >
        <p className="text-sm text-muted-foreground">
          {t(`${key}.loadFailed`)}
        </p>
        <Button variant="outline" onClick={request.reload}>
          {t("statistics.retry")}
        </Button>
      </section>
    )
  return null
}

function TaskAnalysisContent({
  overview,
  days,
}: {
  overview: Omit<SessionOverview, "last_24h">
  days: number
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const hourly = days === 1
  const periodLabel = hourly
    ? t("analytics.lastDay")
    : t(key + ".period", { count: days })
  const prior = overview.previous_activity?.[days]
  const points = hourly ? overview.hours : overview.days.slice(-days)
  const trends = [
    {
      field: "messages",
      total: points.reduce((n, r) => n + r.messages, 0),
      label: t(key + ".newMessages"),
      color: statsColor.volume,
    },
    {
      field: "new_sessions",
      total: points.reduce((n, r) => n + r.new_sessions, 0),
      label: t("pages.realtimeStatus.metrics.newTasks"),
      color: statsColor.new,
    },
    {
      field: "active_sessions",
      total: hourly
        ? overview.active_sessions_24h
        : overview.active_by_range[days],
      label: t("pages.realtimeStatus.metrics.activeTasks"),
      color: statsColor.active,
    },
  ] as const
  const charts = [
    {
      title: t("analytics.newMessages"),
      icon: MessageSquare,
      series: [trends[0]],
    },
    {
      title: t("analytics.sessionTrend"),
      icon: ListCheck,
      series: trends.slice(1),
    },
  ]
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const number = new Intl.NumberFormat(locale)
  return (
    <>
      <div className={summaryGrid}>
        <StatisticsMetricCard
          label={t("analytics.allSessions")}
          icon={ListCheck}
          value={formatStatCount(overview.total_sessions, compact)}
          hint={number.format(overview.total_sessions)}
        />
        <StatisticsMetricCard
          label={t("analytics.allMessages")}
          icon={MessageSquare}
          value={formatStatCount(overview.total_messages, compact)}
          hint={number.format(overview.total_messages)}
        />
        <Card
          role="region"
          aria-label={t("analytics.sessionMetrics", { period: periodLabel })}
          className="col-span-2 min-w-0 justify-center px-1 py-4 lg:col-span-1"
        >
          <dl className="grid grid-cols-3">
            {[trends[1], trends[2], trends[0]].map(
              ({ field, label, total }) => (
                <div
                  key={field}
                  className="relative min-w-0 px-2 before:absolute before:start-0 before:top-1/2 before:h-8 before:-translate-y-1/2 before:border-s before:border-border first:before:hidden sm:px-4"
                >
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 [&>div]:ms-0 [&>div]:items-start">
                    <strong
                      className="stat-value tabular-nums"
                      title={number.format(total)}
                    >
                      {formatStatCount(total, compact)}
                    </strong>
                    <MetricComparison
                      value={total}
                      prior={prior?.[field]}
                      formatPrior={(n) => number.format(n)}
                    />
                  </dd>
                </div>
              )
            )}
          </dl>
        </Card>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {charts.map(({ title, icon, series }) => (
          <StatisticsTrendCard
            key={title}
            role="region"
            title={title}
            icon={icon}
            periodLabel={periodLabel}
            points={points}
            series={series.map(({ field, label, color, total }) => ({
              key: field,
              label,
              color,
              value: total,
            }))}
            formatValue={(n) => formatStatCount(n, compact)}
            hint={
              <>
                {hourly ? t("analytics.hourly") : t("analytics.daily")}{" "}
                {series.length > 1 && t("analytics.distinctSessions")}
              </>
            }
          />
        ))}
      </div>
    </>
  )
}
function MessageAnalysis({
  overview,
}: {
  overview: Pick<SessionOverview, "last_24h">
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const last24hMessageCounts = overview.last_24h.messages_per_session
  const last24hSummary = overview.last_24h.duration_seconds
  const number = new Intl.NumberFormat(locale)
  const messageCount = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  })
  const duration = (seconds: number) => {
    const rounded = Math.round(seconds)
    const minutes = Math.floor(rounded / 60)
    const rest = rounded % 60
    return minutes
      ? rest
        ? t(`${key}.minutesSeconds`, { minutes, seconds: rest })
        : t(`${key}.minutes`, { count: minutes })
      : t(`${key}.seconds`, { count: rest })
  }
  const metrics = [
    {
      name: "average",
      value:
        last24hSummary.average == null ? "—" : duration(last24hSummary.average),
      icon: Clock,
    },
    {
      name: "p10",
      value: last24hSummary.p10 == null ? "—" : duration(last24hSummary.p10),
      icon: Clock,
    },
    {
      name: "p90",
      value: last24hSummary.p90 == null ? "—" : duration(last24hSummary.p90),
      icon: Gauge,
    },
  ]

  const messageMetrics = [
    {
      name: "averageMessages",
      value:
        last24hMessageCounts.average == null
          ? "—"
          : messageCount.format(last24hMessageCounts.average),
      icon: MessageSquare,
    },
    {
      name: "p10Messages",
      value:
        last24hMessageCounts.p10 == null
          ? "—"
          : number.format(last24hMessageCounts.p10),
      icon: MessageSquare,
    },
    {
      name: "p90Messages",
      value:
        last24hMessageCounts.p90 == null
          ? "—"
          : number.format(last24hMessageCounts.p90),
      icon: MessageSquare,
    },
  ]

  return (
    <>
      <header className="flex items-baseline gap-2">
        <h2 className="text-base font-semibold">
          {t("analytics.messageStats")}
        </h2>
        <span className="text-xs text-muted-foreground">
          {t("analytics.lastDay")}
        </span>
      </header>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {[metrics, messageMetrics].map((group, index) => (
          <AnalysisCard
            key={index}
            title={
              index === 0 ? t("analytics.duration") : t("analytics.perSession")
            }
            icon={index === 0 ? Clock : MessageSquare}
          >
            <dl className="grid grid-cols-3 gap-2">
              {group.map((m) => (
                <div key={m.name} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t(key + "." + m.name)}
                  </dt>
                  <dd className="mt-2">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span
                            tabIndex={0}
                            className="rounded text-base font-medium tabular-nums"
                          />
                        }
                      >
                        {m.value}
                      </TooltipTrigger>
                      <TooltipContent className="max-w-[min(20rem,calc(100vw-2rem))]">
                        {t(key + ".hints." + m.name)}
                      </TooltipContent>
                    </Tooltip>
                  </dd>
                </div>
              ))}
            </dl>
          </AnalysisCard>
        ))}
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <StatisticsDistributionCard
          {...modelDistribution(t, locale, 1, {
            total_messages: overview.last_24h.messages,
            models: overview.last_24h.models,
          })}
        />
        <StatisticsDistributionCard
          {...outcomeDistribution(t, locale, overview.last_24h)}
        />
      </div>
    </>
  )
}

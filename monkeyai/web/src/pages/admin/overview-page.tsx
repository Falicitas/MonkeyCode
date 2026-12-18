import { StatisticsTrendCard } from "@/components/statistics-trend-card"
import { statsColor } from "@/components/statistics-palette"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import {
  UsersRound,
  Activity,
  Users,
  ListChecks,
  MessageSquare,
} from "lucide-react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { MetricComparison } from "@/components/metric-comparison"
import { TableLoadError } from "@/components/table-load-error"
import { useStatistics } from "@/hooks/use-statistics"
import { CONSOLE_ROUTES } from "@/lib/routes"
import {
  formatStatCount,
  type MemberOverview,
  type SessionOverview,
  type ModelOverview,
} from "@/lib/statistics"

const overviewIcons = {
  activeUsers: Users,
  activeTasks: ListChecks,
  conversations: MessageSquare,
}
type Point = { date: string; [key: string]: string | number }
function tokenAxes(rows: Point[]) {
  let inputPeak = 0
  let outputPeak = 0
  for (const row of rows) {
    const input = Number(row.input_tokens),
      output = Number(row.output_tokens)
    inputPeak = Math.max(inputPeak, input)
    outputPeak = Math.max(outputPeak, output)
  }
  // Keep smaller output trends readable without stretching both peaks to full height.
  const limit = outputPeak > 0 ? inputPeak / outputPeak / 3 : 1
  const factor = [50, 20, 10, 5, 2].find((n) => n <= limit) ?? 1
  if (factor === 1) return undefined
  const step = Math.max(1, Math.max(inputPeak / factor, outputPeak) / 4)
  const base = 10 ** Math.floor(Math.log10(step))
  const rightStep = Math.ceil(step / base) * base
  return { key: "output_tokens", factor, max: 4 * rightStep * factor }
}

export function OverviewPage() {
  const [days, setDays] = useState(30)
  return (
    <section className="usage-overview flex w-full min-w-0 flex-col gap-5 px-4 py-5 sm:px-6 lg:grow">
      <StatisticsTimeRange days={days} onChange={setDays} />
      <OverviewData days={days} />
    </section>
  )
}

function OverviewData({ days }: { days: number }) {
  const { t, i18n } = useTranslation()
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 })
  const fmt = (v?: number) => (v === undefined ? "—" : formatStatCount(v, num))
  const { data, error, reload } = useStatistics<{
    models: Pick<ModelOverview, "days" | "hours" | "previous_usage">
    members: Pick<
      MemberOverview,
      "days" | "selected_active" | "previous_activity" | "total_members"
    >
    sessions: Pick<
      SessionOverview,
      | "days"
      | "hours"
      | "previous_activity"
      | "active_sessions_24h"
      | "active_by_range"
    >
  }>("/api/admin/v1/statistics/overview?days=" + days)
  if (error) return <TableLoadError error={error} onRetry={reload} />
  const m = days === 1 ? data?.models.hours : data?.models.days.slice(-days)
  const u = days === 1 ? data?.members.days : data?.members.days.slice(-days)
  const s = days === 1 ? data?.sessions.hours : data?.sessions.days.slice(-days)
  const sum = (rows: Point[] | undefined, key: string) =>
    rows?.reduce((n, r) => n + Number(r[key]), 0)
  const prior = data?.models.previous_usage?.[days]
  const priorSession = data?.sessions.previous_activity?.[days]
  const calls = sum(m, "model_calls")
  const activeSessions =
    days === 1
      ? data?.sessions.active_sessions_24h
      : data?.sessions.active_by_range?.[days]
  const periodLabel =
    days === 1
      ? t("analytics.lastDay")
      : t("pages.sessionReporting.taskAnalysis.period", { count: days })
  const trendProps = {
    role: "region",
    periodLabel,
    loading: !data,
    formatValue: fmt,
  } as const
  return (
    <>
      <div className="overview-metrics grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(
          [
            [
              "activeUsers",
              data?.members.selected_active,
              data?.members.previous_activity?.active_members,
            ],
            ["activeTasks", activeSessions, priorSession?.active_sessions],
            ["conversations", sum(s, "messages"), priorSession?.messages],
          ] as const
        ).map(([label, value, previous]) => (
          <StatisticsMetricCard
            compact
            key={label}
            label={t("pages.realtimeStatus.metrics." + label)}
            icon={overviewIcons[label]}
            value={fmt(value)}
            hint={value?.toLocaleString(i18n.language)}
            comparison={
              typeof value === "number" && (
                <MetricComparison
                  value={value}
                  prior={previous}
                  formatPrior={fmt}
                />
              )
            }
          />
        ))}
        <StatisticsMetricCard
          compact
          label={t("pages.realtimeStatus.metrics.modelCalls")}
          icon={Activity}
          value={fmt(calls)}
          hint={calls?.toLocaleString(i18n.language)}
          comparison={
            calls !== undefined && (
              <MetricComparison
                value={calls}
                prior={prior?.model_calls}
                formatPrior={fmt}
              />
            )
          }
        />
        <StatisticsMetricCard
          compact
          label={t("pages.sessionReporting.memberAnalysis.totalMembers")}
          icon={UsersRound}
          period={t("analytics.current")}
          value={
            data?.members.total_members.toLocaleString(i18n.language) ?? "—"
          }
        />
      </div>
      <StatisticsTrendCard
        {...trendProps}
        title={t("analytics.usage")}
        to={CONSOLE_ROUTES.realtimeStatus}
        points={m}
        className="h-52 lg:h-64"
        rightAxis={m && tokenAxes(m)}
        hint={days === 1 ? t("analytics.hourly") : t("analytics.daily")}
        series={[
          {
            key: "input_tokens",
            label: t("pages.realtimeStatus.metrics.inputTokens"),
            color: statsColor.input,
            value: sum(m, "input_tokens"),
          },
          {
            key: "output_tokens",
            label: t("pages.realtimeStatus.metrics.outputTokens"),
            color: statsColor.output,
            value: sum(m, "output_tokens"),
          },
        ]}
      />
      <div className="grid min-w-0 items-stretch gap-4 lg:grid-cols-2">
        <StatisticsTrendCard
          {...trendProps}
          title={t("analytics.members")}
          to={CONSOLE_ROUTES.memberAnalysis}
          points={u}
          hint={t("analytics.memberTrendHint")}
          series={[
            {
              key: "active_members",
              label: t("pages.realtimeStatus.metrics.activeUsers"),
              color: statsColor.active,
              value: data?.members.selected_active,
            },
            {
              key: "new_members",
              label: t("pages.realtimeStatus.metrics.newUsers"),
              color: statsColor.new,
              value: sum(u, "new_members"),
            },
          ]}
        />
        <StatisticsTrendCard
          {...trendProps}
          title={t("analytics.sessions")}
          to={CONSOLE_ROUTES.taskAnalysis}
          points={s}
          hint={t("analytics.distinctSessions")}
          series={[
            {
              key: "active_sessions",
              label: t("pages.realtimeStatus.metrics.activeTasks"),
              color: statsColor.active,
              value: activeSessions,
            },
            {
              key: "new_sessions",
              label: t("pages.realtimeStatus.metrics.newTasks"),
              color: statsColor.new,
              value: sum(s, "new_sessions"),
            },
          ]}
        />
      </div>
    </>
  )
}

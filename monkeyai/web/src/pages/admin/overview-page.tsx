import { Coins, Activity } from "lucide-react"
import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { StatSkeleton } from "@/components/statistics-skeleton"
import { statsColor } from "@/components/statistics-palette"
import { RollingCount } from "@/components/rolling-count"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import {
  UsersRound,
  ChevronRight,
  Users,
  ListChecks,
  MessageSquare,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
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

const overviewIcons: Record<string, LucideIcon> = {
  活跃用户: Users,
  活跃会话: ListChecks,
  消息数: MessageSquare,
}
type Series = {
  key: string
  label: string
  color: string
  value?: number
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
  const step = Math.max(1, Math.max(inputPeak / factor, outputPeak) / 4)
  const base = 10 ** Math.floor(Math.log10(step))
  const rightStep = Math.ceil(step / base) * base
  return { key: "output_tokens", factor, max: 4 * rightStep * factor }
}
function TrendGroup({
  title,
  to,
  rows,
  series,
  lead,
  error,
  reload,
}: {
  title: string
  to: string
  rows?: Point[]
  series: Series[]
  lead?: boolean
  error?: string
  reload: () => void
}) {
  const { i18n } = useTranslation()
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
  })
  const format = (v: number) => formatStatCount(v, number)
  const axes = lead && rows ? tokenAxes(rows) : undefined
  return (
    <Card
      role="region"
      aria-label={title}
      className={lead ? "min-w-0 gap-4 lg:grow" : "min-w-0 gap-4"}
    >
      <CardHeader className="flex flex-row items-center justify-between px-5">
        <CardTitle role="heading" aria-level={2}>
          {title}
        </CardTitle>
        <Link
          to={to}
          aria-label={"查看" + title + "详情"}
          title={"查看" + title + "详情"}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-ring"
        >
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </CardHeader>
      <CardContent className={lead ? "gap-4 lg:grow" : "gap-4"}>
        {error ? (
          <TableLoadError error={error} onRetry={reload} />
        ) : (
          <>
            <ul
              aria-label="图例"
              className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-2"
            >
              {series.map((s) => (
                <li
                  key={s.key}
                  className="inline-flex items-baseline gap-1.5 text-xs text-muted-foreground"
                >
                  <span
                    className="size-2 self-center rounded-sm"
                    aria-hidden="true"
                    style={{ background: s.color }}
                  />
                  {s.label}
                  {(lead || s.value !== undefined) && (
                    <strong
                      className={
                        lead
                          ? "text-base font-medium tabular-nums text-foreground"
                          : "font-normal tabular-nums"
                      }
                      title={s.value?.toLocaleString(i18n.language)}
                    >
                      {lead ? (
                        <RollingCount value={s.value} locale={i18n.language} />
                      ) : s.value === undefined ? (
                        "—"
                      ) : (
                        format(s.value)
                      )}
                    </strong>
                  )}
                  {axes && s.key === axes.key && axes.factor > 1 && (
                    <span title="仅放大柱高，悬浮提示为实际用量">
                      （柱高 ×{axes.factor}）
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {rows ? (
              <StatisticsBarChart
                data={rows}
                series={series}
                className={lead ? "h-48 lg:min-h-60 lg:grow" : "h-40"}
                rightAxis={axes}
                formatTick={format}
                formatValue={format}
              />
            ) : (
              <StatSkeleton shape="chart" />
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

export function OverviewPage() {
  const [days, setDays] = useState(30)
  const { i18n } = useTranslation()
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 })
  const fmt = (v?: number) => (v === undefined ? "—" : formatStatCount(v, num))
  const model = useStatistics<ModelOverview>(
    "/api/admin/v1/statistics/models/overview"
  )
  const member = useStatistics<MemberOverview>(
    "/api/admin/v1/statistics/session-reporting/members/overview?days=" + days
  )
  const session = useStatistics<SessionOverview>(
    "/api/admin/v1/statistics/session-reporting/sessions/overview"
  )
  const m = days === 1 ? model.data?.hours : model.data?.days.slice(-days)
  const u = member.data?.days
  const s = days === 1 ? session.data?.hours : session.data?.days.slice(-days)
  const sum = (rows: Point[] | undefined, key: string) =>
    rows?.reduce((n, r) => n + Number(r[key]), 0)
  const prior = model.data?.previous_usage?.[days]
  const calls = sum(m, "model_calls")
  const credits = sum(m, "credits")
  return (
    <section className="usage-overview flex w-full min-w-0 flex-col gap-5 px-4 py-5 sm:px-6 lg:grow">
      <StatisticsTimeRange days={days} onChange={setDays} />
      <div className="overview-metrics grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[
          [
            "活跃用户",
            member.data?.selected_active,
            member.data?.previous_activity?.active_members,
          ],
          [
            "活跃会话",
            days === 1
              ? session.data?.active_sessions_24h
              : session.data?.active_by_range?.[days],
            member.data?.previous_activity?.active_sessions,
          ],
          [
            "消息数",
            sum(s, "messages"),
            member.data?.previous_activity?.messages,
          ],
        ].map(([label, value, previous]) => (
          <StatisticsMetricCard
            compact
            key={label}
            label={String(label)}
            icon={overviewIcons[String(label)]}
            value={fmt(typeof value === "number" ? value : undefined)}
            hint={value?.toLocaleString(i18n.language)}
            comparison={
              typeof value === "number" && (
                <MetricComparison
                  value={value}
                  prior={typeof previous === "number" ? previous : null}
                  formatPrior={fmt}
                />
              )
            }
          />
        ))}
        <StatisticsMetricCard
          compact
          label="成员总数"
          icon={UsersRound}
          period="当前"
          value={
            member.data?.total_members.toLocaleString(i18n.language) ?? "—"
          }
        />
        <StatisticsMetricCard
          compact
          label="模型调用次数"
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
          label="本期积分消耗"
          icon={Coins}
          value={fmt(credits)}
          hint={credits?.toLocaleString(i18n.language)}
        />
      </div>
      <TrendGroup
        title="模型用量"
        to={CONSOLE_ROUTES.realtimeStatus}
        rows={m}
        error={model.error}
        reload={model.reload}
        lead
        series={[
          {
            key: "input_tokens",
            label: "输入 Token",
            color: statsColor.input,
            value: sum(m, "input_tokens"),
          },
          {
            key: "output_tokens",
            label: "输出 Token",
            color: statsColor.output,
            value: sum(m, "output_tokens"),
          },
        ]}
      />
      <div className="grid min-w-0 items-stretch gap-4 lg:grid-cols-2">
        <TrendGroup
          title="成员活动"
          to={CONSOLE_ROUTES.memberAnalysis}
          rows={u}
          error={member.error}
          reload={member.reload}
          series={[
            {
              key: "active_members",
              label: "活跃用户",
              color: statsColor.active,
            },
            {
              key: "new_members",
              label: "新增用户",
              color: statsColor.new,
              value: sum(u, "new_members"),
            },
          ]}
        />
        <TrendGroup
          title="会话活动"
          to={CONSOLE_ROUTES.taskAnalysis}
          rows={s}
          error={session.error}
          reload={session.reload}
          series={[
            {
              key: "active_sessions",
              label: "活跃会话",
              color: statsColor.active,
            },
            {
              key: "new_sessions",
              label: "新建会话",
              color: statsColor.new,
              value: sum(s, "new_sessions"),
            },
          ]}
        />
      </div>
    </section>
  )
}

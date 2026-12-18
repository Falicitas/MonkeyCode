import { StatisticsTrendCard } from "@/components/statistics-trend-card"
import { StatSkeleton } from "@/components/statistics-skeleton"
import { statsColor } from "@/components/statistics-palette"
import type { MouseEvent } from "react"
import { cn } from "@/lib/utils"
import { formatChartCount, formatStatCount } from "@/lib/statistics"
import { Link, useSearchParams } from "react-router-dom"
import { useTranslation } from "react-i18next"
import type { MemberMessageDepth, MemberOverview } from "@/lib/statistics"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { UserAvatar } from "@/components/user-avatar"
import { Award } from "lucide-react"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

type DepthProps = {
  data?: MemberMessageDepth
  loading: boolean
  period: string
}
export function MemberActivityChart({
  rows,
  period,
  loading,
}: {
  rows: MemberOverview["days"]
  period: string
  loading: boolean
}) {
  const { t, i18n } = useTranslation()
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
  })
  return (
    <StatisticsTrendCard
      title={t("analytics.memberTrend")}
      periodLabel={period}
      loading={loading}
      points={rows}
      series={[
        {
          key: "new_members",
          label: t("pages.realtimeStatus.metrics.newUsers"),
          color: statsColor.new,
        },
        {
          key: "active_members",
          label: t("pages.realtimeStatus.metrics.activeUsers"),
          color: statsColor.active,
        },
      ]}
      formatValue={(v) => formatStatCount(v, number)}
      hint={t("analytics.memberTrendHint")}
    />
  )
}
export function MemberUsageDepthChart({ data, loading, period }: DepthProps) {
  const { t, i18n } = useTranslation()
  const values = data?.percentiles ?? []
  const rows = [25, 50, 75, 90, 99]
    .filter((rank) => rank < values.length)
    .map((rank) => ({ rank: "P" + rank, count: values[rank] }))
  const maxCount = Math.max(0, ...rows.map((row) => row.count))
  const markers = [
    { rank: 50, label: t("analytics.median") },
    { rank: 90, label: t("analytics.p90") },
  ] as const
  return (
    <Card
      role="figure"
      aria-label={t("analytics.depth")}
      className="min-w-0 gap-4 pb-3 pt-5"
    >
      <CardHeader className="flex items-center justify-between gap-2 px-5">
        <CardTitle title={t("analytics.depthHint")}>
          {t("analytics.depth")}
        </CardTitle>
        <span className="text-xs text-muted-foreground">{period}</span>
      </CardHeader>
      <CardContent className="min-w-0 flex-1 gap-4 px-5" aria-busy={loading}>
        {loading ? (
          <StatSkeleton shape="chart" />
        ) : !rows.length ? (
          <p
            role="status"
            className="grid h-44 place-items-center text-sm text-muted-foreground"
          >
            {t("statistics.empty")}
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3">
              {markers.map(({ rank, label }) => (
                <div key={rank}>
                  <dt className="text-xs text-muted-foreground">
                    {label}（P{rank}）
                  </dt>
                  <dd className="stat-value mt-1 tabular-nums">
                    {t("analytics.messages", {
                      amount: formatChartCount(values[rank]),
                    })}
                  </dd>
                </div>
              ))}
            </dl>
            <ul aria-label={t("analytics.percentiles")} className="grid gap-1">
              {rows.map(({ rank, count }) => {
                const emphasized = rank === "P50" || rank === "P90"
                return (
                  <li
                    key={rank}
                    title={
                      rank +
                      " · " +
                      t("analytics.messages", {
                        amount: count.toLocaleString(i18n.language),
                      })
                    }
                    className="grid min-h-6 grid-cols-[4ch_minmax(0,1fr)_8ch] items-center gap-3 text-xs tabular-nums"
                  >
                    <span
                      className={
                        emphasized ? "font-semibold" : "text-muted-foreground"
                      }
                    >
                      {rank}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-2 overflow-hidden rounded-full bg-muted"
                    >
                      <span
                        className={cn(
                          "block h-full rounded-full bg-[var(--chart-2)]",
                          !emphasized && "opacity-50"
                        )}
                        style={{
                          width:
                            (maxCount ? (100 * count) / maxCount : 0) + "%",
                        }}
                      />
                    </span>
                    <span
                      className={cn("text-end", emphasized && "font-semibold")}
                    >
                      {t("analytics.messages", {
                        amount: formatChartCount(count),
                      })}
                    </span>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  )
}

const rankOrder = ["order-2", "order-1", "order-3"]

export function MemberMessageRanking({
  data,
  period,
  loading,
  error,
}: DepthProps & { error?: string }) {
  const [params] = useSearchParams()
  const { t, i18n } = useTranslation()
  const messages = (amount: string) => t("analytics.messages", { amount })
  const members = (data?.top_members ?? []).slice(0, 15)
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
  })
  const link = (id: string) => {
    const search = new URLSearchParams(params)
    search.set("user_id", id)
    return {
      pathname: CONSOLE_ROUTES.memberAnalysis,
      search: search.toString(),
      hash: "#member-details",
    }
  }
  const scroll = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
      document
        .getElementById("member-details")
        ?.scrollIntoView({ block: "start" })
  }
  return (
    <Card
      role="region"
      aria-label={t("analytics.memberRanking")}
      className="min-w-0 gap-4"
    >
      <CardHeader className="flex flex-row items-center gap-2 px-5">
        <Award size={16} className="text-muted-foreground" />
        <CardTitle className="flex-1">{t("analytics.memberRanking")}</CardTitle>
        <span className="text-xs text-muted-foreground">{period} · TOP 15</span>
      </CardHeader>
      <CardContent className="min-w-0 gap-4 px-4 sm:px-5">
        {loading ? (
          <StatSkeleton shape="rows" />
        ) : error || !members.length ? (
          <p
            role={error ? "alert" : "status"}
            className="py-10 text-center text-sm text-muted-foreground"
          >
            {error
              ? t("pages.sessionReporting.memberAnalysis.loadFailed")
              : t("analytics.noMessages")}
          </p>
        ) : (
          <>
            <ol
              aria-label={t("analytics.topThree")}
              className="flex items-end justify-center gap-2 rounded-xl bg-muted/40 px-2 py-3"
            >
              {members.slice(0, 3).map((m, i) => {
                const name = m.name || m.email
                return (
                  <li
                    key={m.id}
                    className={cn(
                      "min-w-0 max-w-[34%] flex-1",
                      rankOrder[i],
                      i === 0 && "pb-2"
                    )}
                  >
                    <Link
                      to={link(m.id)}
                      preventScrollReset
                      onClick={scroll}
                      title={name + " · " + messages(number.format(m.messages))}
                      aria-label={[
                        i + 1,
                        name,
                        messages(number.format(m.messages)),
                      ].join(" · ")}
                      className="group flex flex-col items-center rounded-lg text-center focus-visible:outline-ring"
                    >
                      <div className="relative mb-2.5">
                        <UserAvatar
                          src={m.avatar_url}
                          size="lg"
                          className={cn(
                            "ring-2 ring-offset-1 ring-offset-card",
                            i === 0
                              ? "size-14 ring-[var(--border)] data-[size=lg]:size-14"
                              : "size-10 ring-border data-[size=lg]:size-10"
                          )}
                        />
                        <span className="absolute -bottom-1.5 left-1/2 grid size-5 -translate-x-1/2 place-items-center rounded-full bg-foreground text-xs font-bold tabular-nums text-background ring-2 ring-card">
                          {i + 1}
                        </span>
                      </div>
                      <span className="block w-full truncate px-1 text-sm font-semibold group-hover:underline">
                        {name}
                      </span>
                      <span className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                        {messages(formatStatCount(m.messages, number))}
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ol>
            {members.length > 3 && (
              <ol
                start={4}
                aria-label={t("analytics.remainingRanks")}
                className="space-y-0.5 px-1"
              >
                {members.slice(3).map((m, i) => (
                  <li key={m.id}>
                    <Link
                      to={link(m.id)}
                      preventScrollReset
                      onClick={scroll}
                      className="grid grid-cols-[2ch_auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-muted focus-visible:outline-ring"
                    >
                      <span className="font-mono text-muted-foreground">
                        {String(i + 4).padStart(2, "0")}
                      </span>
                      <UserAvatar src={m.avatar_url} />
                      <span title={m.name || m.email} className="truncate">
                        {m.name || m.email}
                      </span>
                      <span
                        title={messages(number.format(m.messages))}
                        className="tabular-nums"
                      >
                        {messages(formatStatCount(m.messages, number))}
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

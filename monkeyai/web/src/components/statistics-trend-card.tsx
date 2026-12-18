import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { ChevronRight, type LucideIcon } from "lucide-react"
import { RollingCount } from "@/components/rolling-count"
import {
  StatisticsBarChart,
  type StatisticsBarChartProps,
} from "@/components/statistics-bar-chart"
import { StatSkeleton } from "@/components/statistics-skeleton"
import { useTranslation } from "react-i18next"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

type Series = StatisticsBarChartProps["series"][number] & { value?: number }

type Props = {
  title: string
  icon?: LucideIcon
  periodLabel: string
  points?: StatisticsBarChartProps["data"]
  loading?: boolean
  role?: "figure" | "region"
  to?: string
  hint?: ReactNode
} & Pick<StatisticsBarChartProps, "formatValue" | "rightAxis" | "className"> &
  ({ color: string } | { series: Series[] })

export function StatisticsTrendCard(props: Props) {
  const { t, i18n } = useTranslation()
  const { icon: Icon, title, periodLabel, points, loading, to, hint } = props
  const series: Series[] =
    "series" in props
      ? props.series
      : [{ key: "count", label: title, color: props.color }]
  const showLegend = series.length > 1 || series.some((s) => s.value != null)
  return (
    <Card className="min-w-0" role={props.role ?? "figure"} aria-label={title}>
      <CardHeader>
        <CardTitle
          className="flex items-center gap-2"
          role="heading"
          aria-level={2}
        >
          {Icon && <Icon className="size-4 shrink-0" aria-hidden="true" />}
          {title}
        </CardTitle>
        <CardDescription>{periodLabel}</CardDescription>
        {to && (
          <CardAction>
            <Link
              to={to}
              aria-label={t("analytics.details", { title })}
              title={t("analytics.details", { title })}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            >
              <ChevronRight
                className="[[dir=rtl]_&]:rotate-180"
                aria-hidden="true"
              />
            </Link>
          </CardAction>
        )}
      </CardHeader>
      <CardContent aria-busy={loading}>
        {loading ? (
          <StatSkeleton shape="chart" label={t("statistics.loading")} />
        ) : points?.length ? (
          <StatisticsBarChart
            data={points}
            series={series}
            className={props.className}
            rightAxis={props.rightAxis}
            formatValue={props.formatValue}
          />
        ) : (
          <div
            role="status"
            className="grid h-52 place-items-center text-sm text-muted-foreground"
          >
            {t("statistics.empty")}
          </div>
        )}
      </CardContent>
      {(showLegend || hint) && (
        <CardFooter className="flex-col items-start gap-2">
          {showLegend && (
            <ul
              aria-label={t("analytics.legend")}
              className="flex flex-wrap gap-x-5 gap-y-2 font-medium leading-none"
            >
              {series.map(({ key, label, color, value }) => (
                <li key={key} className="flex flex-wrap items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-2.5 rounded-sm"
                    style={{ backgroundColor: color }}
                  />
                  {label}
                  {value != null && (
                    <strong
                      className="tabular-nums"
                      title={value.toLocaleString(i18n.language)}
                    >
                      <RollingCount value={value} locale={i18n.language} />
                    </strong>
                  )}
                  {props.rightAxis?.key === key && (
                    <span title={t("analytics.scaleHint")}>
                      {t("analytics.scale", { factor: props.rightAxis.factor })}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {hint && <div className="text-muted-foreground">{hint}</div>}
        </CardFooter>
      )}
    </Card>
  )
}

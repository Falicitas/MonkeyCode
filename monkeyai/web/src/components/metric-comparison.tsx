import { Badge } from "@/components/ui/badge"
import { useTranslation } from "react-i18next"
export function MetricComparison<T extends number | bigint>({
  value,
  prior,
  observed = true,
  formatPrior,
}: {
  value: T
  prior?: T | null
  observed?: boolean
  formatPrior?: (value: T) => string
}) {
  const { t, i18n } = useTranslation()
  const comparable = observed && prior != null
  const direction = !comparable || value === prior ? 0 : value > prior ? 1 : -1
  const variant =
    direction > 0
      ? "default"
      : direction < 0
        ? "destructive"
        : "secondary"
  const delta =
    typeof value === "bigint" && typeof prior === "bigint"
      ? Number(value - prior)
      : Number(value) - Number(prior)
  const percent = prior ? Math.abs(delta / Number(prior)) : 0
  const format = (v: number) =>
    v.toLocaleString(i18n.language, {
      style: "percent",
      maximumFractionDigits: 1,
    })
  const change = !comparable
    ? t("analytics.noComparison")
    : !direction
      ? t("analytics.unchanged")
      : !prior
        ? value > 0
          ? t("pages.realtimeStatus.comparison.new")
          : t("analytics.negative")
        : percent < 0.001
          ? t("analytics.below", { value: format(0.001) })
          : format(percent)
  const detail = !comparable
    ? t("analytics.noComparison")
    : t("analytics.prior", {
        value: formatPrior
          ? formatPrior(prior)
          : prior.toLocaleString(i18n.language),
      })
  return (
    <Badge
      variant={variant}
      className="ms-auto rounded-full tabular-nums"
      title={detail}
    >
      {direction !== 0 && (
        <>
          <span aria-hidden="true">{direction > 0 ? "↗" : "↘"}</span>
          <span className="sr-only">
            {direction > 0 ? t("analytics.up") : t("analytics.down")}
          </span>
        </>
      )}
      {change}
    </Badge>
  )
}

import { Badge } from "@/components/ui/badge"
export function MetricComparison({
  value,
  prior,
  observed = true,
  formatPrior = (n) => n.toLocaleString(),
}: {
  value: number
  prior?: number | null
  observed?: boolean
  formatPrior?: (value: number) => string
}) {
  const comparable = observed && prior != null
  const direction = !comparable || value === prior ? 0 : value > prior ? 1 : -1
  const variant =
    direction > 0
      ? "successOutline"
      : direction < 0
        ? "destructiveOutline"
        : "secondary"
  const percent = prior ? Math.abs((100 * (value - prior)) / prior) : 0
  const change = !comparable
    ? "无可比数据"
    : !direction
      ? "持平"
      : prior === 0
        ? value > 0
          ? "新增"
          : "由零转负"
        : percent < 0.1
          ? "不足 0.1%"
          : percent.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + "%"
  const detail = prior == null ? "上期无可比数据" : "上期 " + formatPrior(prior)
  return (
    <Badge
      variant={variant}
      className="ms-auto rounded-full tabular-nums"
      title={detail}
    >
      {direction !== 0 && (
        <>
          <span aria-hidden="true">{direction > 0 ? "↗" : "↘"}</span>
          <span className="sr-only">{direction > 0 ? "上升" : "下降"}</span>
        </>
      )}
      {change}
    </Badge>
  )
}

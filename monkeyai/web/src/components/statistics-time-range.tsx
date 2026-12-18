import { StatisticsGroupSelect } from "@/components/statistics-group"
import { useTranslation } from "react-i18next"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export function StatisticsTimeRange({
  days,
  onChange,
  includeHourly = true,
}: {
  days: number
  onChange: (days: number) => void
  includeHourly?: boolean
}) {
  const { t } = useTranslation()
  const items = (includeHourly ? [1, 7, 30, 90] : [7, 30, 90]).map((count) => ({
    value: String(count),
    label:
      count === 1
        ? t("analytics.lastDay")
        : t("pages.sessionReporting.taskAnalysis.period", { count }),
  }))
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <StatisticsGroupSelect />
      <Select
        items={items}
        value={String(days)}
        onValueChange={(v) => {
          if (v) onChange(Number(v))
        }}
      >
        <SelectTrigger aria-label={t("analytics.range")} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          {items.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

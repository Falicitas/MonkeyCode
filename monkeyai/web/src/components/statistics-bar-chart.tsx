import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"

export type StatisticsBarChartProps = {
  data: Record<string, string | number>[]
  series: { key: string; label: string; color: string }[]
  dateKey?: string
  className?: string
  rightAxis?: { key: string; factor: number; max: number }
  formatValue?: (n: number, row: Record<string, unknown>) => string
}

export function StatisticsBarChart({
  data,
  series,
  dateKey = "date",
  className = "h-52",
  rightAxis,
  formatValue,
}: StatisticsBarChartProps) {
  const config = Object.fromEntries(
    series.map((s) => [s.key, { label: s.label, color: s.color }])
  ) satisfies ChartConfig
  return (
    <ChartContainer
      className={`aspect-auto w-full ${className}`}
      config={config}
    >
      <BarChart accessibilityLayer data={data} barGap="8%">
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey={dateKey}
          tickLine={false}
          tickMargin={10}
          axisLine={false}
          tickFormatter={(v) => String(v).slice(String(v).length > 10 ? 11 : 5)}
        />
        {rightAxis && (
          <>
            <YAxis hide domain={[0, rightAxis.max]} />
            <YAxis
              hide
              yAxisId="right"
              orientation="right"
              domain={[0, rightAxis.max / rightAxis.factor]}
            />
          </>
        )}
        <ChartTooltip
          cursor={false}
          content={({ active, label, payload }) => (
            <ChartTooltipContent
              indicator="dashed"
              active={active}
              label={label}
              payload={
                formatValue
                  ? payload.map((item) => ({
                      ...item,
                      value: formatValue(Number(item.value), item.payload),
                    }))
                  : payload
              }
            />
          )}
        />
        {series.map((s) => (
          <Bar
            key={s.key}
            yAxisId={s.key === rightAxis?.key ? "right" : 0}
            dataKey={s.key}
            fill={`var(--color-${s.key})`}
            radius={4}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ChartContainer>
  )
}

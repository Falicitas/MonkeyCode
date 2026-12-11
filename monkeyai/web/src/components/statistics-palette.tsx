export const statsColor = {
  input: "var(--chart-2)",
  output: "var(--chart-4)",
  new: "var(--chart-4)",
  active: "var(--chart-2)",
  volume: "var(--chart-2)",
  credits: "var(--chart-4)",
  unknown: "var(--muted-foreground)",
  other: "var(--muted-foreground)",
  failure: "var(--destructive)",
  warning: "var(--warning)",
} as const

export const categoryColors = [2, 4, 1, 5, 3].map(
  (n) => "var(--chart-" + n + ")"
)
export const modelDistributionColors = categoryColors

export const statBarShape = {
  maxBarSize: 18,
  radius: [6, 6, 0, 0] as [number, number, number, number],
}

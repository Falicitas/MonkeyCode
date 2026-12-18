import { Activity, ListCheck } from "lucide-react"
import type { TFunction } from "i18next"
import { categoryColors, statsColor } from "@/components/statistics-palette"
import {
  formatStatCount,
  sessionOutcomes,
  type ModelMessageDistribution,
  type SessionOverview,
} from "@/lib/statistics"

const key = "pages.sessionReporting.taskAnalysis"

function distributionFormat(locale: string, total: number) {
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  })
  return {
    amount: (value: number) => formatStatCount(value, compact),
    share: (value: number) => percent.format(total ? value / total : 0),
  }
}

export function modelDistribution(
  t: TFunction,
  locale: string,
  days: number,
  distribution?: Pick<ModelMessageDistribution, "models" | "total_messages">
) {
  const total = distribution?.total_messages ?? 0
  const { amount, share } = distributionFormat(locale, total)
  const ranked = (distribution?.models ?? [])
    .flatMap(({ id, name, messages }) =>
      id && name && messages > 0 ? [{ id, label: name, count: messages }] : []
    )
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
  const entries = ranked.slice(0, 6).map((entry, index) => ({
    ...entry,
    color: categoryColors[index % categoryColors.length],
  }))
  const rest = ranked.slice(6)
  if (rest.length) {
    const count = rest.length.toLocaleString(locale)
    entries.push({
      id: "other",
      label:
        t(key + ".otherModels") +
        (locale.startsWith("zh") ? "（" + count + "）" : " (" + count + ")"),
      count: rest.reduce((sum, item) => sum + item.count, 0),
      color: statsColor.other,
    })
  }
  const unknown = total - entries.reduce((sum, item) => sum + item.count, 0)
  if (unknown > 0) {
    entries.push({
      id: "unknown",
      label: t(key + ".unknownModel"),
      count: unknown,
      color: statsColor.unknown,
    })
  }
  return {
    title: t(key + ".modelMessageDistribution"),
    icon: Activity,
    periodLabel:
      days === 1 ? t("analytics.lastDay") : t(key + ".period", { count: days }),
    barLabel: t("analytics.modelShare"),
    description: t("analytics.byModel", { amount: amount(total) }),
    emptyText: t(
      distribution ? "analytics.noMessages" : "analytics.unavailable"
    ),
    items: entries.map((item) => ({
      ...item,
      detail: t(key + ".modelMessageDistributionDetail", {
        model: item.label,
        amount: amount(item.count),
        percent: share(item.count),
      }),
      legendValue: amount(item.count) + " · " + share(item.count),
    })),
    note:
      unknown > 0
        ? t("analytics.unknownModel", {
            amount: amount(unknown),
            share: share(unknown),
          })
        : undefined,
  }
}

const outcomeColors = {
  complete: statsColor.volume,
  error: statsColor.failure,
  interrupted: statsColor.warning,
  max_turns: categoryColors[2],
  output_limit: statsColor.output,
  unknown: statsColor.unknown,
}

export function outcomeDistribution(
  t: TFunction,
  locale: string,
  data: SessionOverview["last_24h"]
) {
  const { amount, share } = distributionFormat(locale, data.messages)
  return {
    title: t(key + ".conversationResults"),
    icon: ListCheck,
    periodLabel: t("pages.realtimeStatus.period24h"),
    description: t("analytics.outcomes", { amount: amount(data.messages) }),
    emptyText: t("analytics.noMessages"),
    items: sessionOutcomes.map((id) => {
      const label = t(key + ".outcomes." + id)
      const count = data.outcomes[id]
      return {
        id,
        label,
        count,
        color: outcomeColors[id],
        detail: t(key + ".resultDetail", {
          outcome: label,
          amount: amount(count),
          percent: share(count),
        }),
      }
    }),
  }
}

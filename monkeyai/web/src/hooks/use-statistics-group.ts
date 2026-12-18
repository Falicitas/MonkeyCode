import { createContext, useContext } from "react"

export const StatisticsGroup = createContext<{
  value: string
  onChange: (id: string) => void
} | null>(null)

export function useGroupPath(path: string) {
  const group = useContext(StatisticsGroup)?.value
  return group
    ? path +
        (path.includes("?") ? "&" : "?") +
        "scope_group_id=" +
        encodeURIComponent(group)
    : path
}

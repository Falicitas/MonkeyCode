import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

const labels: Record<string, string> = {
  default: "默认",
  off: "关闭",
  on: "开启",
  minimal: "最低",
  low: "较低",
  medium: "中等",
  high: "较高",
  xhigh: "更高",
  max: "最高",
}

type Label = (key: string) => string

export function depthLabel(level: string, label?: Label, defaultLevel?: string): string {
  if (!Object.hasOwn(labels, level)) return level
  const name = label?.("effort." + level) ?? labels[level]
  return level === "default" && defaultLevel ? name + " · " + depthLabel(defaultLevel, label) : name
}

export function DeviceThinkingDepth({
  levels,
  selectedLevel,
  defaultLevel,
  label,
  disabled,
  onSelect,
}: {
  levels: string[]
  selectedLevel?: string
  defaultLevel?: string
  label?: Label
  disabled: boolean
  onSelect: (level: string) => void
}) {
  const id = useId()
  const value = selectedLevel ?? (levels.includes("medium") ? "medium" : levels.find(level => level !== "off"))
  const track = useRef<HTMLDivElement>(null)
  const selected = useRef<HTMLLabelElement>(null)
  const field = useRef<HTMLFieldSetElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const restore = useRef(false)
  const [compact, setCompact] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const text = (level: string) => depthLabel(level, label, defaultLevel)
  // 按实际译文和字号测量。空间不足时用同一组值的选择菜单，不截断或横向滚动。
  useLayoutEffect(() => {
    const row = measure.current, bounds = row?.parentElement
    if (!row || !bounds || choosing) return
    function fit() {
      if (!row || !bounds) return
      const narrow = row.offsetWidth > bounds.clientWidth
      if (narrow === compact) return
      restore.current = !!field.current?.contains(document.activeElement)
      setCompact(narrow)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    observer.observe(bounds)
    return () => observer.disconnect()
  }, [compact, choosing])
  useLayoutEffect(() => {
    if (!restore.current) return
    restore.current = false
    const control = selected.current?.querySelector("input") ??
      field.current?.querySelector<HTMLElement>("[data-slot=select-trigger], input")
    control?.focus({ preventScroll: true })
  }, [compact])
  const [box, setBox] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  useLayoutEffect(() => {
    const item = selected.current,
      group = track.current
    if (!item || !group) {
      setBox(null)
      return
    }
    function measure() {
      if (!item) return
      const {
        offsetLeft: left,
        offsetTop: top,
        offsetWidth: width,
        offsetHeight: height,
      } = item
      setBox((prev) =>
        prev &&
        prev.left === left &&
        prev.top === top &&
        prev.width === width &&
        prev.height === height
          ? prev
          : { left, top, width, height }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(group)
    for (const option of group.querySelectorAll("label"))
      observer.observe(option)
    return () => observer.disconnect()
  }, [levels, value, compact])

  return (
    <>
      <div className="dw-depth-divider" aria-hidden="true" />
      <fieldset
        ref={field}
        disabled={disabled}
        className="dw-depth"
        aria-labelledby={id}
        aria-describedby={label ? undefined : id + "-hint"}
      >
        <div className="dw-depth-head">
          <span id={id}>{label?.("depth") ?? "思考深度"}</span>
          {!label && <span id={id + "-hint"}>越深越慢，考虑越周全</span>}
        </div>
        {label && <div className="invisible h-0 overflow-hidden" aria-hidden="true">
          <div ref={measure} className="flex w-max gap-0.5 p-0.5 text-xs font-medium whitespace-nowrap">
            {levels.map(level => <span key={level} className="px-1">{text(level)}</span>)}
          </div>
        </div>}
        {label && compact ? <Select value={value && levels.includes(value) ? value : null} disabled={disabled}
          onOpenChange={setChoosing} onValueChange={next => { if (next && levels.includes(next)) onSelect(next) }}>
          <SelectTrigger size="sm" aria-labelledby={id} aria-describedby={id + "-value"}
            className="min-h-8 w-full whitespace-normal text-start data-[size=sm]:h-auto">
            <SelectValue id={id + "-value"} className="min-w-0 [overflow-wrap:anywhere]">{value && text(value)}</SelectValue>
          </SelectTrigger>
          <SelectContent side="top" alignItemWithTrigger={false} aria-labelledby={id}>
            {levels.map(level => <SelectItem key={level} value={level} className="[&>span]:min-w-0 [&>span]:whitespace-normal [overflow-wrap:anywhere]">{text(level)}</SelectItem>)}
          </SelectContent>
        </Select> : <div className="dw-depth-track" ref={track}>
          {box && (
            <span
              aria-hidden="true"
              className="dw-model-tab-indicator dw-depth-indicator"
              style={
                {
                  "--active-tab-left": box.left + "px",
                  "--active-tab-top": box.top + "px",
                  "--active-tab-width": box.width + "px",
                  "--active-tab-height": box.height + "px",
                } as CSSProperties
              }
            />
          )}
          {levels.map((level) => (
            <label
              key={level}
              ref={value === level ? selected : undefined}
              className="dw-depth-option"
              data-off={level === "off" || undefined}
              data-selected={value === level || undefined}
            >
              <input
                type="radio"
                name={id}
                checked={level === value}
                value={level}
                onChange={() => onSelect(level)}
              />
              {text(level)}
            </label>
          ))}
        </div>}
      </fieldset>
    </>
  )
}

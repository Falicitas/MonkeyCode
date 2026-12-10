import { Info } from "lucide-react"
import { useLayoutEffect, useRef } from "react"
import { useTranslation } from "react-i18next"
import { useAppRuntime } from "@/components/app-runtime-provider"

export function FreePlanNotice() {
  const { subscription } = useAppRuntime()
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const visible = subscription?.plan === "basic"

  useLayoutEffect(() => {
    const notice = ref.current
    if (!notice) return
    const style = document.documentElement.style
    const measure = () => style.setProperty("--notice-height", notice.offsetHeight + "px")
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(notice)
    return () => {
      observer.disconnect()
      style.removeProperty("--notice-height")
    }
  }, [visible])

  if (!visible) return null
  return (
    <div ref={ref} role="note" className="sticky top-0 z-40 w-full border-b border-warning/30 bg-background text-foreground">
      <div className="flex items-start gap-2 bg-warning-muted px-4 py-2 text-sm [word-break:normal]">
        <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
        <p>{t("consoleShell.freePlanNotice")}</p>
      </div>
    </div>
  )
}

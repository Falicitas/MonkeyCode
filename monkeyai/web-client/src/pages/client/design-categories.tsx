import { HugeiconsIcon } from "@hugeicons/react"
import {
  Album02Icon, Image02Icon, PenTool03Icon, Presentation01Icon, VideoAiIcon, WebDesign01Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { supportsCategory, type DesignCategory, type DesignMode } from "@/lib/device-design"

const categories = [
  ["poster", Album02Icon, "海报", "海报设计"],
  ["logo", PenTool03Icon, "Logo", "Logo 设计"],
  ["image", Image02Icon, "图片", "图片生成"],
  ["prototype", WebDesign01Icon, "网页", "网页原型设计"],
  ["pptx", Presentation01Icon, "PPT", "PPTX 设计"],
  ["video", VideoAiIcon, "视频", "视频生成"],
] as const

export function DesignCategories({ mode, selected, disabled, onSelect }: {
  mode: DesignMode
  selected?: DesignCategory
  disabled: boolean
  onSelect: (category: DesignCategory) => void
}) {
  return (
    <div className="mt-6 flex flex-wrap items-center justify-center gap-2" role="group" aria-label="设计分类">
      {categories.map(([category, icon, name, label]) => {
        const pressed = selected === category
        // 设备能力变化时保留当前项，允许原地取消，不替用户改选。
        if (!pressed && !supportsCategory(mode, category)) return null
        return (
          <Button
            key={category}
            type="button"
            variant="secondary"
            size="sm"
            className="gap-1.5 rounded-[10px] bg-muted pr-3 font-normal text-muted-foreground hover:text-foreground aria-pressed:bg-foreground/10 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-foreground/20 motion-reduce:transition-none"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={() => onSelect(category)}
          >
            <HugeiconsIcon icon={icon} size={16} strokeWidth={1.6} aria-hidden="true" />
            {name}
          </Button>
        )
      })}
    </div>
  )
}

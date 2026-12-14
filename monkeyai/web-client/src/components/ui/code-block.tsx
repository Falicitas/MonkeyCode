// shadcn/ui Base Code Block，按项目的 Tailwind 3 和原生滚动约定适配。MIT，见 public/licenses/shadcn.txt。
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

function CodeBlock({
  className,
  size = "default",
  ...props
}: ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="code-block"
      data-size={size}
      className={cn(
        "relative flex w-full min-w-0 flex-col overflow-hidden rounded-2xl bg-muted text-sm text-foreground ring-1 ring-foreground/5 [--code-block-spacing:1rem] dark:ring-foreground/10 data-[size=sm]:rounded-xl data-[size=sm]:text-xs data-[size=sm]:[--code-block-spacing:0.75rem]",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-header"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 px-[var(--code-block-spacing)] pt-[var(--code-block-spacing)] text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockTitle({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-title"
      className={cn("min-w-0 truncate font-sans font-medium text-foreground", className)}
      {...props}
    />
  )
}

function CodeBlockActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-actions"
      className={cn("-my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1", className)}
      {...props}
    />
  )
}

function CodeBlockContent({
  className,
  children,
  wrap = false,
  ...props
}: ComponentProps<"pre"> & { wrap?: boolean }) {
  return (
    <pre
      data-slot="code-block-content"
      data-wrap={wrap || undefined}
      dir="ltr"
      tabIndex={0}
      className={cn(
        "min-h-0 min-w-0 overflow-auto p-[var(--code-block-spacing)] text-start font-mono leading-relaxed focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-muted-foreground [[data-slot=code-block-header]+&]:pt-1.5",
        wrap && "whitespace-pre-wrap [overflow-wrap:anywhere]",
        className
      )}
      {...props}
    >
      <code data-slot="code-block-code" className="block min-h-[1.625em]">{children}</code>
    </pre>
  )
}

export { CodeBlock, CodeBlockHeader, CodeBlockTitle, CodeBlockActions, CodeBlockContent }

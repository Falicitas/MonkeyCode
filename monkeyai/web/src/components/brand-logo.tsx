import type { ComponentProps, ReactNode } from "react"
import { useBranding } from "@/hooks/use-branding"

export function BrandLogo({
  fallback,
  className,
  style,
  width,
  height,
  ...props
}: Omit<ComponentProps<"img">, "src" | "onError"> & { fallback?: ReactNode }) {
  const { logoURL, failLogo, loaded } = useBranding()
  if (!loaded)
    return (
      <span
        aria-hidden="true"
        className={className}
        style={{ display: "inline-block", width, height, ...style }}
      />
    )
  if (!logoURL && fallback) return fallback
  return (
    <img
      {...props}
      className={className}
      style={style}
      width={width}
      height={height}
      src={logoURL || "/monkeyai-logo.webp"}
      onError={logoURL ? failLogo : undefined}
    />
  )
}

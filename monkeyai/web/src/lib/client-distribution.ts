export const distributionBase = "/api/admin/v1/client-distribution"
export type ClientPreview = {
  publisher_id: string
  version: string
  targets: string[]
  package_sha256: string
  revision: number
  destination: "instance" | "oss"
  oem_profile?: { product_name: string }
}

const platformNames: Record<string, string> = {
  "desktop/win/x64": "Windows x64",
  "desktop/win7/x64": "Windows 7 x64",
  "desktop/mac/arm64": "macOS arm64",
  "desktop/mac/x64": "macOS x64",
  "desktop/linux/x64": "Linux x64",
  "desktop/linux/arm64": "Linux arm64",
  "runtime/linux/x64": "Runtime Linux x64",
  "runtime/linux/arm64": "Runtime Linux arm64",
  "mobile/android": "Android",
  "mobile/ios": "iOS",
  "mobile/harmonyos": "HarmonyOS",
}

export function clientPlatform(target: string) {
  return platformNames[target] ?? target
}

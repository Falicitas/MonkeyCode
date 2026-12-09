import { ApiError } from "./api.ts"
import { restoreDeviceGrant } from "./workspace-oauth.ts"

export function validatePassword(current: string, next: string, confirm: string) {
  const encoder = new TextEncoder()
  if (!current) return { field: "current", key: "currentPasswordRequired" } as const
  if (encoder.encode(current).length > 1024) return { field: "current", key: "passwordTooLong" } as const
  if (Array.from(next).length < 12) return { field: "next", key: "passwordHint" } as const
  if (encoder.encode(next).length > 1024) return { field: "next", key: "passwordTooLong" } as const
  if (next === current) return { field: "next", key: "passwordUnchanged" } as const
  if (next !== confirm) return { field: "confirm", key: "passwordMismatch" } as const
  return null
}

type PasswordChangeResult =
  | { kind: "saved" | "invalidPassword" | "unset" | "authorizationRequired" }
  | { kind: "rateLimited"; seconds?: number }

function retryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined
  if (/^\d+$/.test(header)) {
    const seconds = Number(header)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  if (!header.endsWith(" GMT")) return undefined
  const time = Date.parse(header)
  return Number.isFinite(time) ? Math.max(0, Math.ceil((time - Date.now()) / 1000)) : undefined
}

/** 提交时重新读取当前账号的交互授权，不复用打开表单时的令牌。 */
export async function changePassword(userId: string, current: string, next: string): Promise<PasswordChangeResult> {
  const token = restoreDeviceGrant(userId)?.token
  if (!token) return { kind: "authorizationRequired" }

  const response = await fetch("/api/v1/me/password", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ current_password: current, new_password: next }),
  })
  if (response.status === 204) return { kind: "saved" }
  if (response.status === 401) return { kind: "authorizationRequired" }
  if (response.status === 429) {
    return { kind: "rateLimited", seconds: retryAfterSeconds(response.headers.get("Retry-After")) }
  }
  const error = (await response.json().catch(() => null))?.error
  if (response.status === 403 && error?.code === "invalid_password") return { kind: "invalidPassword" }
  if (response.status === 400 && error?.code === "password_not_set") return { kind: "unset" }
  throw new ApiError(response.status, typeof error?.message === "string" ? error.message : undefined)
}

import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { uiError, type UiMessage } from "@/lib/ui-message"

export const directoryEndpoint = "/api/admin/v1/ldap"

export const directoryDefaults = {
  url: "",
  start_tls: false,
  base: "",
  bind_dn: "",
  ca: "",
  login_attribute: "uid",
  id_attribute: "entryUUID",
  name_attribute: "cn",
  email_attribute: "mail",
  filter: "(&(objectClass=inetOrgPerson)(!(pwdAccountLockedTime=*)))",
  auto_register: false,
  auto_bind_by_email: false,
}

type DirectoryState = {
  revision: number
  enabled: boolean
  config: typeof directoryDefaults
}

export function useDirectoryConnection() {
  const [state, setState] = useState<DirectoryState | null>(null),
    [error, setError] = useState<UiMessage | null>(null),
    [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api<DirectoryState>(directoryEndpoint, { signal: controller.signal })
      .then(setState)
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(uiError(reason, "webUi.requestFailed"))
      })
    return () => controller.abort()
  }, [reload])
  function refresh() {
    setState(null)
    setError(null)
    setReload((n) => n + 1)
  }

  const canAdd = !!state && !state.enabled && !state.config.url
  return { state, error, refresh, busy, setBusy, canAdd }
}

import { useEffect } from "react"
import { DirectionProvider } from "@base-ui/react/direction-provider"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { useBranding } from "@/hooks/use-branding"
import { ClientPage } from "@/pages/client/client-page"

export default function App() {
  const { user, isLoading, sessionFailed, passwordChanged, refresh } = useAuth()
  const { branding } = useBranding()
  const { i18n, t } = useTranslation()

  useEffect(() => {
    document.title = branding.product_name
  }, [branding.product_name])

  useEffect(() => {
    if (!isLoading && !sessionFailed && !passwordChanged && !user) window.location.replace("/login")
  }, [isLoading, sessionFailed, passwordChanged, user])

  if (passwordChanged) return (
    <main className="grid min-h-screen place-content-center justify-items-center gap-4 p-6 text-center">
      <p role="status">{t("accountSettings.passwordSaved")}</p>
      <Button onClick={() => window.location.replace("/login")}>{t("login.submit")}</Button>
    </main>
  )

  if (sessionFailed) return (
    <main className="grid min-h-screen place-content-center gap-4 text-center">
      <p role="alert">{t("login.sessionFailed")}</p>
      <button type="button" onClick={() => void refresh()}>{t("accountSettings.retry")}</button>
    </main>
  )
  if (isLoading || !user) return (
    <main role="status" className="grid min-h-screen place-items-center text-sm">
      {t("authUi.checking")}
    </main>
  )
  return <DirectionProvider direction={i18n.dir()}><ClientPage /></DirectionProvider>
}

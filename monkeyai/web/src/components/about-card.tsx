import { useContext } from "react"
import { useTranslation } from "react-i18next"

import { VersionUpgradeButton } from "@/components/version-upgrade-button"
import { SettingsGroup, SettingsActionRow } from "@/components/settings-group"
import { VersionContext } from "@/lib/version-context"

export function AboutCard({ className }: { className?: string }) {
  const { t } = useTranslation()
  const { current, upgradeURL } = useContext(VersionContext)

  return (
    <SettingsGroup className={className} title={t("pages.otherSettings.about")}>
      <SettingsActionRow label={t("version.current")}>
        <span className="break-all text-muted-foreground">{current ?? "—"}</span>
        {upgradeURL && <VersionUpgradeButton />}
      </SettingsActionRow>
    </SettingsGroup>
  )
}

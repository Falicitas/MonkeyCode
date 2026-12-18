import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import {
  BrandLogoSettings,
  type BrandLogoDraft,
} from "@/components/brand-logo-settings"
import { LockedFeatureOverlay } from "@/components/locked-feature-overlay"
import { Button } from "@/components/ui/button"
import { SettingsGroup } from "@/components/settings-group"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"

const nameInputClass = "h-9 max-w-64 justify-self-end bg-muted/30 shadow-none enabled:hover:border-ring focus-visible:bg-background dark:bg-muted/30"

export function BrandingSettingsCard({
  teamName,
  toolName,
  logoDraft,
  canCustomizeBranding,
  locked,
  lockedAction,
  brandInfoDirty,
  brandSaving,
  setTeamName,
  setToolName,
  setLogoDraft,
  onSave,
}: {
  teamName: string
  toolName: string
  logoDraft: BrandLogoDraft
  canCustomizeBranding: boolean
  locked: boolean
  lockedAction: ReactNode
  brandInfoDirty: boolean
  brandSaving: boolean
  setTeamName: (name: string) => void
  setToolName: (name: string) => void
  setLogoDraft: (draft: BrandLogoDraft) => void
  onSave: () => void
}) {
  const { t } = useTranslation()
  return (
    <SettingsGroup
      className="relative isolate"
      title={t("pages.otherSettings.brandInfo.title")}
      description={t("pages.otherSettings.brandInfo.description")}
      actions={
        canCustomizeBranding &&
        brandInfoDirty && (
          <>
            <Button
              type="button"
              disabled={brandSaving || !teamName.trim() || !toolName.trim()}
              loading={brandSaving}
              onClick={onSave}
            >
              {t("pages.otherSettings.brandInfo.save")}
            </Button>
          </>
        )
      }
    >
      <FieldGroup className="gap-0 divide-y">
        <Field className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-2 py-2.5">
          <FieldLabel htmlFor="team-name">
            {t("pages.otherSettings.brandInfo.teamName")}
          </FieldLabel>
          <Input
            id="team-name"
            className={nameInputClass}
            disabled={brandSaving || !canCustomizeBranding}
            value={teamName}
            onChange={(event) => setTeamName(event.target.value)}
          />
        </Field>
        <Field className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-2 py-2.5">
          <FieldLabel htmlFor="tool-name">
            {t("pages.otherSettings.brandInfo.toolName")}
          </FieldLabel>
          <Input
            id="tool-name"
            className={nameInputClass}
            disabled={brandSaving || !canCustomizeBranding}
            value={toolName}
            onChange={(event) => setToolName(event.target.value)}
          />
        </Field>
        <div className="min-w-0 py-2.5">
          <BrandLogoSettings
            value={logoDraft}
            onValueChange={setLogoDraft}
            disabled={brandSaving || !canCustomizeBranding}
            loading={brandSaving && logoDraft !== null}
          />
        </div>
      </FieldGroup>
      {locked && (
        <LockedFeatureOverlay
          action={lockedAction}
          message={t("licenseCapabilities.brandingLocked")}
        />
      )}
    </SettingsGroup>
  )
}

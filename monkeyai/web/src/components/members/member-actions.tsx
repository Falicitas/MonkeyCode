import { useState } from "react"
import {
  EllipsisIcon,
  EyeIcon,
  KeyRoundIcon,
  PowerIcon,
  PowerOffIcon,
  Trash2Icon,
  UserRoundCogIcon,
  UserRoundIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export type MemberActionUser = {
  id: string
  name: string
  email: string
  avatar_url?: string | null
  role: "admin" | "user"
  status: "active" | "disabled"
}

export function MemberActions({
  user,
  savingID,
  currentUserID,
  treeActionsVisible,
  onMenuOpenChange,
  onViewDetails,
  onToggleStatus,
  onToggleRole,
  onResetPassword,
  onDelete,
}: {
  user: MemberActionUser
  savingID: string
  currentUserID?: string
  treeActionsVisible?: boolean
  onMenuOpenChange?: (open: boolean) => void
  onViewDetails: (userID: string) => void
  onToggleStatus: (user: MemberActionUser) => void
  onToggleRole: (user: MemberActionUser) => void
  onResetPassword: (user: MemberActionUser) => void
  onDelete: (user: MemberActionUser) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const isCurrentUser = user.id === currentUserID

  return (
    <DropdownMenu
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen)
        onMenuOpenChange?.(nextOpen)
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size={treeActionsVisible !== undefined ? "icon-xs" : "icon-sm"}
            className={cn(
              "cursor-pointer hover:bg-foreground/5 aria-expanded:bg-foreground/5 dark:hover:bg-foreground/5",
              treeActionsVisible !== undefined &&
                "pointer-events-none opacity-0 transition-none focus-visible:pointer-events-auto focus-visible:opacity-100",
              (treeActionsVisible || open) &&
                "pointer-events-auto opacity-100 transition-opacity duration-100 ease-out motion-reduce:transition-none"
            )}
            disabled={savingID === user.id}
            aria-label={t("pages.membersAndGroups.memberActions", {
              member: user.name,
            })}
          />
        }
      >
        <EllipsisIcon className={treeActionsVisible !== undefined ? "size-4" : undefined} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => onViewDetails(user.id)}>
            <EyeIcon />
            {t("pages.membersAndGroups.viewDetails")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isCurrentUser}
            onClick={() => onToggleStatus(user)}
          >
            {user.status === "disabled" ? <PowerIcon /> : <PowerOffIcon />}
            {t(
              user.status === "disabled"
                ? "pages.membersAndGroups.enableMember"
                : "pages.membersAndGroups.disableMember"
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onResetPassword(user)}>
            <KeyRoundIcon />
            {t("pages.membersAndGroups.resetPassword")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isCurrentUser}
            onClick={() => onToggleRole(user)}
          >
            {user.role === "admin" ? <UserRoundIcon /> : <UserRoundCogIcon />}
            {t(
              user.role === "admin"
                ? "pages.membersAndGroups.removeAdministrator"
                : "pages.membersAndGroups.makeAdministrator"
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            disabled={isCurrentUser}
            onClick={() => onDelete(user)}
          >
            <Trash2Icon />
            {t("pages.membersAndGroups.deleteMember")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

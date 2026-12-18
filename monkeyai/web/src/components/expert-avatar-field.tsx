import { GraduationCapIcon } from "lucide-react"
import {
  ResourceAvatarField,
  type ResourceAvatarDraft,
} from "@/components/resource-avatar-field"

export type ExpertAvatarDraft = ResourceAvatarDraft

export function ExpertAvatarField(props: {
  src: string
  value: ExpertAvatarDraft
  onValueChange: (value: ExpertAvatarDraft) => void
  disabled: boolean
  loading: boolean
}) {
  return (
    <ResourceAvatarField
      {...props}
      id="expert-avatar"
      fallback={
        <GraduationCapIcon className="size-8" />
      }
    />
  )
}

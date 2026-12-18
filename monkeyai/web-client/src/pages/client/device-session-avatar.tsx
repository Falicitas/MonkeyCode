import { HugeiconsIcon } from "@hugeicons/react"
import { GraduationCapIcon } from "@hugeicons/core-free-icons"
import { memo, useContext, useMemo, useSyncExternalStore, type CSSProperties } from "react"
import { useAuth } from "@/hooks/use-auth"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import { expertClient } from "@/lib/workspace-experts"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import { DeviceSkillContext } from "./device-skill-context"
import { ExpertAvatar } from "./expert-preview"
import { expertAvatarColors } from "@/lib/device-expert-color"
import general from "@/assets/sidebar-general-assistant.png"
import design from "@/assets/sidebar-design-expert.png"

const noUpdates = () => () => {}
const noVersion = () => 0
export const DeviceSessionAvatar = memo(function DeviceSessionAvatar({
  expertId: summary, session, revision,
}: {
  expertId: string
  session: string
  revision?: number
}) {
  const channel = useContext(DeviceSkillContext)
  const user = useAuth().user?.id
  const client = useMemo(() => user ? expertClient(() => restoreDeviceGrant(user)?.token, user) : undefined, [user])
  // 侧栏只消费输入框已读取的同设备目录和快照，不为每一行发起会话资源读取。
  const library = channel?.canWrite && channel.skillConfig ? deviceSkillLibrary(channel) : undefined
  useSyncExternalStore(library?.subscribe ?? noUpdates, library?.snapshot ?? noVersion)
  const identity = library?.expertIdentity(session, summary, revision)
  const expertId = identity?.id ?? summary
  const src = !expertId
    ? general
    : expertId === "monkeyai-design"
      ? design
      : undefined
  const name = identity?.name ?? (!expertId ? "通用助理" : src ? "设计专家" : expertId)
  return (
    <span
      className="dw-session-avatar"
      aria-hidden="true"
      title={name}
      style={src ? undefined : (expertAvatarColors(expertId) as CSSProperties)}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          width={expertId ? 16 : 20}
          height={expertId ? 16 : 20}
        />
      ) : identity?.image && client ? (
        <ExpertAvatar id={expertId} path={identity.image} client={client} className="size-4 rounded-sm" />
      ) : (
        <HugeiconsIcon icon={GraduationCapIcon} size={16} strokeWidth={1.5} />
      )}
    </span>
  )
})

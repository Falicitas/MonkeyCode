import { createContext } from "react"
import type { DeviceChannel } from "@/lib/device-connection"

export const DeviceSkillContext = createContext<DeviceChannel | undefined>(undefined)

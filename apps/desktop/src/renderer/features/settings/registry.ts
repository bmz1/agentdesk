import type { LucideIcon } from "lucide-react"
import { Download } from "lucide-react"
import type { ComponentType } from "react"
import { UpdateSettings } from "../updates/update-settings"

/** Settings sections contributed by optional features, each a view of its own in the settings nav. */
export const settingsSections: Array<{ id: string; label: string; icon: LucideIcon; component: ComponentType }> = [
  { id: "updates", label: "Updates", icon: Download, component: UpdateSettings }
]

import { BellIcon } from "lucide-react"
import { NotificationsSection } from "@/components/settings/notifications-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "notifications",
  title: "Notifications",
  group: "App",
  icon: BellIcon,
  keywords: [
    "notifications",
    "alerts",
    "banner",
    "badge",
    "dock",
    "sound",
    "audio",
    "volume",
    "unread",
  ],
  rows: [
    { title: "Desktop notifications", keywords: ["banner", "alert", "system"] },
    { title: "Count on the app icon", keywords: ["badge", "dock", "count"] },
    { title: "An answer is ready", keywords: ["done", "finished", "reply"] },
    { title: "An agent needs me", keywords: ["approval", "question", "ask", "permission"] },
    { title: "A run fails", keywords: ["error", "failure"] },
    { title: "Interface sounds", keywords: ["sound", "audio", "chime"] },
    { title: "Volume", keywords: ["sound", "loud", "quiet"] },
  ],
  Component: NotificationsSection,
} as const satisfies SettingsSection

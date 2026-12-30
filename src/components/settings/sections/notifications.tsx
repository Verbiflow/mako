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
    { title: "Desktop notifications", keywords: ["banner", "alert", "system", "test banner", "allow banners", "where asks go"] },
    { title: "Count on the app icon", keywords: ["badge", "dock", "count"] },
    { title: "Automations", keywords: ["manage automations", "delivery", "inbox", "schedule", "tidy"] },
    { title: "Tell me when", anchor: "tell-me-when", keywords: ["an answer is ready", "an agent needs me", "a run fails", "done", "finished", "reply", "approval", "question", "ask", "permission", "error", "failure"] },
    { title: "Interface sounds", keywords: ["sound", "audio", "chime", "volume", "loud", "quiet"] },
  ],
  Component: NotificationsSection,
} as const satisfies SettingsSection

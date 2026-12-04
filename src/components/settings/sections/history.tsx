import { HistoryIcon } from "lucide-react"
import { HistorySection } from "@/components/settings/history-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "history",
  title: "History",
  group: "Tools",
  icon: HistoryIcon,
  keywords: ["history", "restore", "undo", "backup", "backups", "skill", "skills", "replaced", "removed", "settings file", "config"],
  Component: HistorySection,
} as const satisfies SettingsSection

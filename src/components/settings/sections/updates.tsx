import { DownloadIcon } from "lucide-react"
import { UpdatesSection } from "@/components/settings/updates-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "updates",
  // About was merged in: its links and licence are at the foot, and its deep link lands here.
  aliases: ["about"],
  title: "Updates",
  group: "Application",
  icon: DownloadIcon,
  keywords: [
    "version",
    "install",
    "download",
    "release",
    "notes",
    "check",
    "restart",
    "about",
    "github",
    "source available",
    "license",
    "report an issue",
    "alpha",
  ],
  Component: UpdatesSection,
} as const satisfies SettingsSection

import { DownloadIcon } from "lucide-react"
import { UpdatesSection } from "@/components/settings/updates-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "updates",
  // About was merged in: its links and licence are at the foot, and its deep link lands here.
  aliases: ["about"],
  title: "Updates",
  group: "Mako",
  icon: DownloadIcon,
  keywords: [
    "version", "auto update", "automatic", "when agents are quiet", "builds and installs",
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
  rows: [
    { title: "What's new", keywords: ["release notes", "changelog", "changes"] },
  ],
  Component: UpdatesSection,
} as const satisfies SettingsSection

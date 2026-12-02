import { SlidersHorizontalIcon } from "lucide-react"
import { GeneralSection } from "@/components/settings/general-section"
import type { SettingsSection } from "./manifest"

/** General keeps Appearance's id, so every deep link to it lands here; Editor and Privacy were merged in. */
export const section = {
  id: "appearance",
  aliases: ["editor", "privacy"],
  title: "General",
  group: "App",
  icon: SlidersHorizontalIcon,
  keywords: [
    "theme", "dark", "light", "auto", "system", "color", "appearance",
    "editor", "zed", "cursor", "visual studio code", "vscode", "windsurf", "sublime", "xcode", "open file",
    "privacy", "telemetry", "analytics", "usage", "error reports", "tracking", "data", "opt out",
    "sync", "daemon", "keep syncing", "login", "closed",
  ],
  rows: [
    { title: "Theme", keywords: ["dark", "light", "system", "mode", "colour", "color"] },
    { title: "Open files with", keywords: ["editor", "external editor", "vs code", "ide"] },
    { title: "Usage analytics", keywords: ["telemetry", "privacy", "analytics"] },
    { title: "Error reports", keywords: ["crash", "privacy", "reports"] },
    { title: "Keep sessions in sync", keywords: ["daemon", "login", "background", "closed"] },
  ],
  Component: GeneralSection,
} as const satisfies SettingsSection

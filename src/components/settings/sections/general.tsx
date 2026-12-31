import { SlidersHorizontalIcon } from "lucide-react"
import { GeneralSection } from "@/components/settings/general-section"
import type { SettingsSection } from "./manifest"

/** General's own part: the editor files open in, what this install tells Mako, and syncing while Mako is closed. */
export const section = {
  id: "general",
  aliases: ["editor", "privacy"],
  title: "General",
  group: "App",
  icon: SlidersHorizontalIcon,
  keywords: [
    "editor", "zed", "cursor", "visual studio code", "vscode", "windsurf", "sublime", "xcode", "open file",
    "privacy", "telemetry", "analytics", "usage", "error reports", "tracking", "data", "opt out",
    "when I quit", "menu bar", "quit completely", "sync", "daemon", "keep syncing", "login", "closed",
  ],
  rows: [
    { title: "Open files with", keywords: ["editor", "external editor", "vs code", "ide"] },
    { title: "Privacy", shortcut: "Privacy", anchor: "send-mako", keywords: ["send mako", "telemetry", "tracking", "opt out"] },
    { title: "Usage analytics", keywords: ["statistics", "tracking"] },
    { title: "Error reports", keywords: ["crash", "stack trace"] },
    { title: "Keep sessions in sync", keywords: ["daemon", "login", "background", "closed"] },
  ],
  Component: GeneralSection,
} as const satisfies SettingsSection

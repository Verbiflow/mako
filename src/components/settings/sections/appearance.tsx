import { PaletteIcon } from "lucide-react"
import { AppearancePage } from "@/components/settings/appearance-page"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "appearance",
  title: "Appearance",
  group: "App",
  icon: PaletteIcon,
  keywords: ["theme", "dark", "light", "auto", "system", "color", "colour", "appearance", "look", "reasoning", "thinking", "compact", "dense", "tool calls"],
  rows: [
    { title: "Theme", keywords: ["dark", "light", "system", "mode", "colour", "color"] },
    { title: "Show reasoning", keywords: ["thinking", "reasoning", "chain of thought"] },
    { title: "Compact tool calls", keywords: ["compact", "dense", "tool calls", "tool output", "commands"] },
  ],
  Component: AppearancePage,
} as const satisfies SettingsSection

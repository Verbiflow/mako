import { PaletteIcon } from "lucide-react"
import { AppearancePage } from "@/components/settings/appearance-page"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "appearance",
  title: "Appearance",
  group: "App",
  icon: PaletteIcon,
  keywords: ["theme", "palette", "dark", "light", "auto", "system", "color", "colour", "appearance", "look", "background", "reasoning", "thinking", "compact", "dense", "tool calls"],
  rows: [
    { title: "Theme", keywords: ["palette", "colour", "color", "accent", "look", "theme", "background", "wallpaper", "engraving", "ocean", "animated", "sidebar", "title bar", "glass", "translucent", "transparent", "solid", "customize"] },
    { title: "Mode", keywords: ["dark", "light", "system", "auto", "mode"] },
    { title: "Chat style", shortcut: "Chat style", keywords: ["reader", "console"] },
    { title: "Show reasoning", keywords: ["thinking", "reasoning", "chain of thought"] },
    { title: "Compact tool calls", keywords: ["compact", "dense", "tool calls", "tool output", "commands"] },
  ],
  Component: AppearancePage,
} as const satisfies SettingsSection

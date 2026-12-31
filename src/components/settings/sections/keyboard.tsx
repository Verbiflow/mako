import { KeyboardIcon } from "lucide-react"
import { ShortcutsSection } from "@/components/settings/shortcuts-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "keyboard",
  // Appshots merged in: an Appshot is a shortcut that works from any app. Its deep link lands here.
  aliases: ["appshots"],
  title: "Shortcuts",
  group: "App",
  icon: KeyboardIcon,
  keywords: [
    "keys", "keyboard", "shortcut", "binding", "chord", "hotkey", "command", "rebind",
    "appshot", "capture", "window", "screenshot", "shift", "screen recording", "accessibility", "permission",
  ],
  rows: [
    { title: "Appshot shortcut", keywords: ["appshot", "screenshot", "hotkey", "global shortcut"] },
    { title: "Appshot keys", keywords: ["record shortcut", "modifier", "key combination"] },
    { title: "After an Appshot", keywords: ["appshot", "switch to mako", "stay"] },
    { title: "What macOS needs to allow", keywords: ["screen recording", "accessibility", "permission", "privacy"] },
    { title: "In Mako", shortcut: "In Mako", keywords: ["shortcuts", "keybindings", "keys", "rebind", "chord"] },
  ],
  Component: ShortcutsSection,
} as const satisfies SettingsSection

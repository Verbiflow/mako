import { BookMarkedIcon } from "lucide-react"
import { MemorySection } from "@/components/settings/memory-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "rules",
  aliases: ["memory"],
  title: "Rules & memory",
  group: "Agents",
  icon: BookMarkedIcon,
  keywords: ["memory", "remember", "remembered", "forget", "lesson", "lessons", "learned", "rules", "RULES.md", "FIN-RULES.md", "memory_save", "notes", "instructions", "apex", "fin", "CLAUDE.md", "AGENTS.md", "cloud"],
  rows: [
    { title: "Agents may change rules", keywords: ["approve", "inbox", "permission"] },
    { title: "Account rules", shortcut: "Account rules", keywords: ["fin rules", "apex rules", "role", "every fin", "every apex"] },
    { title: "Your rules", keywords: ["personal rules", "my rules", "this device"] },
    { title: "Your instruction files in the cloud", keywords: ["cloud instructions", "global instructions", "agents.md", "claude.md"] },
    { title: "Saved lessons", shortcut: "Saved lessons", keywords: ["memory", "remembered", "forget", "learned", "notes"] },
  ],
  Component: MemorySection,
} as const satisfies SettingsSection

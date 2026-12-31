import { BookMarkedIcon } from "lucide-react"
import { MemorySection } from "@/components/settings/memory-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "rules",
  aliases: ["memory"],
  title: "Rules & memory",
  group: "Agents",
  icon: BookMarkedIcon,
  keywords: ["memory", "remember", "remembered", "forget", "lesson", "lessons", "learned", "rules", "RULES.md", "FIN-RULES.md", "memory_save", "notes", "instructions", "apex", "fin", "CLAUDE.md", "AGENTS.md", "cloud", "rules sync", "across devices", "device only", "offline", "project rules", "shared rules", "folder rules", "GitHub"],
  rows: [
    { title: "Your rules", keywords: ["personal rules", "my rules", "this device"] },
    { title: "Saved lessons", shortcut: "Saved lessons", keywords: ["memory", "remembered", "forget", "learned", "notes", "MEMORY.md", "recall"] },
    { title: "Role rules", anchor: "account-rules", shortcut: "Role rules", keywords: ["account rules", "fin rules", "apex rules", "role", "every fin", "every apex"] },
    { title: "Agents may change rules", keywords: ["approve", "inbox", "permission"] },
    { title: "Your instruction files in the cloud", keywords: ["cloud instructions", "global instructions", "agents.md", "claude.md"] },
  ],
  Component: MemorySection,
} as const satisfies SettingsSection

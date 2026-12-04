import { BookMarkedIcon } from "lucide-react"
import { MemorySection } from "@/components/settings/memory-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "memory",
  title: "Memory",
  group: "Agents",
  icon: BookMarkedIcon,
  keywords: ["memory", "remember", "remembered", "forget", "lesson", "lessons", "learned", "rules", "RULES.md", "FIN-RULES.md", "memory_save", "notes", "instructions", "apex", "fin", "CLAUDE.md", "AGENTS.md", "cloud"],
  Component: MemorySection,
} as const satisfies SettingsSection

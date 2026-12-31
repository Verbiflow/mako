import { ScrollTextIcon } from "lucide-react"
import { AgentFilesSection } from "@/components/settings/agent-files-section"
import type { SettingsSection } from "@/components/settings/sections/manifest"

export const section: SettingsSection = {
  id: "skills",
  title: "Skills & hooks",
  group: "Agents",
  icon: ScrollTextIcon,
  keywords: ["agent skills", "SKILL.md", "agents", "sync", "global", "project", "native", "hook", "hooks", "command", "commands", "slash", "instructions", "configuration"],
  perHarness: true,
  rows: [
    { title: "Agents may add skills", keywords: ["approval", "inbox"] },
    { title: "Installed skills", anchor: "skills", shortcut: "Installed skills", keywords: ["copy", "sync", "install"] },
    { title: "Hooks and commands", shortcut: "Hooks and commands", anchor: "hooks-and-commands", keywords: ["hooks", "slash commands", "commands", "agents.md"] },
    { title: "Agents may change hooks", keywords: ["approval", "inbox"] },
  ],
  Component: AgentFilesSection,
}

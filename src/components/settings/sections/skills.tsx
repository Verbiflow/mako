import { ScrollTextIcon } from "lucide-react"
import { AgentFilesSection } from "@/components/settings/agent-files-section"
import type { SettingsSection } from "@/components/settings/sections/manifest"

export const section: SettingsSection = {
  id: "skills",
  // Hooks and commands merged in; its deep link lands here.
  aliases: ["native-authoring"],
  title: "Skills and hooks",
  group: "Tools",
  icon: ScrollTextIcon,
  keywords: ["agent skills", "SKILL.md", "agents", "sync", "global", "project", "native", "hook", "hooks", "command", "commands", "slash", "instructions", "configuration"],
  perHarness: true,
  Component: AgentFilesSection,
}

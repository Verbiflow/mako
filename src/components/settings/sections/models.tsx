import { CpuIcon } from "lucide-react"
import { ModelsSection } from "@/components/settings/models-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "models",
  title: "Models",
  group: "Agents",
  icon: CpuIcon,
  keywords: ["model", "your models", "loadout", "pin", "shortcut", "run out", "runs out", "limit", "wait", "continue", "next", "effort", "reasoning", "fast", "default", "recommended", "picker", "harness", "order", "setup"],
  Component: ModelsSection,
} as const satisfies SettingsSection

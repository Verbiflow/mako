import { WorkflowIcon } from "lucide-react"
import { FinsSection } from "@/components/settings/fins-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "fins",
  title: "Fins",
  group: "Agents",
  icon: WorkflowIcon,
  keywords: ["fin", "fins", "apex", "agents", "subagent", "delegate", "orchestration", "model", "reasoning", "effort", "fast", "speed", "default"],
  perHarness: true,
  rows: [
    { title: "Fins at once", keywords: ["capacity", "parallel", "concurrent", "how many", "limit", "ceiling", "cloud"] },
    { title: "How your Apex picks", keywords: ["rules", "harness", "model", "otherwise", "rule"] },
    { title: "What Fins run on, per harness", keywords: ["default model", "reasoning", "fast", "model"] },
  ],
  Component: FinsSection,
} as const satisfies SettingsSection

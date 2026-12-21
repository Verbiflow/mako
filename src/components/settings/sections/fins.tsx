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
    { title: "How Fins are picked", keywords: ["rules", "harness", "model", "otherwise", "rule"] },
    { title: "What Fins run on, per harness", keywords: ["default model", "reasoning", "fast", "model"] },
    { title: "Fins in the cloud", keywords: ["cloud", "spend", "ceiling", "plan", "budget"] },
  ],
  Component: FinsSection,
} as const satisfies SettingsSection

import { RUN_OUT_TITLE } from "@/lib/run-out-words"
import { CpuIcon } from "lucide-react"
import { ModelsSection } from "@/components/settings/models-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "models",
  title: "Models",
  group: "Agents",
  icon: CpuIcon,
  keywords: ["model", "your models", "loadout", "pin", "shortcut", "run out", "runs out", "limit", "wait", "continue", "next", "effort", "reasoning", "fast", "default", "recommended", "picker", "harness", "order", "setup"],
  rows: [
    { title: "Your models", anchor: "your-models", keywords: ["order", "pin a model", "add a model", "pinned", "shortcut", "default model", "automatic default", "your default", "unavailable", "drag"] },
    { title: "Routing on this device", anchor: "routing", shortcut: "Routing", keywords: ["account routing", "model routing", "automatic moves", "approval"] },
    { title: RUN_OUT_TITLE, anchor: "run-out", keywords: ["run out", "runs out", "limit", "wait", "continue", "ask", "next harness", "fallback"] },
  ],
  Component: ModelsSection,
} as const satisfies SettingsSection

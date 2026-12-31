import { GaugeIcon } from "lucide-react"
import { UsageSection } from "@/components/settings/usage-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "usage",
  title: "Usage",
  group: "Agents",
  icon: GaugeIcon,
  keywords: [
    "cost",
    "spend",
    "money",
    "tokens",
    "billing",
    "price",
    "model",
    "project",
    "limits",
  ],
  rows: [
    { title: "Plan limits", anchor: "usage-limits", keywords: ["limit", "quota", "reset", "window", "weekly"] },
    { title: "Use resets at a limit", keywords: ["credits", "auto reset", "refill"] },
    { title: "Across your account", anchor: "usage-account", keywords: ["account", "devices", "cloud spend"] },
    { title: "Spend on this machine", anchor: "usage-local", shortcut: "Spend on this device", keywords: ["cost", "tokens", "cache", "spend"] },
    { title: "Breakdown", anchor: "usage-breakdown", keywords: ["by model", "by project", "by day"] },
  ],
  Component: UsageSection,
} as const satisfies SettingsSection

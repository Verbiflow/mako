import { ActivityIcon } from "lucide-react"
import { DiagnosticsSection } from "@/components/settings/diagnostics-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "diagnostics",
  title: "Diagnostics",
  group: "Mako",
  icon: ActivityIcon,
  keywords: [
    "crash",
    "error",
    "stack",
    "troubleshoot",
    "report",
    "diagnostics",
    "logs",
    "daemon",
    "sync",
    "changes",
    "lines",
    "moves",
    "attribution",
  ],
  Component: DiagnosticsSection,
} as const satisfies SettingsSection

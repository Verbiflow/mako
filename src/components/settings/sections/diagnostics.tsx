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
  rows: [
    { title: "Host log", keywords: ["log", "host.log", "logs"] },
    { title: "Sessions daemon", keywords: ["daemon", "sync", "catalog"] },
    { title: "Mako's footprint", keywords: ["memory", "cpu", "processes", "file watching"] },
    { title: "Sync", keywords: ["sync", "account list", "upload"] },
    { title: "Continue in the cloud", keywords: ["cloud", "continue"] },
    { title: "Changes agents made", anchor: "diagnostics-changes", keywords: ["attribution", "changes", "files"] },
    { title: "Provider residency", keywords: ["warm", "processes", "residency"] },
  ],
  Component: DiagnosticsSection,
} as const satisfies SettingsSection

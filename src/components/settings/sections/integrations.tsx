import { PlugIcon } from "lucide-react"
import { IntegrationsSection } from "@/components/settings/integrations-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "integrations",
  title: "Integrations",
  group: "Work",
  icon: PlugIcon,
  keywords: [
    "browser", "computer",
    "simulator", "iphone", "ipad", "ios", "xcode", "safari", "mobile", "phone", "tablet", "runtime",
    "screen recording", "accessibility", "driver",
  ],
  rows: [
    { title: "Browser", anchor: "browser-use", keywords: ["browser use", "chrome", "extension", "web"] },
    { title: "Computer use", keywords: ["screen", "control", "desktop", "click"] },
    { title: "Simulators", anchor: "simulators", keywords: ["ios", "android", "xcode", "emulator"] },
  ],
  Component: IntegrationsSection,
} as const satisfies SettingsSection

import { PlugIcon } from "lucide-react"
import { IntegrationsSection } from "@/components/settings/integrations-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "integrations",
  // MCP servers and Simulators merged in; their deep links (and anchors, as mcp#browser-use) land here.
  aliases: ["mcp", "simulators"],
  title: "Integrations",
  group: "Tools",
  icon: PlugIcon,
  keywords: [
    "slack", "gmail", "google", "calendar", "linear", "github", "jira", "atlassian", "notion", "teams", "sentry",
    "messages", "mail", "browser", "computer", "connectors", "services",
    "mcp", "server", "tools", "external", "stdio", "http", "sync", "registry", "discovery", "sign in",
    "simulator", "iphone", "ipad", "ios", "xcode", "safari", "mobile", "phone", "tablet", "runtime",
    "screen recording", "accessibility", "driver",
  ],
  Component: IntegrationsSection,
} as const satisfies SettingsSection

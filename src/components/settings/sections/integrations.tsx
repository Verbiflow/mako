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
  rows: [
    { title: "Browser", anchor: "browser-use", keywords: ["browser use", "chrome", "extension", "web"] },
    { title: "Computer use", keywords: ["screen", "control", "desktop", "click"] },
    { title: "Simulators", anchor: "simulators", keywords: ["ios", "android", "xcode", "emulator"] },
    { title: "Services", keywords: ["integrations", "linear", "slack", "connect"] },
    { title: "MCP servers", anchor: "mcp-servers", keywords: ["mcp", "tools", "servers", "sync to"] },
  ],
  Component: IntegrationsSection,
} as const satisfies SettingsSection

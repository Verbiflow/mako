import { WrenchIcon } from "lucide-react"
import { ToolsSection } from "../integrations-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "mcp",
  title: "Tools & MCP",
  group: "Agents",
  icon: WrenchIcon,
  keywords: [
    "slack", "gmail", "google", "calendar", "linear", "github", "jira", "atlassian", "notion", "teams", "sentry",
    "messages", "mail", "connectors", "services",
    "mcp", "server", "tools", "external", "stdio", "http", "sync", "registry", "discovery", "sign in",
  ],
  rows: [
    { title: "MCP servers", anchor: "mcp-servers", shortcut: "Servers", keywords: ["mcp", "tools", "servers", "sync to"] },
    { title: "Agents may add servers", keywords: ["mcp permissions", "approval", "inbox"] },
    { title: "Services", shortcut: "Services", keywords: ["integrations", "linear", "slack", "connect"] },
  ],
  Component: ToolsSection,
} as const satisfies SettingsSection

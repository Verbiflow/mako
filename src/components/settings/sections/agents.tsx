import { BotIcon } from "lucide-react"
import { AgentsSection } from "@/components/settings/agents-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "agents",
  title: "Agents & accounts",
  group: "Agents",
  icon: BotIcon,
  keywords: [
    "login",
    "capture",
    "switch",
    "usage",
    "plan",
    "account",
    "provider",
    "harness",
    "conversion",
    "accounts",
    "sign in",
    "add account",
    "sign in again",
    "install",
    "update",
    "connection",
    "subscription",
    "gateway",
    "api key",
    "openrouter",
    "bedrock",
    "local",
    "ollama",
    "lm studio",
    "endpoint",
    "transcript replay",
  ],
  perHarness: true,
  rows: [
    { title: "Gateways and local models", anchor: "connections", keywords: ["gateway", "local model", "ollama", "openai compatible", "endpoint", "connection"] },
  ],
  Component: AgentsSection,
} as const satisfies SettingsSection

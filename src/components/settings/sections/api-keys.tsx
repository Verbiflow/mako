import { KeyRoundIcon } from "lucide-react"
import { ApiKeysSection } from "@/components/settings/api-keys-section"
import type { SettingsSection } from "./manifest"

/** The account's keys for Mako's API, which outside programs start and follow runs with. A part of Integrations. */
export const section = {
  id: "api-keys",
  title: "API keys",
  group: "Work",
  icon: KeyRoundIcon,
  keywords: ["api", "api key", "key", "token", "bearer", "mk_live", "rest", "curl", "ci", "script", "webhook", "revoke", "runs", "mako-external", "oauth", "new key", "create key", "api token", "personal access token"],
  Component: ApiKeysSection,
} as const satisfies SettingsSection

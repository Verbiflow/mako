import { CircleUserRoundIcon } from "lucide-react"
import { AccountSection } from "@/components/settings/account-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "account",
  // Devices merged in; its deep link lands here.
  aliases: ["devices"],
  title: "Account",
  group: "Mako",
  icon: CircleUserRoundIcon,
  keywords: ["sign in", "sign out", "log in", "mako account", "browsers", "cloud", "github", "google", "devices", "machine", "linux", "server", "add a machine", "mako-host", "join", "docker", "remove device", "online", "quiet", "mac"],
  Component: AccountSection,
} as const satisfies SettingsSection

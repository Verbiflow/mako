import { localWords } from "@mako/protocol/computer-words"
import { LaptopIcon } from "lucide-react"
import { AccountSection } from "@/components/settings/account-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "account",
  // Devices merged in; its deep link lands here.
  aliases: ["devices"],
  title: "Devices & sync",
  group: "Mako",
  icon: LaptopIcon,
  keywords: ["sign in", "sign out", "log in", "mako account", "browsers", "cloud", "github", "google", "devices", "machine", "linux", "server", "add a machine", "mako-host", "join", "docker", "remove device", "online", "quiet", "mac"],
  rows: [
    { title: "Devices", anchor: "devices", keywords: ["mac", "machine", "phone", "add a machine", "ssh", "view screen", "screen sharing", "remote control"] },
    { title: "Trusted devices", anchor: "trusted-devices", keywords: ["pair", "verify", "device key", "grants"] },
    { title: "Offline reading", anchor: "read-while-this-computer-sleeps", keywords: ["messages", "reading copies", "recent", "seven days", "read while this computer sleeps", "server copies"] },
    { title: "Sync", keywords: ["cloud", "upload", "last 7 days", "backup"] },
    { title: "Agent sign-ins", keywords: ["sign-ins", "cloud", "share sign-ins", "share agent accounts", "API keys", "offline renewal"] },
    { title: "Handing off", keywords: ["sleep", "lid", "hand off", "quit", "cloud"] },
    { title: localWords("When this Mac sleeps or quits while agents work"), anchor: "when-this-mac-sleeps-or-quits", keywords: ["quit", "sleep", "lid", "keep here", "hand off", "ask"] },
    { title: "Browsers", keywords: ["browser", "web", "signed in", "sign out"] },
    { title: "Shared links", keywords: ["share", "shared", "link", "public", "stop sharing", "viewer"] },
  ],
  Component: AccountSection,
} as const satisfies SettingsSection

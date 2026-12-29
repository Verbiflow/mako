import { CpuIcon, PlugIcon, SlidersHorizontalIcon, WrenchIcon } from "lucide-react"
import { CLOUD_ACCESS_SETTINGS } from "@mako/host/contracts/cloud-access"
import { composeSection } from "./compose"
import { section as models } from "./models"
import { section as fins } from "./fins"
import { section as skills } from "./skills"
import { section as history } from "./history"
import { section as general } from "./general"
import { section as notifications } from "./notifications"
import { section as conversation } from "./conversation"
import { section as integrations } from "./integrations"
import { section as apiKeys } from "./api-keys"
import { section as cloudAccess } from "./cloud-access"
import { section as plugins } from "./plugins"
import { section as updates } from "./updates"
import { section as diagnostics } from "./diagnostics"

/** Models and what Fins run on: the order models are picked in, what a limit offers next, and Fins' own rules. */
export const modelsPage = composeSection({
  id: "models",
  title: "Models",
  group: "Agents",
  icon: CpuIcon,
  aliases: ["fins"],
  parts: [models, fins],
})

export const skillsPage = composeSection({
  id: skills.id,
  title: skills.title,
  group: skills.group,
  icon: skills.icon,
  aliases: ["native-authoring", "history"],
  parts: [skills, { ...history, heading: "Earlier versions" }],
})

/** How the app behaves: the editor, what this install tells Mako, notifications and sound, and the conversation's rows. */
export const generalPage = composeSection({
  id: "general",
  title: "General",
  group: "App",
  icon: SlidersHorizontalIcon,
  aliases: ["editor", "privacy", "notifications", "transcript"],
  parts: [general, notifications, conversation],
})

export const integrationsPage = composeSection({
  id: "integrations",
  title: "Integrations",
  group: "Work",
  icon: PlugIcon,
  aliases: ["simulators", "api-keys", "api", CLOUD_ACCESS_SETTINGS, "plugins"],
  parts: [integrations, apiKeys, cloudAccess, plugins],
})

/** Mako itself: its version and updates, and what it tells you when something goes wrong. */
export const maintenancePage = composeSection({
  id: "maintenance",
  title: "Maintenance",
  group: "Mako",
  icon: WrenchIcon,
  aliases: ["updates", "about", "diagnostics"],
  parts: [updates, diagnostics],
})

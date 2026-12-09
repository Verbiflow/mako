import { BookMarkedIcon, CpuIcon, FolderGit2Icon, PlugIcon, SlidersHorizontalIcon, WrenchIcon } from "lucide-react"
import { CLOUD_ACCESS_SETTINGS } from "@mako/host/contracts/cloud-access"
import { APPS_SECTION, PROJECTS_SECTION } from "@/state/project-settings"
import { composeSection } from "./compose"
import { section as models } from "./models"
import { section as fins } from "./fins"
import { section as memory } from "./memory"
import { section as skills } from "./skills"
import { section as history } from "./history"
import { section as general } from "./general"
import { section as notifications } from "./notifications"
import { section as conversation } from "./conversation"
import { section as projects } from "./projects"
import { section as git } from "./git"
import { section as integrations } from "./integrations"
import { section as apiKeys } from "./api-keys"
import { section as cloudAccess } from "./cloud-access"
import { section as plugins } from "./plugins"
import { section as updates } from "./updates"
import { section as storage } from "./storage"
import { section as diagnostics } from "./diagnostics"

/*
 * The pages made of what were pages of their own (twenty became eleven). Each keeps every old id as an alias, so links,
 * notices and the palette land where the setting now is, and each old page is a part under its own heading.
 */

/** Models and what Fins run on: the order models are picked in, what a limit offers next, and Fins' own rules. */
export const modelsPage = composeSection({
  id: "models",
  title: "Models",
  group: "Agents",
  icon: CpuIcon,
  aliases: ["fins"],
  parts: [models, fins],
})

/** What agents carry into their work: the person's rules and agents' lessons, skills and hooks, and earlier versions. */
export const rulesPage = composeSection({
  id: "rules",
  title: "Rules & skills",
  group: "Agents",
  icon: BookMarkedIcon,
  aliases: ["memory", "skills", "native-authoring", "history"],
  parts: [{ ...memory, heading: "Rules and memory" }, skills, { ...history, heading: "Earlier versions" }],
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

/** Each project, and Git: GitHub, commit messages, who commits are from, and worktrees. */
export const projectsPage = composeSection({
  id: PROJECTS_SECTION,
  title: "Projects & Git",
  group: "Work",
  icon: FolderGit2Icon,
  aliases: [APPS_SECTION, "setup", "git", "commits", "worktrees"],
  parts: [projects, git],
})

/**
 * What agents are handed and what reaches them from outside: a browser, the screen, simulators, services and MCP, keys
 * for Mako's API, the clouds, and UI extensions. API keys sit after MCP servers, where outside callers already are.
 */
export const integrationsPage = composeSection({
  id: "integrations",
  title: "Integrations",
  group: "Work",
  icon: PlugIcon,
  aliases: ["mcp", "simulators", "api-keys", "api", CLOUD_ACCESS_SETTINGS, "plugins"],
  parts: [integrations, apiKeys, cloudAccess, plugins],
})

/** Mako itself: its version and updates, the disk it uses, and what it tells you when something goes wrong. */
export const maintenancePage = composeSection({
  id: "maintenance",
  title: "Maintenance",
  group: "Mako",
  icon: WrenchIcon,
  aliases: ["updates", "about", "storage", "diagnostics"],
  parts: [updates, storage, diagnostics],
})

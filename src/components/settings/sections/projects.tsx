import { FolderGit2Icon } from "lucide-react"
import { ProjectsSection } from "@/components/settings/projects-section"
import { APPS_SECTION, PROJECTS_SECTION, projectSettingsStore } from "@/state/project-settings"
import type { SettingsSection } from "./manifest"

export const section = {
  id: PROJECTS_SECTION,
  // Apps merged in: each project's app and setup are parts of its page, and the old deep link lands here.
  aliases: [APPS_SECTION, "setup"],
  title: "Projects",
  group: "Work",
  icon: FolderGit2Icon,
  keywords: [
    "project",
    "clone",
    "clone into",
    "projects folder",
    "folder",
    "path",
    "hidden",
    "hide",
    "base branch", "start from", "new threads", "icon", "cloud checkpoints",
    "worktree",
    "setup script",
    "run script",
    "environment variables",
    "files to copy",
    "repository",
    "github",
    "cloud",
    "app",
    "apps",
    "run",
    "recipe",
    "install",
    "checks",
    "port",
    "setup",
    "set up",
    "drive",
    "files",
    "packages",
    "grants",
    "credentials",
    "secrets",
    ".env",
    "environment",
    "carry",
    "linked",
  ],
  rows: [
    { title: "Clone into", keywords: ["clone", "projects folder", "where clones go"] },
  ],
  onReveal(anchor: string) {
    if (anchor === "clone-into") projectSettingsStore.set({ chosen: undefined })
  },
  Component: ProjectsSection,
} as const satisfies SettingsSection

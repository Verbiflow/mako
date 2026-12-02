import { HardDriveIcon } from "lucide-react"
import { StorageSection } from "@/components/settings/storage-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "storage",
  title: "Storage",
  group: "Mako",
  icon: HardDriveIcon,
  keywords: [
    "disk",
    "space",
    "full",
    "free up",
    "size",
    "gigabytes",
    "clean up",
    "Cursor",
    "checkpoints",
    "records",
  ],
  rows: [
    { title: "How long Mako keeps things", keywords: ["retention", "keep", "days", "clean up"] },
    { title: "Free space when the disk runs low", keywords: ["disk", "low", "auto free", "space"] },
    { title: "Thread scratch", keywords: ["scratch", "data folder", "days"] },
    { title: "Fins' data", keywords: ["fins", "data", "scratch"] },
    { title: "Rewind checkpoints", keywords: ["rewind", "checkpoint", "gb", "budget"] },
    { title: "Worktrees of finished Threads", keywords: ["worktree", "retire", "finished", "days"] },
    { title: "Worktrees of finished Fins and archived Threads", keywords: ["worktree", "retire", "fins", "archived"] },
    { title: "What can go", keywords: ["reclaim", "free up", "delete"] },
    { title: "Folders", keywords: ["folder", "size", "bytes"] },
  ],
  Component: StorageSection,
} as const satisfies SettingsSection

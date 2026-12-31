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
    { title: "Quiet period on this device", keywords: ["retention", "local", "keep", "days", "history", "offline"] },
    { title: "How long Mako keeps things", keywords: ["retention", "keep", "days", "clean up"] },
    { title: "Free space when the disk runs low", keywords: ["disk", "low", "auto free", "space"] },
    { title: "Thread scratch and Fins' data", anchor: "thread-scratch", keywords: ["scratch", "data folder", "days", "fins", "data"] },
    { title: "Rewind checkpoints", keywords: ["rewind", "checkpoint", "gb", "budget"] },
    { title: "Worktrees when work is done", anchor: "worktrees-when-done", keywords: ["worktree", "saved worktrees", "retire", "finished", "days", "fins", "archived", "packages", "checkout"] },
    { title: "What can go", shortcut: "Review cleanup", keywords: ["reclaim", "free up", "delete", "full"] },
    { title: "Folders", shortcut: "Folders", keywords: ["folder", "size", "bytes", "gigabytes", "records", "Cursor"] },
  ],
  Component: function StoragePage() {
    return <section id="storage" data-settings-part="storage"><StorageSection /></section>
  },
} as const satisfies SettingsSection

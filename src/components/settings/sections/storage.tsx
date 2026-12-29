import { useContext, useState } from "react"
import { HardDriveIcon } from "lucide-react"
import { StorageSection } from "@/components/settings/storage-section"
import { Action, SettingRow } from "@/components/ui/kit"
import { SectionTargetContext } from "../section-title"
import { rowAnchor, type SettingsSection } from "./manifest"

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
    { title: "Worktrees when work is done", anchor: "worktrees-when-done", keywords: ["worktree", "retire", "finished", "days", "fins", "archived", "packages", "checkout"] },
    { title: "What can go", keywords: ["reclaim", "free up", "delete", "full"] },
    { title: "Folders", keywords: ["folder", "size", "bytes", "gigabytes", "records", "Cursor"] },
  ],
  /** Updates and Diagnostics share this page. Open only on request, then keep the report through changes to search. */
  Component: function StoragePart() {
    const target = useContext(SectionTargetContext)
    const [open, setOpen] = useState(false)
    if (!open && target && wantsStorage(target.anchor, target.search)) setOpen(true)
    if (open) return <StorageSection />
    return (
      <SettingRow title="Disk use and cleanup" description="Choose how long to keep quiet Threads on this device and see what uses space.">
        <Action size="xs" tone="tonal" onClick={() => setOpen(true)}>Review storage</Action>
      </SettingRow>
    )
  },
} as const satisfies SettingsSection

// While typing, "di" in "diagnostics" can land on "disk". Wait for a whole word or a choice from the results.
function wantsStorage(anchor: string, search?: string): boolean {
  const row = anchor === section.id ? section : section.rows.find((entry) => rowAnchor(entry) === anchor)
  if (!row) return false
  if (search === undefined) return true
  return Boolean(search) && [row.title, ...row.keywords].some((word) => ` ${word.toLowerCase()} `.includes(` ${search} `))
}

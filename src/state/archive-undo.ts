import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"

/**
 * The last archive in this window, still undoable after its toast
 * is gone: from the command palette, until it's undone or another archive
 * takes its place.
 */
let lastUndo: { label: string; run: () => Promise<void> } | null = null

export function hasThreadUndo(): boolean {
  return lastUndo !== null
}

export function threadUndoLabel(): string | undefined {
  return lastUndo?.label
}

export async function undoLastThreadChange(): Promise<void> {
  const undo = lastUndo
  lastUndo = null
  if (undo) await undo.run()
}

export function offerUndo(label: string, run: () => Promise<void>, description?: string): void {
  const entry = { label, run }
  let used = false
  entry.run = async () => {
    if (used) return
    used = true
    if (lastUndo === entry) lastUndo = null
    await run()
  }
  lastUndo = entry
  toast(label, {
    description,
    duration: ACTION_TOAST_MS,
    action: {
      label: "Undo",
      onClick: () => void entry.run(),
    },
  })
}

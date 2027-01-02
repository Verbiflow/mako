import { usePullsView } from "@/state/pulls-view"
import { useMemo } from "react"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { useBoardStore, useBoardWatch } from "@/state/project-board"

/**
 * The project the panel lists: the folder in front, a cloud Thread's included, whose machine reads its repository's
 * board (the host routes a board of that folder alone there); none while the computer that has it is off.
 */
export function usePanelFolders(): string[] {
  const { cwd, off } = useWorkspaceFocus()
  return useMemo(() => (cwd && !off ? [cwd] : []), [cwd, off])
}

/** Offered when the project has a GitHub repository; asking is what tells, so the tab's glance reads here. */
export function usePullsOffered(): boolean {
  const folders = usePanelFolders()
  useBoardWatch(folders, "pulls", "glance")
  return useBoardStore((state) => folders.length > 0 && (state.projects[folders[0]!]?.length ?? 0) > 0)
}


/** The Issues toggle changes what the tab opens until the person switches back. */
export function usePullsLabel(): string {
  return usePullsView((state) => state.panel.view === "issues" ? "Issues" : "Pull requests")
}

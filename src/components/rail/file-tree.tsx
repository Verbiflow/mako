import { useCallback, useMemo } from "react"
import { FolderIcon } from "lucide-react"
import { FilesBrowser } from "@/components/files/files-browser"
import { Blank, MendLine } from "@/components/ui/kit"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { workspaceFiles } from "@/state/file-tree"
import { setPref, usePrefs } from "@/state/prefs"
import { useWorkspaceTransition } from "@/state/workspace-transition"
import { actions, useSession } from "@/state/session"
import { viewer, useViewer } from "@/state/viewer"
import { personNow } from "@/state/screen-origin"

/**
 * The project, as a tree, in the right sidebar's Files.
 *
 * Its files come from the host's index of the workspace (`mako:files-folders`), a folder at a time, so a folder of
 * fifty thousand files opens as fast as one of five; the same field finds a file by name as it's typed and the lines
 * that mention the query a moment later. A cloud Thread's folder is answered by its machine.
 */
export function FileTree() {
  const focus = useWorkspaceFocus()
  const openDirs = usePrefs((prefs) => prefs.openDirs)
  const active = useViewer((state) => state.path)
  // Git's view of the folder moves with every change the watcher hears: the open folders are read again then.
  const gitChanged = useSession((state) => state.git)
  const failure = useSession(state => state.gitFailure)
  const transition = useWorkspaceTransition(state => state)
  const owner = focus.elsewhere ? focus.identity : undefined
  const source = useMemo(() => (focus.cwd ? workspaceFiles(focus.cwd, owner) : undefined), [focus.cwd, owner])
  const open = useMemo(() => new Set(openDirs), [openDirs])
  const onOpenChange = useCallback((next: string[]) => setPref("openDirs", next), [])
  const onOpenFile = useCallback((path: string, line?: number) => void viewer.open(personNow(), path, line), [])
  const onMention = useCallback((path: string) => window.dispatchEvent(new CustomEvent("mako:insert", { detail: `@${path} ` })), [])

  if (transition.kind === "failed") return <Blank icon={<FolderIcon />} title="Couldn’t open this folder" body={transition.message}
    action={<button type="button" className="pressable text-ui underline" onClick={() => void actions.openWorkspace(transition.cwd, focus.elsewhere)}>Retry project</button>} />
  if (focus.ready && focus.peer && failure?.workspace) return <MendLine mend={failure} className="p-3" />
  if (!source && focus.elsewhere) return <Blank icon={<FolderIcon />} title="Folder unavailable" body="Reopen this Thread once its computer shares the project." />
  if (!focus.ready || !source) {
    return <Blank icon={<FolderIcon />} title="Opening the project's files" body={focus.cwd} />
  }
  return (
    <FilesBrowser
      key={source.key}
      source={source}
      open={open}
      onOpenChange={onOpenChange}
      active={active}
      onOpenFile={onOpenFile}
      onMention={onMention}
      changed={gitChanged}
    />
  )
}

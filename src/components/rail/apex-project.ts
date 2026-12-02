import type { ApexProject } from "@/components/rail/apex-avatar"
import { workspaceName } from "@/lib/format"
import { threadFolderKey } from "@/lib/thread-folders"
import type { ThreadRef } from "@/lib/types"
import { chatGroupOf, useChatFolders } from "@/state/chat-folders"
import { useWorktrees } from "@/state/worktrees"
import { projectFolder } from "@mako/host/contracts/worktree-paths"

/**
 * The project an Apex belongs to on this desk: the folder its Thread started in (its Fins may work elsewhere), filed
 * as the rail files it, a worktree under its project and a scratch folder as `tmp`. A chat belongs to none.
 */
export function useApexProject(row: Pick<ThreadRef, "cwd" | "workspace" | "worktrees"> | undefined): ApexProject | undefined {
  const folder = row ? (row.workspace ?? row.cwd) : undefined
  const project = useWorktrees((state) => (row && folder ? (projectFolder(row.worktrees, folder) ?? state.folderMap(folder)) : undefined))
  const chat = useChatFolders((state) => (folder ? chatGroupOf(folder, state) !== undefined : false))
  if (!row || !folder || chat) return undefined
  return threadFolderKey(row) ? { name: workspaceName(project ?? folder), folder: project ?? folder } : { name: "tmp", folder }
}

import { looksLikePersonalRuns } from "./chat-folders.js"
import { worktreePathKey } from "./worktree-paths.js"
import type { ListedProjectSource } from "./live-conversations.js"

export const PROJECT_GITHUB_VERIFICATION_REQUIRED = "Sign in to Mako with GitHub on this computer to open private repositories."
export const PROJECT_SIGNER_UNLISTED = "Verify this computer in Settings to open private repositories."
export const PROJECT_PATH_TOO_LONG = "A file path is too long for this device. Choose an existing checkout under a shorter path or start on the original device."
export const PROJECT_SPACE_NEEDED = "There isn’t enough space on this device for the full checkout. Free up space or choose an existing project on another device."

/** The rail's Home heading, given a normalized project key. */
export function isHomePath(path: string): boolean {
  return (
    /^\/(?:Users|home)\/[^/]+$/.test(path) ||
    /^[a-z]:\/users\/[^/]+$/.test(path)
  )
}

/** An older peer can report Git repositories found inside a Home or drive root. */
export function isProjectContainer(folder: string): boolean {
  const key = worktreePathKey(folder).replace(/\/+$/, "")
  return !key || /^[a-z]:$/.test(key) || isHomePath(key)
}

/** Older peers may offer a checkout for their personal runs. Scope this to home roots. */
export function reservedCheckout(folder: string): boolean {
  return isProjectContainer(folder) || (looksLikePersonalRuns(folder) &&
    isHomePath(worktreePathKey(folder).slice(0, -"/Mako/Chats/Automations".length)))
}

/** The identity shown when the person chose a listed project. A folder alone never selects a device. */
export interface ProjectRequest {
  source: ListedProjectSource
  folder: string
}

/** A new Thread uses the project's repositories. Only a Thread move carries work in progress. */
export interface ProjectPreview {
  device: string
  repositories: Array<{ path: string; remote: string }>
  github: boolean
}

export type ProjectHere = { preview: ProjectPreview } | { folder: string }

/** A desktop's read of one published checkout. The owner resolves the paths independently. */
export interface PeerWorkspaceRead extends ProjectRequest {
  cwd: string
  root?: string
  channel: string
  args: import("./json.js").JsonValue[]
}

/** The project addresses visible under one heading on this signed-in desktop. */
export interface ProjectSyncScope {
  account: string
  device: string
  roots: Array<{ device: string; folder: string }>
}

/** Only the local desk may ask for a saved view. A file selection belongs to one catalog. */
export interface SavedWorktreeRequest extends ProjectRequest {
  id: string
  branch: string
  file?: { revision: string; slot: string; path: string; layer: "head" | "index" | "work" }
}

export interface SavedWorktreeCatalog {
  kind: "catalog"
  revision: string
  expires: number
  members: Array<{
    slot: string
    head: string
    base?: string
    withheld: number
    files: Array<{
      path: string
      staged: boolean
      unstaged: boolean
      untracked: boolean
      deleted: boolean
    }>
  }>
}

export type SavedWorktreeReply = SavedWorktreeCatalog | {
  kind: "file"
  from: "base" | "snapshot"
  text: string | null
  mode?: string
}

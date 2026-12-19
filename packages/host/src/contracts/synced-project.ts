import { looksLikePersonalRuns } from "./chat-folders.js"
import { projectPathKey } from "./worktree-paths.js"
import type { ListedProjectSource } from "./live-conversations.js"

export const PROJECT_GITHUB_VERIFICATION_REQUIRED = "Sign in to Mako with GitHub on this computer to open private repositories."
export const PROJECT_SIGNER_UNLISTED = "Verify this computer in Settings to open private repositories."
export const PROJECT_PATH_TOO_LONG = "A file path is too long for this device. Choose an existing checkout under a shorter path or start on the original device."
/** The owner no longer publishes the Session the request names. A reader reads the owner's list again, never the same request. */
export const PROJECT_SOURCE_STALE = "The project is no longer available."
/** The owner moved the project while answering. */
export const PROJECT_SOURCE_MOVED = "The project’s device changed."
/** The owner has started but hasn't published its first list yet: the one answer a reader may ask about again. */
export const PROJECT_SOURCE_PENDING = "The project’s device is still starting. It answers once it has listed its projects."
/** The owner can't describe this folder as GitHub repositories (no origin, a submodule, a home or personal folder). */
export const PROJECT_SOURCE_UNSUPPORTED = "Start on the original device or choose a local folder. This project needs a GitHub origin for every repository to open here."
/** The owner's checkout changed under the request. */
export const PROJECT_SOURCE_CHANGED = "The project changed. Reopen it and check its repositories."

/**
 * The owner's own refusal of an exact placement: asking again about the same placement gets the same answer, so a
 * reader keeps it until the owner publishes a different one. A connection failure is never one of these.
 */
export function definitiveProjectRefusal(message: string): boolean {
  return message === PROJECT_SOURCE_STALE || message === PROJECT_SOURCE_MOVED || message === PROJECT_SOURCE_UNSUPPORTED ||
    message === PROJECT_SOURCE_CHANGED
}

export const PROJECT_SPACE_NEEDED ="There isn’t enough space on this device for the full checkout. Free up space or choose an existing project on another device."

/** The rail's Home heading, given a normalized project key. */
export function isHomePath(path: string): boolean {
  return (
    /^\/(?:Users|home)\/[^/]+$/.test(path) ||
    /^[a-z]:\/users\/[^/]+$/.test(path)
  )
}

/** An older peer can report Git repositories found inside a Home or drive root. */
export function isProjectContainer(folder: string): boolean {
  const key = projectPathKey(folder).replace(/\/+$/, "")
  return !key || /^[a-z]:$/.test(key) || isHomePath(key)
}

/** Older peers may offer a checkout for their personal runs. Scope this to home roots. */
export function reservedCheckout(folder: string): boolean {
  return isProjectContainer(folder) || (looksLikePersonalRuns(folder) &&
    isHomePath(projectPathKey(folder).slice(0, -"/Mako/Chats/Automations".length)))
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

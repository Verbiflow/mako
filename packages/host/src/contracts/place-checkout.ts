import { z } from "zod"
import { PROJECT_FOLDER_REPOSITORIES } from "./project-identity.js"

/** A repository of a project folder: its folder inside the project, in `/` form (`web`, `libs/ui`), and its remote. */
const ProjectMemberSchema = z.lazy(() => z.object({
  path: z.string().min(1).max(512).refine((path) => path.split("/").every((part) => part && part !== "." && part !== ".." && !/[\\:\0]/.test(part))),
  remote: z.string().min(1).max(1024),
}))

/**
 * `mako:place-checkout`: another of the account's devices asks this one for its checkout of a project, found among its
 * clones and the folders its Threads work in, or cloned into its projects folder when it has none (`PlacedCheckouts`).
 * What a start on this device from elsewhere works in (`LiveStartOptions.device`), and what a move here makes its
 * worktree in.
 * - `remote`: a project that is one repository, as the asking device's `origin` names it: a URL or `user@host:path`,
 *   never a path here.
 * - `project`: a project folder of several repositories (`FolderSource`): this device's own folder of the same project
 *   (`identity`, as the account records it, so a folder holding more or fewer of its repositories still counts), else
 *   a folder holding each member at its path, else every member cloned into a new folder named `name` (or `name-2`, …:
 *   never one that's there). A device on a build before this refuses the input as malformed (`#startOn` says it needs
 *   Mako's update).
 */
export const PlaceCheckoutInputSchema = z.lazy(() => z.union([z.object({ remote: z.string().min(1) }), z.object({ project: PlaceProjectSchema })]))
export type PlaceCheckoutInput = z.infer<typeof PlaceCheckoutInputSchema>

/** A project folder of several repositories as another device sets it up: its name, its identity and each member. */
export const PlaceProjectSchema = z.lazy(() => z.object({
  name: z.string().min(1).max(255),
  identity: z.string().min(1).max(300).optional(),
  members: z.array(ProjectMemberSchema).min(1).max(PROJECT_FOLDER_REPOSITORIES),
}))
export type PlaceProject = z.infer<typeof PlaceProjectSchema>

/** The checkout's folder on this device, or why there's none (a clone that failed, a remote that's a path). */
export const PlaceCheckoutSchema = z.lazy(() => z.union([z.object({ folder: z.string() }), z.object({ refused: z.string() })]))
export type PlaceCheckout = z.infer<typeof PlaceCheckoutSchema>

/**
 * Whether a remote can be cloned from another device: a URL or an scp-like address. A path names a folder on the
 * asking device, which isn't here; one starting with a dash would read as an option.
 */
export function cloneableRemote(remote: string): boolean {
  const text = remote.trim()
  if (!text || text.startsWith("-")) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return !/^file:/i.test(text)
  return /^(?:[^@/\s]+@)?[^:/\s]+:(?!\/\/)\S+$/.test(text)
}

/**
 * What another device would clone to start a Thread of a folder there (`mako:folder-source`), read from the folder's
 * Git alone:
 * - `repository`: the folder is in a repository, whose `origin` is `remote`.
 * - `project`: a project folder of several repositories (no repository itself), named `name`, each member at its
 *   folder inside with its `origin`, none where it has no remote.
 * - `none`: nothing to clone: no Git here, a repository with no remote, or more repositories than one project holds.
 */
export type FolderSource =
  | { kind: "repository"; remote: string }
  | { kind: "project"; name: string; members: { path: string; remote?: string }[] }
  | { kind: "none"; why: "not-git" | "no-remote" | "too-many" }

/** The project's members another device can clone: every one of them, or none when one can't be. */
export function cloneableMembers(source: FolderSource): { path: string; remote: string }[] | undefined {
  if (source.kind !== "project") return undefined
  const members = source.members.flatMap((member) => member.remote && cloneableRemote(member.remote) ? [{ path: member.path, remote: member.remote }] : [])
  return members.length === source.members.length ? members : undefined
}

/** "docs", "docs and web", "docs, web and api". */
function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/**
 * Why a new Thread of a folder can't start on `device`, which doesn't have the project: what it would clone is missing.
 * Never says the device is away: it may be online, and its row says so. Undefined when it can clone everything.
 */
export function unclonableLine(device: string, source: FolderSource): string | undefined {
  if (source.kind === "repository") return cloneableRemote(source.remote) ? undefined : `${device} doesn't have this project yet, and its remote is a folder on this computer, which ${device} can't clone.`
  if (source.kind === "none") {
    if (source.why === "not-git") return `${device} doesn't have this folder, and it isn't a Git repository ${device} can clone.`
    if (source.why === "no-remote") return `${device} doesn't have this project yet, and its repository has no remote ${device} can clone.`
    return `This folder holds more than ${PROJECT_FOLDER_REPOSITORIES} repositories, so it isn't one project ${device} can set up.`
  }
  const missing = source.members.filter((member) => !member.remote || !cloneableRemote(member.remote)).map((member) => member.path)
  if (!missing.length) return undefined
  if (missing.length === source.members.length) return `${device} doesn't have this project yet, and its repositories have no remote ${device} can clone.`
  return `${device} doesn't have this project yet, and ${listed(missing)} ${missing.length === 1 ? "has" : "have"} no remote ${device} can clone.`
}

/**
 * What choosing a device does for a project folder it can clone whole: its own folder of the project when it has one
 * the listing doesn't show, else its repositories cloned into a new folder there.
 */
export function setUpLine(source: Extract<FolderSource, { kind: "project" }>): string {
  return `Uses its folder of this project, or clones its ${source.members.length === 1 ? "repository" : `${source.members.length} repositories`} there`
}

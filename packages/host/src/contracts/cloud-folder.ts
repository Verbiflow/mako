import { CloudFinFolderSchema } from "@mako/protocol/cloud-fins"
import type { QuietSession, SessionAt } from "@mako/protocol/handoff"

/** Whether a cloud machine can make `folder` at its own path: one under `/Users/<name>` or `/home/<name>`. */
export const cloudHolds = (folder: string): boolean => CloudFinFolderSchema.safeParse(folder).success

/**
 * The folder a cloud machine holds a Thread's checkout in, for one that works here in `folder`: `project`, when the
 * Thread works in a project folder of several repositories, is that folder, and `folder` its first repository's.
 *
 * A folder under `/Users/<name>` or `/home/<name>` is made there at its own path. No machine can make any other (a
 * Windows one, or one on another disk of a Mac's), so its checkout goes where its repository's name says:
 * `/home/mako/repos/<owner>/<repository>`, or `/home/mako/projects/<owner>/<first repository>` around a project's
 * repositories. The name is in lowercase, as GitHub reads it in any case, so two devices holding one repository in two
 * places name one folder. This device alone knows both (`conversations/cloud-place.ts`).
 */
export function cloudRootOf({ folder, project, repository }: { folder: string; project?: string; repository: string }): string {
  if (cloudHolds(folder)) return project ?? folder
  const name = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/.exec(repository)
  const root = name && `/home/mako/${project === undefined ? "repos" : "projects"}/${name[1]}/${name[2]}`.toLowerCase()
  // An owner or repository called `..` is no folder's name.
  if (!root || !cloudHolds(root)) throw new Error("A cloud Thread works in a GitHub repository, and this folder's origin isn't one.")
  return root
}

/**
 * Whether `folder` is one `cloudRootOf` gave a Thread in place of its device's, or inside one. A device whose own user is
 * `mako` can have a real folder there, so ask only of one that isn't this device's own for the Thread.
 */
export function cloudGiven(folder: string): boolean {
  return /^\/home\/mako\/(?:repos|projects)\/[^/]+\/[^/]+(?:\/|$)/.test(folder)
}

/** Whether a note or a cloud checkpoint names a Thread's folders on its machine because no machine can make the device's. */
export function namesCloudPlace({ project, projectFrom }: { project?: string; projectFrom?: string }): boolean {
  return project !== undefined && projectFrom !== undefined && cloudGiven(project) && !cloudHolds(projectFrom)
}

/** `sessions` as a note or a cloud checkpoint names them, each with the folder it opens in on the machine where one is known. */
export function sessionsAt(sessions: readonly SessionAt[], folders: Readonly<Record<string, string | undefined>> = {}): QuietSession[] {
  return sessions.map(({ session, generation }) => {
    const folder = folders[session]
    return { session, generation, ...folder !== undefined && { folder } }
  })
}

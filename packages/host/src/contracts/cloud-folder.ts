import { CloudFinFolderSchema } from "@mako/protocol/cloud-fins"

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

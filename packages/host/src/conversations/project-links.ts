import { createHash } from "node:crypto"
import { mkdir, readFile, realpath } from "node:fs/promises"
import { dirname, join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"
import type { Json } from "@mako/protocol"
import type { Git } from "@mako/git"
import { nameOf } from "../base/path-style.js"
import type { ProjectPreview, ProjectRequest } from "../contracts/synced-project.js"
import { worktreePathKey } from "../contracts/worktree-paths.js"
import { projectOrigins } from "./synced-project.js"

const digest = (parts: readonly unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
const key = (account: string, device: string, folder: string) => digest([account, device, worktreePathKey(folder)])
const proof = z.lazy(() => z.object({
  slots: z.string().length(64),
  managed: z.boolean(),
  opened: z.string().length(64).optional(),
}).strict())

/** Only a heading. A match never substitutes a checkout in a request or authorizes a read. */
export class ProjectLinks {
  private readonly userRoot: string
  constructor(userRoot: string) {
    this.userRoot = userRoot
  }

  private file(folder: string) {
    return join(this.userRoot, "project-links", digest([worktreePathKey(folder)]))
  }

  /** Keep no paths or origins in the receipt. A different account or enrollment cannot use it. */
  async remember(request: ProjectRequest, approved: ProjectPreview, local: string) {
    const { account, device } = request.source
    const path = this.file(local)
    await mkdir(dirname(path), { recursive: true })
    const opened = digest([key(account, approved.device, local), key(account, device, request.folder), digest(approved.repositories)])
    await writeFileAtomically(path, opened, { mode: 0o600 })
  }

  private async opening(folder: string) {
    const opened = await readFile(this.file(folder), "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    const projects = join(this.userRoot, "projects")
    const managed = worktreePathKey(dirname(folder)) === worktreePathKey(projects) &&
      worktreePathKey(await realpath(folder)) === worktreePathKey(folder)
    return { managed, ...opened !== undefined && { opened } }
  }

  async identity(git: Git, folder: string, requireOpening: boolean) {
    const opening = await this.opening(folder)
    // Independently chosen folders of the same name require no repository scans.
    if (requireOpening && !opening.managed && !opening.opened) return null
    const slots = await projectOrigins(git, folder, opening.managed ? "destination" : "source")
    return { slots: digest(slots), ...opening }
  }

  async matches(git: Git, local: string, request: ProjectRequest, destination: () => Promise<string>, read: (mode: "candidate" | "paired") => Promise<Json | undefined>) {
    const here = await destination()
    const { account, device } = request.source
    const opening = await this.opening(local)
    const there = proof.safeParse(await read(opening.managed || opening.opened ? "paired" : "candidate"))
    if (!there.success || await destination() !== here) return false
    // Older opens had no receipt. Only consider a unique, managed clone opposite its
    // source, and require both hosts to independently read every slot and GitHub origin.
    const ours = await this.identity(git, local, false)
    if (!ours || ours.slots !== there.data.slots || await destination() !== here) return false
    const a = key(account, here, local)
    const b = key(account, device, request.folder)
    if (ours.opened || there.data.opened)
      return ours.opened === digest([a, b, ours.slots]) || there.data.opened === digest([b, a, ours.slots])
    return ours.managed !== there.data.managed && nameOf(local) === nameOf(request.folder)
  }
}

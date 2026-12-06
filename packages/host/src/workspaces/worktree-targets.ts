import { mkdir, readFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostWarn } from "../base/host-log.js"

const TargetsFileSchema = z.lazy(() => z.object({ targets: z.record(z.string(), z.string().min(1).max(256)) }))

/**
 * The branch each Thread worktree goes into when it isn't the one new Threads start from (`worktree_update {base}`):
 * what Update merges from, a pull request's default base and the review's diff base. One file beside the worktrees'
 * receipts, `{targets: {<worktree path>: <branch>}}`, read once and written whole through a temporary file. A worktree
 * without one goes by Mako's start point, as before.
 */
export class WorktreeTargets {
  readonly #file: string
  #held: Map<string, string> | undefined
  #writing: Promise<void> = Promise.resolve()

  constructor(file: string) {
    this.#file = file
  }

  async get(path: string): Promise<string | undefined> {
    return (await this.#read()).get(path)
  }

  /** Keeps `branch` as the worktree's target; null forgets it. */
  async set(path: string, branch: string | null): Promise<void> {
    const targets = await this.#read()
    if ((targets.get(path) ?? null) === branch) return
    if (branch === null) targets.delete(path)
    else targets.set(path, branch)
    const text = `${JSON.stringify({ targets: Object.fromEntries(targets) })}\n`
    const write = this.#writing.catch(() => {}).then(async () => {
      await mkdir(dirname(this.#file), { recursive: true })
      await writeFileAtomically(this.#file, text)
    })
    this.#writing = write
    await write
  }

  async #read(): Promise<Map<string, string>> {
    if (this.#held) return this.#held
    let text: string | undefined
    try {
      text = await readFile(this.#file, "utf8")
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
    }
    let targets: Record<string, string> = {}
    if (text !== undefined) {
      try {
        targets = TargetsFileSchema.parse(JSON.parse(text)).targets
      } catch (error) {
        hostWarn("worktrees", "the worktrees' target branches didn't read; each goes by the start point", { error: error instanceof Error ? error.message : String(error) })
      }
    }
    this.#held ??= new Map(Object.entries(targets))
    return this.#held
  }
}

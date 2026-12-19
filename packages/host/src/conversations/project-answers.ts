import { createHash } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { dirname } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"
import { hostWarn } from "../base/host-log.js"
import type { ProjectRequest } from "../contracts/synced-project.js"
import { worktreePathKey } from "../contracts/worktree-paths.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"

/**
 * What an owner said about one exact placement:
 *
 * - `refused`: the owner refused it (it no longer publishes that Session, or the folder can't be described as GitHub
 *   repositories). The same question gets the same answer.
 * - `prepared`: the owner named the repositories and this device has a checkout for them, linked or awaiting the
 *   person's own Open.
 */
export type ProjectAnswer = "refused" | "prepared"

const MOST = 512

const FileSchema = z.lazy(() => z.object({
  version: z.literal(1),
  answers: z.array(z.object({ key: z.string().length(64), answer: z.enum(["refused", "prepared"]), at: z.number() })).max(MOST),
}))

/** The placement as the owner publishes it, so a new Session, generation or folder is a new question. */
function placementKey({ source, folder }: ProjectRequest): string {
  return createHash("sha256").update(JSON.stringify([source.account, source.device, source.session, source.generation,
    source.thread, source.conversation, worktreePathKey(folder)])).digest("hex")
}

/**
 * The owners' answers, kept across roster restarts (a reconnect, a list gap) and host starts. Without them every
 * restart asked each owner again about every recent project, and an owner that had refused a placement it no longer
 * publishes was asked again about the same placement every half hour, all day. A placement is asked about once: only
 * a different placement, which is the owner publishing again, is a new question. Answers older than the sync window
 * can't name a recent project and are dropped.
 */
export class ProjectAnswers {
  readonly #file: string | undefined
  readonly #now: () => number
  readonly #answers = new Map<string, { answer: ProjectAnswer; at: number }>()
  readonly loaded: Promise<void>
  /** Whether the saved answers are in: a roster that started before would ask about every project again. */
  ready: boolean
  #saving = Promise.resolve()

  /** Without a file the answers last as long as the host. */
  constructor(file?: string, now: () => number = Date.now) {
    this.#file = file
    this.#now = now
    this.ready = !file
    this.loaded = file ? this.#load(file).finally(() => { this.ready = true }) : Promise.resolve()
  }

  async #load(file: string): Promise<void> {
    const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") hostWarn("project-sync", "the owners' earlier answers weren't read; each project is asked about once again", { error: error.message })
      return undefined
    })
    if (text === undefined) return
    const parsed = FileSchema.safeParse((() => {
      try {
        return JSON.parse(text)
      } catch {
        return undefined
      }
    })())
    if (!parsed.success) return
    const oldest = this.#now() - SYNC_WINDOW_MS
    for (const { key, answer, at } of parsed.data.answers) if (at >= oldest && !this.#answers.has(key)) this.#answers.set(key, { answer, at })
  }

  answer(request: ProjectRequest): ProjectAnswer | undefined {
    const held = this.#answers.get(placementKey(request))
    if (!held) return
    if (held.at < this.#now() - SYNC_WINDOW_MS) {
      this.#answers.delete(placementKey(request))
      return
    }
    return held.answer
  }

  remember(request: ProjectRequest, answer: ProjectAnswer): void {
    const key = placementKey(request)
    if (this.#answers.get(key)?.answer === answer) return
    this.#answers.delete(key)
    this.#answers.set(key, { answer, at: this.#now() })
    while (this.#answers.size > MOST) this.#answers.delete(this.#answers.keys().next().value!)
    this.#save()
  }

  /** The person changed which projects this device prepares: every project is a question again. */
  forget(): void {
    if (!this.#answers.size) return
    this.#answers.clear()
    this.#save()
  }

  #save(): void {
    const file = this.#file
    if (!file) return
    const text = JSON.stringify({ version: 1, answers: [...this.#answers].map(([key, held]) => ({ key, ...held })) })
    this.#saving = this.#saving.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      await writeFileAtomically(file, text, { mode: 0o600 })
    }).catch((error: Error) =>
      hostWarn("project-sync", "the owners' answers weren't saved; they're asked again after a restart", { error: error.message }))
  }

  /** Every write so far has finished: for tests and shutdown. */
  settled(): Promise<void> {
    return this.#saving
  }
}

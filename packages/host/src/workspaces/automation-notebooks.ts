import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, rename, unlink } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { NOTEBOOK_BYTES, NotebookChangeSchema, NotebookTextSchema, type NotebookAnswer, type NotebookChange } from "@mako/protocol/automation-notebooks"
import { withFileLock } from "../base/file-lock.js"
import { publishFile } from "../base/published-files.js"
import type { NotebookAction, NotebookReview } from "../contracts/automations.js"
import type { AutomationRunInput } from "../contracts/thread-tools.js"
import { edit, memoryPage, readPrivate, remembered } from "./automation-memory.js"

export interface NotebookAccount {
  owner: string
  enrollment: string
  check(): void
  exchange(key: string, change?: NotebookChange, current?: () => void): Promise<NotebookAnswer>
}

export interface NotebookSource {
  account(): NotebookAccount | undefined
  portable(project: string): Promise<string | undefined>
}

const journalSchema = z.lazy(() => z.object({
  key: z.string(), owner: z.string(), device: z.string(), approved: z.string(),
  generation: z.uuid(), grant: z.uuid(), paused: z.boolean().optional(),
  pending: NotebookChangeSchema.optional(),
  draft: NotebookTextSchema.optional(),
}))
type Journal = z.infer<typeof journalSchema>
type Target = { project: string; id: string; approved: string }
const changed = "Open Notebook and review the latest versions before continuing."
const tooLarge = "Keep the notebook within 64 KiB of UTF-8 text."
const unavailable = "Reconnect to your account and open Notebook to check sync."
const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")

/** Only unresolved writes keep text on disk. A missing network answer never selects local memory. */
export class AutomationNotebooks {
  readonly #folder: string
  source?: NotebookSource

  constructor(folder: string) {
    this.#folder = folder
  }

  #path(project: string, id: string) {
    return join(this.#folder, "notebooks-v1", hash(project, id) + ".json")
  }

  async #locked<T>(project: string, id: string, work: (path: string, held?: Journal) => Promise<T>) {
    const path = this.#path(project, id)
    const dir = join(this.#folder, "notebooks-v1")
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await lstat(dir)).isDirectory()) throw new Error(changed)
    return withFileLock(path + ".lock", async () => {
      const file = await readPrivate(path, true)
      if (!file) return work(path)
      let held: Journal
      try {
        held = journalSchema.parse(JSON.parse(file.text))
      } catch {
        throw new Error("Restore the notebook link record from a backup before continuing.")
      }
      return work(path, held)
    })
  }

  retire(project: string, id: string) {
    return this.#locked(project, id, async (path, held) => {
      if (held) await rename(path, path + "." + randomUUID() + ".retired")
    })
  }

  async #open(target: Target, path: string, held: Journal | undefined, check: () => void) {
    const account = this.source?.account()
    if (!account) throw new Error(unavailable)
    const project = await this.source?.portable(target.project)
    if (!project || project.startsWith("device:")) throw new Error("Notebook sync needs a personal automation or a repository with a portable project key.")
    const key = hash(project, target.id)
    const owner = hash(account.owner)
    const device = hash(account.enrollment)
    if (held && (held.key !== key || held.owner !== owner)) throw new Error("Return to the account and project that linked this notebook.")
    const current = () => { account.check(); check() }
    const save = async (entry: Journal) => {
      current()
      await publishFile(path, JSON.stringify(entry), { mode: 0o600, dirMode: 0o700, beforePlace: current })
      current()
    }
    const exchange = async (change?: NotebookChange) => {
      current()
      const answer = await account.exchange(key, change, current).catch(() => { throw new Error(unavailable) })
      current()
      if (change && answer.applied === undefined) throw new Error(unavailable)
      return answer
    }
    const finish = async (entry: Journal, answer: NotebookAnswer) => {
      const pending = entry.pending
      if (pending?.action === "forget") entry.paused = true
      delete entry.pending
      delete entry.draft
      if (!answer.applied && pending?.action === "write" && answer.book) entry.draft = pending.text
      await save(entry)
    }
    const pending = held?.pending
    const remote = await exchange(pending && { action: "settle", op: pending.op, base: pending.base })
    if (held && (pending || (!remote.book && held.draft !== undefined))) await finish(held, remote)
    const write = async (entry: Journal, text: string | null) => {
      const base = { op: randomUUID(), base: remote.revision, generation: entry.generation }
      const change: NotebookChange = text === null ? { ...base, action: "forget" } : { ...base, action: "write", text }
      entry.pending = change
      await save(entry)
      const answer = await exchange(change)
      await finish(entry, answer)
      if (!answer.applied) throw new Error(changed)
      return answer
    }
    const linked = !!held && !held.paused && held.device === device && held.approved === target.approved && held.generation === remote.book?.generation
    return { current, save, write, linked, remote, key, owner, device }
  }

  review(target: Target, legacy: () => string | undefined, action: NotebookAction, token: string | undefined, check: () => void, separate?: () => Promise<void>) {
    return this.#locked(target.project, target.id, async (path, held): Promise<NotebookReview> => {
      const opened = await this.#open(target, path, held, check)
      const { key, owner, device, remote, linked, current } = opened
      const local = await remembered(this.#folder, target.project, target.id, legacy())
      current()
      const proof = hash(key, owner, device, target.approved, held, remote.revision, local)
      const status = held?.draft !== undefined ? "conflict" : linked ? "synced" : held ? "detached" : "local"
      const fits = NotebookTextSchema.safeParse(local).success
      if (action === "review") return {
        status, token: proof, revision: remote.revision,
        ...(fits ? { local } : { oversized: true, localBytes: Buffer.byteLength(local) }),
        ...(remote.book && { remote: remote.book.text }), ...(held?.draft !== undefined && { draft: held.draft, canPublish: held.generation === remote.book?.generation }),
      }
      if (token !== proof) throw new Error(changed)
      if (action === "import" && !fits) throw new Error(tooLarge)
      if (["empty", "import", "local", "join", "forget"].includes(action)) {
        await separate?.()
        current()
      }
      const entry: Journal = { key, owner, device, approved: target.approved, generation: remote.book?.generation ?? randomUUID(), grant: randomUUID() }
      if (action === "local" && held && held.draft === undefined) await unlink(path)
      else if (action === "forget" && remote.book) await opened.write(entry, null)
      else if (action === "accept" && remote.book && held?.draft !== undefined) await opened.save(entry)
      else if (action === "publish" && remote.book && held?.draft !== undefined && held.generation === remote.book.generation) await opened.write(entry, held.draft)
      else if (action === "join" && remote.book && held?.draft === undefined) await opened.save(entry)
      else if (!remote.book && (action === "empty" || action === "import")) await opened.write(entry, action === "empty" ? "" : local)
      else throw new Error(changed)
      current()
      return { status: action === "local" ? "local" : action === "forget" ? "detached" : "synced", token: "", revision: remote.revision }
    })
  }

  /** Run pages bind both the server revision and this device's approval. */
  access(target: Target, request: string, input: AutomationRunInput, check: () => void, verify?: () => Promise<void>) {
    return this.#locked(target.project, target.id, async (path, held) => {
      if (!held) return
      if (held.approved !== target.approved || held.paused) throw new Error(changed)
      await verify?.()
      const { linked, remote, current, write } = await this.#open(target, path, held, check)
      if (!linked || held.draft !== undefined || !remote.book) throw new Error(changed)
      const revision = (n: number) => hash(request, held.grant, n)
      const offset = input.offset ?? 0
      if ((input.action === "memory_edit" || offset || input.revision !== undefined) && input.revision !== revision(remote.revision)) throw new Error(changed)
      let answer = remote
      if (input.action === "memory_edit") {
        if (input.text === undefined || input.offset !== undefined) throw new Error("Supply text and a revision to edit.")
        const text = edit(remote.book.text, input.find, input.text)
        if (!NotebookTextSchema.safeParse(text).success) throw new Error(tooLarge)
        await verify?.()
        answer = await write(held, text)
      } else if (input.text !== undefined || input.find !== undefined) throw new Error("Read first, then use memory_edit.")
      if (answer.book?.generation !== held.generation) throw new Error(changed)
      await verify?.()
      current()
      const page = memoryPage(answer.book.text, offset, revision(answer.revision))
      page.remainingBytes = NOTEBOOK_BYTES - Buffer.byteLength(answer.book.text)
      return { page, full: answer.book.text, current }
    })
  }
}

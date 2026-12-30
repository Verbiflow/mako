import { isDeepStrictEqual } from "node:util"
import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { diskFiles } from "../base/physical-files.js"
import type { CheckoutPreview, CheckoutReceipt, DonePreview, DoneReceipt } from "../contracts/done-preview.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"

const { lstat, mkdir, realpath, readFile, statfs, writeFile } = diskFiles
const Receipt = z.lazy(() => z.object({
  state: z.enum(["kept", "retired", "uncertain"]),
  reason: z.string(),
  at: z.number(),
  allocatedBytes: z.number().nullable().optional(),
  freeBefore: z.number().nullable(),
  freeAfter: z.number().nullable(),
}).strict())
const Request = z.uuidv4()
const Generation = /^[a-f0-9]{64}$/
const unknown = "The previous retirement may have stopped partway. Check the saved checkout before continuing."
const unavailable = "Mako couldn’t verify this checkout and its saved files."

export class Protection extends Error {}

interface Deps {
  root: string
  current(thread: ThreadId, held?: (mark: ThreadMarkEntry, reason: string) => void): ThreadMarkEntry | undefined
  scratch?(thread: ThreadId, mark?: ThreadMarkEntry): Promise<Awaited<ReturnType<Deps["inspect"]>> & { generation: string; automatic: boolean }>
  recovery?(thread: ThreadId): Promise<string | undefined>
  checkoutOwner?(thread: ThreadId): ThreadMarkEntry | undefined
  inspect(thread: ThreadId, mark?: ThreadMarkEntry, review?: "preview" | "confirm"): Promise<{
    proof?: string
    path: string
    allocatedBytes: number | null
    retire(check: () => void): Promise<void>
  }>
}

async function available(path: string): Promise<number | null> {
  try {
    const { bavail, bsize } = await statfs(path)
    const bytes = bavail * bsize
    return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null
  } catch { return null }
}

function request(mark?: ThreadMarkEntry): string | undefined {
  if (mark?.status !== "done" || mark.statusAt === null || mark.by !== "person") return
  return Request.safeParse(mark.doneRequest).data
}

function approval(mark: ThreadMarkEntry, generation: string) {
  return createHash("sha256").update(JSON.stringify([mark.thread, mark.statusAt, mark.by, mark.doneRequest, generation])).digest("hex")
}

/** A device claims each request once across profiles. An incomplete claim is evidence, never permission to retry. */
export class DoneRetirement {
  readonly #deps: Deps
  readonly #root: string
  readonly #choices = new Map<ThreadId, { stream: string; generation: string; proof: string; expires: number }>()
  // Advisory only. A durable claim always wins, including one made by a different profile.
  readonly #deferred = new Map<string, string>()
  #tail = Promise.resolve()
  #closed = false

  constructor(deps: Deps) {
    this.#deps = deps
    this.#root = join(deps.root, "done-retirement")
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.#tail
  }

  heard(marks: readonly ThreadMarkEntry[]): Promise<void> {
    for (const mark of marks) {
      const id = request(mark)
      if (!id || this.#closed) continue
      const parsed = ThreadIdSchema.safeParse(mark.thread)
      if (!parsed.success) continue
      this.#tail = this.#tail.then(() => this.#run(parsed.data, id)).catch(() => {
        // A failed claim never authorizes a move. An unreadable answer stays uncertain.
      })
    }
    return this.#tail
  }

  /** Storage review needn't inspect the entire checkout just to check named fixtures. */
  async previewScratch(thread: ThreadId): Promise<DonePreview["scratch"]> {
    if (!this.#deps.scratch) return
    const scratch: DonePreview["scratch"] = { eligible: false, allocatedBytes: null, reason: "Mako couldn’t verify this scratch." }
    try {
      const mark = this.#deps.current(thread)
      const local = mark?.thread === thread && mark.by !== null && mark.status === "done" && mark.statusAt !== null
      const manual = local ? await this.#latest(mark) : undefined
      const id = request(mark)
      scratch.receipt = manual ?? (id ? await this.#read(join(this.#root, id), true) : undefined)
      const item = await this.#deps.scratch(thread)
      scratch.allocatedBytes = item.allocatedBytes
      scratch.eligible = item.automatic
      scratch.reason = item.automatic ? "Only verified benchmark fixtures can go. Other outputs stay." : "Automatic scratch removal is off."
      if (local) {
        const generation = approval(mark, item.generation)
        const claimed = await this.#read(join(this.#root, "fixtures-" + generation), true)
        if (claimed) scratch.receipt = manual ?? claimed
        else if (scratch.receipt?.state !== "uncertain") scratch.generation = generation
      }
    } catch (error) {
      if (error instanceof Protection) scratch.reason = error.message
    }
    return scratch
  }

  async preview(threads: readonly ThreadId[]): Promise<DonePreview[]> {
    const result: DonePreview[] = []
    for (const thread of new Set(threads)) {
      const row: DonePreview = { thread, eligible: false, allocatedBytes: null, reason: unavailable }
      result.push(row)
      const scratch = await this.previewScratch(thread)
      if (scratch) row.scratch = scratch
      try {
        const item = await this.#deps.inspect(thread)
        row.allocatedBytes = item.allocatedBytes
        row.eligible = true
        row.reason = "The checkout matches its saved commits. Installs and private outputs stay."
      } catch (error) {
        if (error instanceof Protection) row.reason = error.message
      }
      row.cleanup = await this.#cleanup(thread)
      if (row.cleanup?.state === "claimed") row.receipt = row.cleanup.checkout
    }
    return result
  }

  #owner(thread: ThreadId) {
    const mark = this.#deps.checkoutOwner?.(thread)
    if (this.#closed || mark?.thread !== thread) throw new Protection("The owner is offline or can’t confirm this checkout.")
    if ((mark.status && mark.status !== "done") || mark.unreadAt !== null)
      throw new Protection("This Fin has a work status or unread work. Review the Thread first.")
    return mark
  }

  /** This read cannot retire anything. Keep raw Git and filesystem diagnostics out of the reply. */
  async #inspectCheckout(thread: ThreadId, mark: ThreadMarkEntry, phase: "preview" | "confirm") {
    try {
      return await this.#deps.inspect(thread, mark, phase)
    } catch (error) {
      if (error instanceof Protection) throw error
      throw new Protection("Mako couldn’t check the checkout. Close apps using its files, check read access and refresh the preview.")
    }
  }

  async #recovery(thread: ThreadId, mark: ThreadMarkEntry) {
    try {
      const path = await this.#deps.recovery?.(thread)
      if (path && isDeepStrictEqual(mark, this.#owner(thread))) return path
    } catch { /* Missing evidence or a changed owner leaves the outcome uncertain. */ }
  }

  async previewCheckout(thread: ThreadId, stream: string): Promise<CheckoutPreview> {
    this.#choices.delete(thread)
    const row: CheckoutPreview = { thread, eligible: false, reason: unavailable, allocatedBytes: null }
    try {
      const mark = this.#owner(thread)
      const id = request(mark)
      const prior = await this.#read(join(this.#root, "checkout-" + thread)) ?? (id ? await this.#read(join(this.#root, id)) : undefined)
      if (prior?.state === "uncertain") return { ...row, reason: unknown, recovery: await this.#recovery(thread, mark) }
      const item = await this.#inspectCheckout(thread, mark, "preview")
      if (!item.proof || !isDeepStrictEqual(mark, this.#owner(thread))) throw new Protection("Ownership changed. Review again.")
      const generation = randomUUID()
      for (const [id, choice] of this.#choices) if (choice.expires <= Date.now()) this.#choices.delete(id)
      this.#choices.set(thread, { generation, stream, proof: item.proof, expires: Date.now() + 300_000 })
      return { thread, generation, eligible: true, allocatedBytes: item.allocatedBytes,
        reason: "The checkout matches its saved commits. A new message restores it." }
    } catch (error) {
      if (error instanceof Protection) row.reason = error.message
      return row
    }
  }

  /** Consume before waiting. A crash leaves a device-wide claim until the outcome is known. */
  approveCheckout(thread: ThreadId, stream: string, generation: string): Promise<CheckoutReceipt> {
    const choice = this.#choices.get(thread)
    const refused = (reason: string): DoneReceipt => ({ state: "kept", reason, at: Date.now(), freeBefore: null, freeAfter: null })
    const stale = "The preview changed or expired. Review this checkout again."
    if (!choice || choice.stream !== stream || choice.generation !== generation) return Promise.resolve(refused(stale))
    this.#choices.delete(thread)
    const run = this.#tail.then(async () => {
      try {
        const mark = this.#owner(thread)
        const check = () => {
          if (Date.now() >= choice.expires || !isDeepStrictEqual(mark, this.#owner(thread))) throw new Protection(stale)
          return mark
        }
        const item = await this.#inspectCheckout(thread, check(), "confirm")
        if (item.proof !== choice.proof) return refused(stale)
        const folder = await this.#claim("checkout-" + thread)
        if (!folder) throw new Error(unknown)
        const receipt = await this.#apply(thread, check, folder, async () => item, false)
        if (receipt.state === "uncertain") return { ...receipt, recovery: await this.#recovery(thread, mark) }
        await diskFiles.rename(folder, join(this.#root, "checkout-result-" + generation))
        return receipt
      } catch (error) {
        if (error instanceof Protection) return refused(error.message)
        throw error
      }
    })
    this.#tail = run.then(() => {}, () => {})
    return run
  }

  /** Read after the walks so a result written during inspection takes precedence over today's preview. */
  async #cleanup(thread: ThreadId): Promise<DonePreview["cleanup"]> {
    let blocked: ThreadMarkEntry | undefined
    let reason: string | undefined
    let id: string | undefined
    try {
      const mark = this.#deps.current(thread, (local, why) => {
        blocked = local
        reason = why
      }) ?? blocked
      if (mark?.thread !== thread) return
      id = request(mark)
      if (!id) return
      const folder = join(this.#root, id)
      const checkout = await this.#read(folder)
      if (checkout) return {
        request: id, state: "claimed", checkout,
        scratch: this.#deps.scratch ? await this.#read(folder, true) : undefined,
      }
      if (reason) return { request: id, state: "held", reason }
      return { request: id, state: "deferred", reason: this.#deferred.get(id) ??
        "No cleanup recorded here. Check the owning device and refresh." }
    } catch {
      if (id) return { request: id, state: "uncertain", reason: "Mako can’t read the cleanup records. Check disk access and verify the files before continuing." }
    }
  }

  #latestPath(mark: ThreadMarkEntry) {
    return join(this.#root, "latest-fixtures-" + approval(mark, ""))
  }

  /** The fixture can be gone by the time the desk asks. Follow the last published claim, even if it never finished. */
  async #latest(mark: ThreadMarkEntry): Promise<DoneReceipt | undefined> {
    const file = this.#latestPath(mark)
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!info) return
    try {
      if (info.isFile() && info.nlink === 1 && info.size === 64 && await realpath(file) === file) {
        const generation = await readFile(file, "utf8")
        if (Generation.test(generation)) {
          const receipt = await this.#read(join(this.#root, "fixtures-" + approval(mark, generation)), true)
          if (receipt) return receipt
        }
      }
    } catch { /* A claim that cannot be read must not reveal a previous success or keep. */ }
    return { state: "uncertain", reason: "Scratch cleanup is unconfirmed.", at: info.mtimeMs, freeBefore: null, freeAfter: null }
  }

  async #read(folder: string, scratch = false): Promise<DoneReceipt | undefined> {
    const info = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!info) return
    const file = join(folder, scratch ? "scratch.json" : "result.json")
    try {
      if (info.isDirectory() && await realpath(file) === file && (await lstat(file)).isFile())
        return Receipt.parse(JSON.parse(await readFile(file, "utf8")))
    } catch { /* An interrupted write is an unknown outcome. */ }
    return { state: "uncertain", reason: scratch ? "Scratch cleanup is unconfirmed." : unknown, at: info.mtimeMs, freeBefore: null, freeAfter: null }
  }

  async #run(thread: ThreadId, id: string): Promise<void> {
    const defer = (reason: string) => {
      this.#deferred.set(id, reason)
      if (this.#deferred.size > 256) this.#deferred.delete(this.#deferred.keys().next().value!)
    }
    const check = (held?: (mark: ThreadMarkEntry, reason: string) => void) => {
      const current = this.#deps.current(thread, held)
      if (this.#closed || current?.thread !== thread || request(current) !== id)
        throw new Protection("The Done request changed or its owner is unavailable.")
      return current
    }
    check((mark, reason) => {
      if (mark.thread === thread && request(mark) === id) defer("Last owner check · " + reason)
    })
    let folder
    try {
      folder = await this.#claim(id)
      this.#deferred.delete(id)
    } catch {
      defer("Mako couldn’t record a local claim. Check disk space and folder permissions, then refresh.")
      return
    }
    if (!folder) return
    if (this.#deps.scratch) await this.#apply(thread, check, folder, this.#deps.scratch, true)
    await this.#apply(thread, check, folder, this.#deps.inspect, false)
  }

  async #claim(id: string) {
    await mkdir(this.#root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
    if (await realpath(this.#root) !== this.#root) throw new Protection("Cleanup records moved.")
    const folder = join(this.#root, id)
    if (await this.#read(folder)) return
    await mkdir(folder, { mode: 0o700 })
    if (await realpath(folder) !== folder) throw new Protection("Cleanup records moved.")
    return folder
  }

  /** A separate local choice for an already Done Thread. Never changes status or the automatic removal setting. */
  approveScratch(thread: ThreadId, generation: string): Promise<DoneReceipt> {
    const run = this.#tail.then(async () => {
      const inspect = this.#deps.scratch
      if (!inspect || this.#closed || !Generation.test(generation)) throw new Protection("Refresh the scratch preview.")
      const item = await inspect(thread)
      const check = () => {
        const mark = this.#deps.current(thread)
        if (this.#closed || mark?.thread !== thread || mark.by === null || mark.status !== "done" || mark.statusAt === null ||
          approval(mark, item.generation) !== generation) throw new Protection("The preview changed. Review the files again.")
        return mark
      }
      const mark = check()
      if ((await this.#latest(mark))?.state === "uncertain") throw new Protection("Check the previous scratch cleanup before continuing.")
      const folder = await this.#claim("fixtures-" + generation)
      if (!folder) throw new Protection("This cleanup was already requested. Check the result before continuing.")
      // Publish before touching the fixture. Only the existing generation claim authorizes removal.
      await writeFileAtomically(this.#latestPath(check()), item.generation, { durable: true })
      return this.#apply(thread, check, folder, async () => item, true)
    })
    this.#tail = run.then(() => {}, () => {})
    return run
  }

  async #apply(thread: ThreadId, check: () => ThreadMarkEntry, folder: string, inspect: Deps["inspect"], scratch: boolean) {
    const receipt: DoneReceipt = {
      state: "kept", reason: scratch ? "Mako couldn’t verify this scratch." : unavailable,
      at: Date.now(), freeBefore: null, freeAfter: null,
    }
    try {
      const item = await inspect(thread, check())
      receipt.allocatedBytes = item.allocatedBytes
      receipt.freeBefore = await available(item.path)
      try {
        check()
        await item.retire(check)
        receipt.state = "retired"
        receipt.reason = scratch ? "Verified benchmark fixtures were removed." : "The checkout was retired. Its commits and restore record remain."
      } catch (error) {
        receipt.state = error instanceof Protection ? "kept" : "uncertain"
        receipt.reason = error instanceof Protection ? error.message : scratch ? "Scratch cleanup is unconfirmed." : unknown
      }
      receipt.freeAfter = await available(this.#deps.root)
    } catch (error) {
      if (error instanceof Protection) receipt.reason = error.message
    }
    receipt.at = Date.now()
    if (await realpath(folder) === folder)
      await writeFile(join(folder, scratch ? "scratch.json" : "result.json"), JSON.stringify(receipt), { mode: 0o600, flag: "wx", flush: true })
    return receipt
  }
}

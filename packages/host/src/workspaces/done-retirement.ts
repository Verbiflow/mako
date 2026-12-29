import { join } from "node:path"
import { z } from "zod"
import { diskFiles } from "../base/physical-files.js"
import type { DonePreview, DoneReceipt } from "../contracts/done-preview.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"

const { lstat, mkdir, realpath, readFile, statfs, writeFile } = diskFiles
const Receipt = z.lazy(() => z.object({
  state: z.enum(["kept", "retired", "uncertain"]),
  reason: z.string(),
  at: z.number(),
  freeBefore: z.number().nullable(),
  freeAfter: z.number().nullable(),
}).strict())
const Request = z.uuidv4()
const unknown = "The previous retirement may have stopped partway. Check the saved checkout before continuing."
const unavailable = "Mako couldn’t verify this checkout and its saved files."

export class Protection extends Error {}

interface Deps {
  root: string
  current(thread: ThreadId): ThreadMarkEntry | undefined
  confirm?(thread: ThreadId, request: string): Promise<(() => ThreadMarkEntry | undefined) | undefined>
  inspect(thread: ThreadId, mark?: ThreadMarkEntry): Promise<{
    path: string
    allocatedBytes: number | null
    retire(check: () => void, renew?: () => Promise<void>): Promise<void>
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
  if (mark?.status !== "done" || mark.statusAt === null || (mark.by !== "person" && mark.by !== null)) return
  return Request.safeParse(mark.doneRequest).data
}

/** A device claims each request once across profiles. An incomplete claim is evidence, never permission to retry. */
export class DoneRetirement {
  readonly #deps: Deps
  readonly #root: string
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
      this.#tail = this.#tail.then(() => this.#run(parsed.data, id, mark.by === null)).catch(() => {
        // A failed claim never authorizes a move. An unreadable answer stays uncertain.
      })
    }
    return this.#tail
  }

  async preview(threads: readonly ThreadId[]): Promise<DonePreview[]> {
    const result: DonePreview[] = []
    for (const thread of new Set(threads)) {
      const row: DonePreview = { thread, eligible: false, allocatedBytes: null, reason: unavailable }
      result.push(row)
      try {
        const id = request(this.#deps.current(thread))
        if (id) row.receipt = await this.#read(join(this.#root, id))
        const item = await this.#deps.inspect(thread)
        row.allocatedBytes = item.allocatedBytes
        row.eligible = true
        row.reason = "The checkout matches its saved commits. Scratch, installs and private outputs stay."
      } catch (error) {
        if (error instanceof Protection) row.reason = error.message
      }
    }
    return result
  }

  async #read(folder: string): Promise<DoneReceipt | undefined> {
    const info = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!info) return
    const file = join(folder, "result.json")
    try {
      if (info.isDirectory() && await realpath(file) === file && (await lstat(file)).isFile())
        return Receipt.parse(JSON.parse(await readFile(file, "utf8")))
    } catch { /* An interrupted write is an unknown outcome. */ }
    return { state: "uncertain", reason: unknown, at: info.mtimeMs, freeBefore: null, freeAfter: null }
  }

  async #run(thread: ThreadId, id: string, remote: boolean): Promise<void> {
    let confirmed: (() => ThreadMarkEntry | undefined) | undefined
    const check = () => {
      const current = remote ? confirmed?.() : this.#deps.current(thread)
      if (this.#closed || current?.thread !== thread || request(current) !== id)
        throw new Protection("The Done request changed or its owner is unavailable.")
      return current
    }
    const renew = async () => {
      confirmed = undefined
      try {
        confirmed = await this.#deps.confirm?.(thread, id)
      } catch {
        throw new Protection("The owner couldn’t confirm this Done request.")
      }
      check()
    }
    if (remote) {
      if (!this.#deps.confirm || await this.#read(join(this.#root, id))) return
      await renew()
    } else check()
    await mkdir(this.#root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
    if (await realpath(this.#root) !== this.#root) return
    const folder = join(this.#root, id)
    if (await this.#read(folder)) return
    const receipt: DoneReceipt = { state: "kept", reason: unavailable, at: Date.now(), freeBefore: null, freeAfter: null }
    let item: Awaited<ReturnType<Deps["inspect"]>> | undefined
    try {
      item = await this.#deps.inspect(thread, check())
    } catch (error) {
      if (error instanceof Protection) receipt.reason = error.message
    }
    check()
    await mkdir(folder, { mode: 0o700 })
    if (await realpath(folder) !== folder) return
    if (item) {
      receipt.freeBefore = await available(item.path)
      try {
        check()
        await item.retire(check, remote ? renew : undefined)
        receipt.state = "retired"
        receipt.reason = "The checkout was retired. Its commits and restore record remain."
      } catch (error) {
        receipt.state = error instanceof Protection ? "kept" : "uncertain"
        receipt.reason = error instanceof Protection ? error.message : unknown
      }
      receipt.freeAfter = await available(this.#deps.root)
    }
    receipt.at = Date.now()
    if (await realpath(folder) === folder)
      await writeFile(join(folder, "result.json"), JSON.stringify(receipt), { mode: 0o600, flag: "wx", flush: true })
  }
}

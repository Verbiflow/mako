import { randomUUID } from "node:crypto"
import type { Stats } from "node:fs"
import { link, lstat, mkdir, open, readFile, rename, statfs, unlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import { MAX_CHUNK, MAX_PIECES, nameKey } from "./device-transfer-manifest.js"
import { checkParents, claim, destination, existing, expectPath, statKey } from "./device-transfer-write.js"
import { SCRATCH_WINDOW, VERIFY_BYTES, checkRanges, digest, portablePath, readRange, selected, type Check, type Item, type Receive, type Slice } from "./device-transfer-scratch.js"

export type Capacity = (path: string) => Promise<{ free: number; quotaRemaining?: number; block: number }>
const RESERVE = 64 * 1024 ** 2
const allocation = (bytes: number, block: number) => Math.ceil(bytes / block) * block
const disk: Capacity = async (path) => {
  const { bavail, bsize } = await statfs(path)
  return { free: bavail * bsize, block: bsize }
}
const Resume = z.lazy(() => z.object({ name: z.uuid(), inode: z.string(), original: z.string().nullable().optional() }))
const inode = (stat: Stats) => `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
const changed = (path: string) => new Error(`Scratch destination changed at "${path}". Check it before continuing.`)
export const spaceAdvice = "Select fewer files or choose a destination with more space. A single file must fit in full beside its original, even when sent in chunks."

type Target = {
  item: Item; path: string; record: string; current?: Stats; stage: string; partial?: Stats
  recordStat?: Stats; published: boolean; matched: Set<number>; same: boolean; checked: number
  admitted: boolean; remaining: number
}

/** Files are staged beside their final names. Only a private record for this owner can reopen an unfinished inode. */
export class ScratchReceiver {
  readonly #root: string
  readonly #records: string
  readonly #options: Receive
  readonly #chunk: number
  readonly #batch: number
  readonly #capacity: Capacity
  readonly #targets = new Map<string, Target>()
  #volume = ""
  #budget = Number.MAX_SAFE_INTEGER
  #spent = 0
  #sealed = false
  #committing = false
  readonly #writers: Set<string>

  constructor(dest: string, records: string, options: Receive, writers: Set<string>, capacity: Capacity = disk, chunk = MAX_CHUNK, batch = SCRATCH_WINDOW.batch) {
    if (!Number.isSafeInteger(chunk) || chunk <= 0 || chunk > MAX_CHUNK) throw new Error("Invalid transfer chunk size.")
    this.#chunk = chunk
    this.#batch = batch
    this.#root = destination(dest)
    this.#records = records
    this.#options = options
    this.#capacity = capacity
    this.#writers = writers
    options.select.forEach(portablePath)
  }

  async exclusive<T>(run: () => Promise<T>) {
    const root = nameKey(this.#root)
    if (this.#writers.has(root)) throw new Error("Another scratch write is still active.")
    this.#writers.add(root)
    try {
      return await run()
    } finally {
      this.#writers.delete(root)
    }
  }

  async prepare(items: Item[]) {
    if (this.#targets.size) throw new Error("Finish the current scratch batch first.")
    const names = new Set<string>()
    const compare: number[] = []
    let pieces = 0
    for (const item of items) {
      portablePath(item.path)
      const key = nameKey(item.path)
      pieces += Math.max(1, Math.ceil(item.size / this.#chunk))
      if (pieces > MAX_PIECES || names.has(key) || item.kind !== "file" || !selected(item.path, this.#options.select))
        throw new Error("Choose distinct regular files within the scratch selection.")
      names.add(key)
      const path = join(this.#root, item.path)
      await checkParents(path)
      let parent = dirname(path)
      while (!await existing(parent)) parent = dirname(parent)
      if (!this.#volume) this.#volume = parent
      if ((await lstat(parent)).dev !== (await lstat(this.#volume)).dev) throw new Error("Choose files on one destination volume at a time.")
      const current = await existing(path)
      if (current && !current.isFile()) throw changed(path)
      const record = join(this.#records, digest(JSON.stringify([path, item.version, item.size])))
      await checkParents(record)
      const held = await existing(record)
      if (held && (!held.isFile() || held.size > 512)) throw changed(path)
      const saved = held && Resume.parse(JSON.parse(await readFile(record, "utf8")))
      const stage = join(dirname(path), ".mako-transfer-" + (saved?.name ?? randomUUID()))
      const partial = await existing(stage)
      // A crash after rename or link may leave only the receipt, or two names for the published inode.
      const published = !!(saved && current && inode(current) === saved.inode)
      if (published) {
        if (current?.size !== item.size || current.nlink !== (partial ? 2 : 1)
          || (partial && (!partial.isFile() || inode(partial) !== saved?.inode))) throw changed(path)
      } else if (saved) {
        if (!partial?.isFile() || inode(partial) !== saved.inode || partial.nlink !== 1 || partial.size > item.size
          || (saved.original !== undefined && saved.original !== (current ? statKey(current) : null))) throw changed(stage)
      } else if (partial) throw changed(stage)
      const same = current?.size === item.size
      this.#targets.set(item.path, {
        item, path, current, stage, partial, record, recordStat: held, published, matched: new Set(), same, checked: 0,
        admitted: false, remaining: 0,
      })
      compare.push(same ? item.size : partial?.size ?? 0)
    }
    return { compare }
  }

  async verify(ranges: Slice[], hashes: string[]) {
    if (this.#committing || this.#sealed || hashes.length !== ranges.length) throw new Error("Unexpected scratch verification.")
    checkRanges(ranges, (path) => this.#targets.get(path)?.item, VERIFY_BYTES, this.#chunk)
    for (const [i, range] of ranges.entries()) {
      const file = this.#targets.get(range.path)!
      if (file.checked !== range.offset) throw changed(file.path)
      file.checked += range.size
      if (file.same && digest(await readRange(file.path, statKey(file.current!), range)) !== hashes[i]) file.same = false
      if (!file.published && file.partial && range.offset + range.size <= file.partial.size
        && digest(await readRange(file.stage, statKey(file.partial), range)) === hashes[i]) file.matched.add(range.offset)
    }
  }

  async #space() {
    const { free, quotaRemaining = free, block } = await this.#capacity(this.#volume)
    const available = Math.max(0, Math.floor(Math.min(free, quotaRemaining)) - RESERVE)
    if (!Number.isSafeInteger(available) || !Number.isSafeInteger(block) || block <= 0) throw new Error("Cannot determine usable scratch space.")
    // The live free-space reading includes earlier writes. During preview they are still hypothetical.
    this.#budget = Math.min(this.#budget, available + (this.#options.preview ? 0 : this.#spent))
    return { left: Math.max(0, this.#budget - this.#spent), block }
  }

  /** Admission is per file, in manifest order. Skipping one never spends the budget for its siblings. */
  async estimate(budget = Number.MAX_SAFE_INTEGER, spent = 0) {
    if (this.#sealed) throw new Error("Scratch batch was already planned.")
    this.#budget = budget
    this.#spent = spent
    const { left, block } = await this.#space()
    let planned = 0
    const files = []
    for (const file of this.#targets.values()) {
      const { item, matched, current } = file
      if (file.same && file.checked !== item.size) throw changed(file.path)
      if (!file.same && file.published) throw changed(file.path)
      if (!file.same && current && !this.#options.overwrite)
        throw new Error(`"${item.path}" differs. Choose a new destination or explicitly allow overwrite.`)
      let verified = 0
      for (const offset of matched) verified += Math.min(this.#chunk, item.size - offset)
      if (file.same) verified = item.size
      file.remaining = item.size - verified
      const required = allocation(file.remaining, block)
      file.admitted = planned + required <= left
      if (file.admitted) planned += required
      files.push({ required, verified, fit: file.admitted, reuse: file.same ? [-1] : [...matched] })
    }
    this.#sealed = true
    return { available: this.#budget, spent: this.#options.preview ? spent + planned : spent, reserve: RESERVE, files }
  }

  async stage(ranges: Slice[], hashes: string[], data: string[], check: Check) {
    if (this.#committing || this.#options.preview || !this.#sealed || data.length !== ranges.length || hashes.length !== ranges.length)
      throw new Error("Unexpected scratch data.")
    checkRanges(ranges, (path) => this.#targets.get(path)?.item, this.#batch, this.#chunk)
    const skipped = new Set<string>()
    let verified = 0
    for (const [i, range] of ranges.entries()) {
      const file = this.#targets.get(range.path)!
      if (skipped.has(range.path)) continue
      if (!file.admitted || file.same || file.matched.has(range.offset) || data[i]!.length !== 4 * Math.ceil(range.size / 3)) throw changed(file.path)
      const bytes = Buffer.from(data[i]!, "base64")
      if (bytes.length !== range.size || digest(bytes) !== hashes[i]) throw new Error("Damaged scratch chunk. Resume this selection.")
      await check()
      const { left, block } = await this.#space()
      const required = allocation(file.remaining, block)
      try {
        if (left >= required) {
          await this.#write(file, range, bytes, hashes[i]!)
          verified += bytes.length
          file.remaining -= bytes.length
          this.#spent += required - allocation(file.remaining, block)
          continue
        }
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || (error.code !== "ENOSPC" && error.code !== "EDQUOT")) throw error
      }
      file.admitted = false
      skipped.add(range.path)
    }
    return { skipped: [...skipped], verified, available: this.#budget, spent: this.#spent }
  }

  async #write(file: Target, range: Slice, bytes: Buffer, hash: string) {
    await expectPath(file.path, file.current)
    await expectPath(file.stage, file.partial)
    if (!file.partial) {
      await mkdir(dirname(file.path), { recursive: true, mode: 0o700 })
      await checkParents(file.stage)
      await checkParents(file.record)
      await mkdir(this.#records, { recursive: true, mode: 0o700 })
    }
    const handle = await open(file.stage, file.partial ? "r+" : "wx+", 0o600)
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.nlink !== 1 || (file.partial && statKey(before) !== statKey(file.partial))) throw changed(file.stage)
      if (!file.partial) {
        const name = basename(file.stage).slice(".mako-transfer-".length)
        const original = file.current ? statKey(file.current) : null
        await writeFile(file.record, JSON.stringify({ name, inode: inode(before), original }), { flag: "wx", mode: 0o600 })
        file.recordStat = await lstat(file.record)
      }
      for (let at = 0; at < bytes.length;) {
        const { bytesWritten } = await handle.write(bytes, at, bytes.length - at, range.offset + at)
        if (!bytesWritten) throw new Error("Short scratch write.")
        at += bytesWritten
      }
      file.partial = await handle.stat()
      if (digest(await readRange(file.stage, statKey(file.partial), range)) !== hash) throw changed(file.stage)
      file.matched.add(range.offset)
    } finally {
      await handle.close()
    }
  }

  commit(check: Check) {
    const files = [...this.#targets.values()].filter((file) => file.admitted)
    if (this.#writers.has(nameKey(this.#root)) || this.#committing || !this.#sealed || this.#options.preview || !files.length) throw new Error("No scratch files ready to publish.")
    for (const file of files) {
      if (!file.same && (file.partial?.size !== file.item.size || file.matched.size !== Math.max(1, Math.ceil(file.item.size / this.#chunk))))
        throw new Error("Incomplete scratch transfer. Resume this selection.")
    }
    this.#committing = true
    return {
      content: { dest: this.#root, items: files.map((file) => file.item), overwrite: this.#options.overwrite },
      write: () => this.exclusive(async () => {
        let written = 0
        let bytes = 0
        for (const file of files) {
          await check()
          if (file.partial) await expectPath(file.stage, file.partial)
          if (file.recordStat) await expectPath(file.record, file.recordStat)
          await expectPath(file.path, file.current)
          if (file.same) {
            // Verification above proved the final bytes. Never replay the already successful publication.
            if (file.published) {
              if (file.partial) await unlink(file.stage)
              await expectPath(file.record, file.recordStat)
              await unlink(file.record)
            }
            continue
          }
          if (file.current) await rename(file.stage, file.path)
          else {
            await claim(link, file.stage, file.path)
            await unlink(file.stage)
          }
          await expectPath(file.record, file.recordStat)
          await unlink(file.record)
          written++
          bytes += file.item.size
        }
        return { files: written, bytes, removed: 0 }
      }),
    }
  }
}

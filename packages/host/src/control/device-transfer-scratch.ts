import { createHash } from "node:crypto"
import { lstat, open, readdir } from "node:fs/promises"
import { join } from "node:path"
import { ScratchItem, ScratchSelection } from "@mako/control/control"
import { DEVICE_TRANSFER_BATCH_BYTES } from "@mako/protocol/device-control"
import { z } from "zod"
import { checkName, MAX_CHUNK, MAX_ENTRIES, nameKey, PIECE_HASH } from "./device-transfer-manifest.js"
import { checkParents, statKey } from "./device-transfer-write.js"

export const SCRATCH_WINDOW = { chunk: MAX_CHUNK, batch: DEVICE_TRANSFER_BATCH_BYTES }
export type Item = z.infer<typeof ScratchItem>
export type Check = () => Promise<void>
export const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
export const ScanOptions = z.lazy(() => z.object({
  revision: z.string().regex(PIECE_HASH).optional(), select: ScratchSelection.optional(), cursor: z.number().int().nonnegative().optional(),
}).strict())
export const ReceiveOptions = z.object({ select: ScratchSelection, preview: z.boolean(), overwrite: z.boolean() }).strict()
export type Receive = z.infer<typeof ReceiveOptions>
const Index = z.number().int().nonnegative()
export const RangeSchema = z.lazy(() => z.object({ path: z.string().min(1).max(4096), offset: Index, size: Index.max(MAX_CHUNK) }).strict())
export type Slice = z.infer<typeof RangeSchema>
export const Ranges = z.lazy(() => z.array(RangeSchema).min(1).max(256))
export const Hashes = z.lazy(() => z.array(z.string().regex(PIECE_HASH)).min(1).max(256))
export const Payloads = z.lazy(() => z.array(z.string()).max(256))
export const Batch = z.lazy(() => z.array(ScratchItem).min(1).max(256))

export function portablePath(path: string) {
  for (const part of path.split("/")) {
    checkName(part)
    if (nameKey(part).startsWith(".MAKO-TRANSFER-")) throw new Error("An unfinished transfer cannot be selected.")
  }
}

export function selected(path: string, select: string[]) {
  return select.some((prefix) => path === prefix || path.startsWith(prefix + "/"))
}

/** Hash-only requests stream one piece at a time. A larger window avoids a round trip for every 8 MiB already present. */
export const VERIFY_BYTES = 128 * 1024 ** 2

export function checkRanges(ranges: Slice[], lookup: (path: string) => Item | undefined, limit = DEVICE_TRANSFER_BATCH_BYTES, chunk = MAX_CHUNK) {
  let bytes = 0
  for (const { path, offset, size } of ranges) {
    const file = lookup(path)
    bytes += size
    if (!file || file.kind !== "file" || offset % chunk || size !== Math.min(chunk, file.size - offset)
      || (!size && file.size) || bytes > limit) throw new Error("Invalid scratch range.")
  }
}

export async function readRange(path: string, key: string, range: Slice) {
  await checkParents(path)
  const changed = () => new Error(`File changed during transfer at "${range.path}". List the folder again.`)
  const info = await lstat(path)
  if (!info.isFile() || statKey(info) !== key) throw changed()
  const handle = await open(path, "r")
  try {
    if (statKey(await handle.stat()) !== key) throw changed()
    const data = Buffer.allocUnsafe(range.size)
    for (let at = 0; at < data.length;) {
      const { bytesRead } = await handle.read(data, at, data.length - at, range.offset + at)
      if (!bytesRead) throw changed()
      at += bytesRead
    }
    if (statKey(await handle.stat()) !== key) throw changed()
    return data
  } finally {
    await handle.close()
  }
}

/** Listing grants no content access. A copy pins the listing and authorizes just its selection. */
export class ScratchSource {
  readonly #root: string
  readonly #entries: Item[] = []
  readonly #files = new Map<string, { item: Item; key: string }>()
  #bytes = 0
  #revision = ""
  #rootKey = ""

  readonly #window: typeof SCRATCH_WINDOW

  constructor(root: string, window = SCRATCH_WINDOW) {
    this.#window = window
    this.#root = root
  }

  async scan(options: z.infer<typeof ScanOptions>, check: Check) {
    const { select, revision, cursor = 0 } = options
    if ((select || cursor) && !revision) throw new Error("List the scratch folder first.")
    select?.forEach(portablePath)
    const hash = createHash("sha256")
    const found = new Set<string>()
    let count = 0
    let chars = 0
    const visit = async (folder: string, prefix: string) => {
      await checkParents(folder)
      const parent = await lstat(folder)
      if (!parent.isDirectory()) throw new Error("Choose a scratch folder without linked parents.")
      if (!prefix) {
        this.#rootKey = statKey(parent)
        hash.update(this.#rootKey)
      }
      const names = (await readdir(folder)).sort()
      for (const name of names) {
        if (++count > MAX_ENTRIES || (chars += prefix.length + name.length) > 16 * 1024 ** 2)
          throw new Error("List a smaller subfolder to keep the scratch manifest bounded.")
        if (count % 128 === 1) await check()
        const path = prefix + name
        const absolute = join(folder, name)
        const info = await lstat(absolute)
        const key = statKey(info)
        const kind = nameKey(name).startsWith(".MAKO-TRANSFER-") ? "unsupported" : info.isDirectory() ? "dir" : info.isFile() ? "file" : "unsupported"
        const item: Item = { path, kind, size: kind === "file" ? info.size : 0, version: digest(key) }
        hash.update(JSON.stringify(item))
        if (!select || selected(path, select)) {
          if (select) {
            portablePath(path)
            if (kind === "unsupported") throw new Error(`"${path}" is a link or special file. Select regular files instead.`)
            if (select.includes(path)) found.add(path)
            if (kind === "file") this.#files.set(path, { item, key })
          }
          this.#entries.push(item)
          this.#bytes += item.size
        }
        if (kind === "dir") await visit(absolute, path + "/")
      }
      if (statKey(await lstat(folder)) !== statKey(parent)) throw new Error("The folder changed. List it again.")
    }
    await visit(this.#root, "")
    this.#revision = hash.digest("hex")
    if (revision && revision !== this.#revision) throw new Error("The scratch manifest changed. List the folder again.")
    if (select?.some((path) => !found.has(path)) || !Number.isSafeInteger(this.#bytes)) throw new Error("Choose paths from the current scratch manifest.")
    await check()
    return this.page(cursor)
  }

  async checkRoot() {
    await checkParents(this.#root)
    if (statKey(await lstat(this.#root)) !== this.#rootKey) throw new Error("The scratch folder changed. List it again.")
  }

  page(cursor: number) {
    if (cursor > this.#entries.length) throw new Error("Invalid scratch cursor.")
    const entries = this.#entries.slice(cursor, cursor + 256)
    const next = cursor + entries.length
    return { entries, bytes: this.#bytes, count: this.#entries.length, revision: this.#revision, ...(next < this.#entries.length && { next }) }
  }

  async confirm(paths: string[]) {
    for (const path of paths) {
      const file = this.#files.get(path)
      if (!file) throw new Error("The file was outside the scratch selection.")
      const absolute = join(this.#root, path)
      await checkParents(absolute)
      if (statKey(await lstat(absolute)) !== file.key) throw new Error("The scratch source changed. List it again.")
    }
  }

  async read(ranges: Slice[], hashesOnly: boolean, check: Check) {
    checkRanges(ranges, (path) => this.#files.get(path)?.item, hashesOnly ? VERIFY_BYTES : this.#window.batch, this.#window.chunk)
    const hashes: string[] = []
    const data: string[] = []
    for (const range of ranges) {
      const bytes = await readRange(join(this.#root, range.path), this.#files.get(range.path)!.key, range)
      hashes.push(digest(bytes))
      if (!hashesOnly) data.push(bytes.toString("base64"))
    }
    await check()
    return { hashes, data }
  }
}

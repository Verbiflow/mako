import { createHash } from "node:crypto"
import { posix } from "node:path"
import { z } from "zod"

export const MIN_CHUNK = 256 * 1024
export const MAX_CHUNK = 4 * 1024 * 1024
export const MANIFEST_PAGE = 4_000
export const MAX_ENTRIES = 500_000
const PAGE_CHARS = 2 * 1024 * 1024
export const MAX_PIECES = 1_000_000
const EMPTY = createHash("sha256").digest("hex")
export const PIECE_HASH = /^[0-9a-f]{64}$/
export type Piece = [hash: string, size: number]

const Mode = z.lazy(() => z.number().int().min(0).max(0o7777))
const Path = z.lazy(() => z.string().max(4096))
export const EntrySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dir"), path: Path, mode: Mode }).strict(),
  z.object({
    kind: z.literal("file"), path: Path, mode: Mode, mtime: z.number().min(-8.64e15).max(8.64e15),
    size: z.number().int().min(0),
    pieces: z.array(z.tuple([z.string().regex(PIECE_HASH), z.number().int().min(0).max(MAX_CHUNK)])).min(1).max(Math.floor(PAGE_CHARS / 64)),
  }).strict(),
  z.object({ kind: z.literal("link"), path: Path, target: z.string().min(1).max(4096) }).strict(),
]))
export type Entry = z.infer<typeof EntrySchema>
export const EntriesSchema = z.lazy(() => z.array(EntrySchema).max(MANIFEST_PAGE))

/** Refuse aliases before a tree leaves a case-sensitive disk. Windows reserves device names even with extensions. */
export const nameKey = (name: string) => name.normalize("NFC").toUpperCase().normalize("NFC")

export function checkName(name: string): void {
  const stem = name.split(".", 1)[0]!.trimEnd()
  if (!name || /[. ]$|[<>:"/\\|?*]|[\uD800-\uDFFF]/u.test(name) || [...name].some((ch) => ch.charCodeAt(0) < 32)
    || Buffer.byteLength(name) > 255 || /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(stem)) {
    throw new Error(`Rename "${name}" to a portable file name before transferring it.`)
  }
}

export function parentOf(path: string): string {
  const parent = posix.dirname(path)
  return parent === "." ? "" : parent
}

/** A receiver builds this index across pages. Keep the order and spelling intact for the operation digest. */
export class TransferTree {
  readonly entries: Entry[] = []
  readonly #names = new Map<string, Entry>()
  readonly #sizes = new Map<string, number>()
  #pieces = 0
  #bytes = 0

  add(entries: readonly Entry[], page: boolean): Set<string> {
    if (this.entries.length + entries.length > MAX_ENTRIES || (page && entries.length > MANIFEST_PAGE)) throw new Error("Too many transfer entries.")
    const needed = new Set<string>()
    let chars = 0
    for (const raw of entries) {
      const entry = EntrySchema.parse(raw)
      const size = JSON.stringify(entry).length
      chars += size
      if ((page ? chars : size) > PAGE_CHARS) throw new Error("Transfer entry or page too large.")
      if (entry.path === "") {
        if (entry.kind !== "file" || this.entries.length) throw new Error("Expected a single file at the destination.")
      } else {
        if (this.#names.has("")) throw new Error("A single file cannot have children.")
        for (const name of entry.path.split("/")) checkName(name)
      }
      const key = nameKey(entry.path)
      if (this.#names.has(key)) throw new Error(`Two transfer entries name "${entry.path}".`)
      this.#names.set(key, entry)
      this.entries.push(entry)
      if (entry.kind !== "file") continue
      this.#pieces += entry.pieces.length
      this.#bytes += entry.size
      if (this.#pieces > MAX_PIECES || !Number.isSafeInteger(this.#bytes)) throw new Error("Transfer too large.")
      let sum = 0
      for (const [i, [hash, length]] of entry.pieces.entries()) {
        const previous = this.#sizes.get(hash)
        if ((previous !== undefined && previous !== length) || (length === 0) !== (hash === EMPTY)
          || (length === 0 && entry.pieces.length !== 1) || (i < entry.pieces.length - 1 && length < MIN_CHUNK)) {
          throw new Error(`Invalid piece size in "${entry.path}".`)
        }
        if (previous === undefined) needed.add(hash)
        this.#sizes.set(hash, length)
        sum += length
      }
      if (sum !== entry.size) throw new Error(`Pieces do not match the file size of "${entry.path}".`)
    }
    return needed
  }

  /** Every ancestor must be an explicit directory. A link may refer forward, but cannot traverse another link. */
  validate(): void {
    for (const entry of this.entries) {
      const parent = parentOf(entry.path)
      if (parent && this.get(parent)?.kind !== "dir") throw new Error(`Missing transfer directory "${parent}".`)
      if (entry.kind === "link") this.linkType(entry)
    }
  }

  get(path: string): Entry | undefined {
    const entry = this.#names.get(nameKey(path))
    return entry?.path === path ? entry : undefined
  }

  linkType(link: Extract<Entry, { kind: "link" }>): "dir" | "file" {
    let path = parentOf(link.path)
    for (const part of link.target.split("/")) {
      if (path && this.get(path)?.kind !== "dir") throw new Error(`Unsafe link target for "${link.path}".`)
      if (part === ".") continue
      if (part === "..") {
        if (!path) throw new Error(`Link "${link.path}" leaves the destination.`)
        path = parentOf(path)
      } else {
        checkName(part)
        path = path ? `${path}/${part}` : part
      }
    }
    if (!path) return "dir"
    const target = this.get(path)
    if (!target || target.kind === "link") throw new Error(`Link "${link.path}" must point to a transferred file or directory.`)
    return target.kind
  }
}

export type ManifestPage = { entries: Entry[]; next?: number }

/** Never split a file's piece list across pages. */
export function pageOf(entries: readonly Entry[], cursor: number): ManifestPage {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > entries.length) throw new Error("Invalid transfer cursor.")
  const page: Entry[] = []
  let chars = 0
  let at = cursor
  while (at < entries.length && page.length < MANIFEST_PAGE) {
    const entry = entries[at]!
    const size = JSON.stringify(entry).length
    if (size > PAGE_CHARS) throw new Error(`Transfer entry too large for one page: ${entry.path}`)
    if (chars + size > PAGE_CHARS) break
    page.push(entry)
    chars += size
    at += 1
  }
  return { entries: page, ...(at < entries.length && { next: at }) }
}

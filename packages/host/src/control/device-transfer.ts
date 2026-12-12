import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { chmod, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, sep } from "node:path"
import { z } from "zod"

/*
 * Files and folders between devices, by content (`control.device(name).pull` and `.push`). A file is cut where its
 * content says (content-defined chunking, a gear hash: pieces of 256 KiB to 4 MiB, about 1 MiB on average), each piece
 * named by its SHA-256, so an edit in the middle of a large file changes a piece or two, never the rest. A tree is the
 * list of its files and their pieces (a manifest). Only pieces the receiver can't find already cross: in its store of
 * pieces (`TransferStore`, kept between transfers up to `STORE_BYTES`) or in what the destination already holds. So a
 * folder sent again crosses as its manifest alone, one changed crosses as its changes, and a transfer cut short goes on
 * from the pieces it had taken. Files are written whole beside the destination and renamed over it.
 */

const MIN_CHUNK = 256 * 1024
const MAX_CHUNK = 4 * 1024 * 1024
/** About 1 MiB between cuts: a cut where the hash's top 20 bits are zero. */
const CUT_MASK = 0xfffff000
/** How much of a file is read at once while it's cut. */
const READ_BYTES = 8 * 1024 * 1024
/** The most entries one page of a manifest carries. */
export const MANIFEST_PAGE = 4_000
/** The most entries one tree may have. */
const MAX_ENTRIES = 500_000
/** The pieces kept between transfers, oldest used dropped first past this. */
const STORE_BYTES = 4 * 1024 ** 3
/** A manifest or a transfer under way is forgotten after this long unused. */
const KEPT_MS = 30 * 60_000

/** The gear table: one fixed pseudo-random word per byte value, so both ends cut the same content in the same places. */
const GEAR = (() => {
  const table = new Uint32Array(256)
  let x = 0x9e3779b9
  for (let i = 0; i < 256; i += 1) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    table[i] = x >>> 0
  }
  return table
})()

/** A piece of a file: its SHA-256 (hex) and its size. */
export type Piece = [hash: string, size: number]

export const EntrySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dir"), path: z.string(), mode: z.number().int() }).strict(),
  z.object({ kind: z.literal("file"), path: z.string(), mode: z.number().int(), mtime: z.number(), size: z.number().int().min(0), pieces: z.array(z.tuple([z.string().regex(/^[0-9a-f]{64}$/), z.number().int().min(0)])) }).strict(),
  z.object({ kind: z.literal("link"), path: z.string(), target: z.string().max(4096) }).strict(),
]))
export type Entry = z.infer<typeof EntrySchema>

/** Cuts one file into pieces, reading it once. */
export async function cutFile(path: string): Promise<Piece[]> {
  const handle = await open(path, "r")
  try {
    const pieces: Piece[] = []
    const buffer = Buffer.allocUnsafe(READ_BYTES)
    let hash = createHash("sha256")
    let length = 0
    let gear = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, null)
      if (bytesRead === 0) break
      let start = 0
      for (let i = 0; i < bytesRead; i += 1) {
        gear = ((gear << 1) + GEAR[buffer[i]!]!) >>> 0
        length += 1
        if ((length >= MIN_CHUNK && (gear & CUT_MASK) === 0) || length >= MAX_CHUNK) {
          hash.update(buffer.subarray(start, i + 1))
          pieces.push([hash.digest("hex"), length])
          hash = createHash("sha256")
          start = i + 1
          length = 0
          gear = 0
        }
      }
      if (start < bytesRead) hash.update(buffer.subarray(start, bytesRead))
    }
    if (length > 0 || pieces.length === 0) pieces.push([hash.digest("hex"), length])
    return pieces
  } finally {
    await handle.close()
  }
}

/**
 * Where a piece is on this side, beside the store: a file's bytes at an offset, as a manifest of it read them, and
 * what said that file was unchanged then.
 */
type Located = { path: string; offset: number; size: number; key: string }

const statKey = (info: { dev: number; ino: number; size: number; mtimeMs: number }) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`

/**
 * A file's pieces, kept by what says it's unchanged (device, inode, size and modification time), so a tree read again
 * cuts only what changed since.
 */
class CutCache {
  readonly #kept = new Map<string, { key: string; pieces: Piece[] }>()

  async pieces(path: string, info: { dev: number; ino: number; size: number; mtimeMs: number }): Promise<Piece[]> {
    const key = statKey(info)
    const kept = this.#kept.get(path)
    if (kept?.key === key) return kept.pieces
    const pieces = await cutFile(path)
    if (this.#kept.size > 200_000) this.#kept.clear()
    this.#kept.set(path, { key, pieces })
    return pieces
  }
}

/** A tree's manifest as read on this side, and where each of its pieces is. */
export type Manifest = { id: string; root: string; single: boolean; entries: Entry[]; bytes: number; at: number }

const posix = (path: string) => sep === "/" ? path : path.split(sep).join("/")

/** The pieces this side holds between transfers, by hash, and where else each piece it read lies. */
export class TransferStore {
  readonly #root: string
  readonly #cuts = new CutCache()
  readonly #located = new Map<string, Located>()
  readonly #manifests = new Map<string, Manifest>()
  readonly #plans = new Map<string, Plan>()
  #trimming: Promise<void> | undefined

  constructor(root: string) {
    this.#root = root
  }

  #piecePath(hash: string): string {
    return join(this.#root, "pieces", hash.slice(0, 2), hash)
  }

  /** Reads a tree (or one file) into a manifest, kept by its ID for paging and for its pieces' reads. */
  async manifest(root: string, exclude: readonly string[] = []): Promise<Manifest> {
    this.#forgetOld()
    const info = await lstat(root)
    const entries: Entry[] = []
    let bytes = 0
    const skip = new Set(exclude)
    const visit = async (path: string, rel: string) => {
      if (entries.length >= MAX_ENTRIES) throw new Error(`${root} holds more than ${MAX_ENTRIES} entries; exclude some (exclude: ["node_modules"]) or send part of it.`)
      const at = await lstat(path)
      if (at.isSymbolicLink()) return void entries.push({ kind: "link", path: rel, target: await readlink(path) })
      if (at.isDirectory()) {
        if (rel) entries.push({ kind: "dir", path: rel, mode: at.mode & 0o7777 })
        const names = (await readdir(path)).sort()
        for (const name of names) if (!skip.has(name)) await visit(join(path, name), rel ? `${rel}/${name}` : name)
        return
      }
      if (!at.isFile()) return
      const pieces = await this.#cuts.pieces(path, at)
      let offset = 0
      const key = statKey(at)
      for (const [hash, size] of pieces) {
        this.#located.set(hash, { path, offset, size, key })
        offset += size
      }
      bytes += at.size
      entries.push({ kind: "file", path: rel, mode: at.mode & 0o7777, mtime: at.mtimeMs, size: at.size, pieces })
    }
    if (info.isDirectory()) await visit(root, "")
    else if (info.isFile() || info.isSymbolicLink()) await visit(root, "")
    else throw new Error(`${root} is neither a file nor a folder.`)
    const manifest: Manifest = { id: randomUUID(), root, single: !info.isDirectory(), entries: entries.map((entry) => ({ ...entry, path: posix(entry.path) })), bytes, at: Date.now() }
    this.#manifests.set(manifest.id, manifest)
    return manifest
  }

  /** One page of a kept manifest. */
  page(id: string, cursor: number): ManifestPage {
    const manifest = this.#manifests.get(id)
    if (!manifest) throw new Error("That manifest was forgotten: read it again.")
    manifest.at = Date.now()
    return pageOf(manifest.entries, cursor)
  }

  /**
   * Whether this side has a piece: in its store, or in a file a manifest read that hasn't changed since (its device,
   * inode, size and time the same). Its bytes are checked against its hash when they're read.
   */
  async has(hash: string): Promise<boolean> {
    if (await stat(this.#piecePath(hash)).then(() => true, () => false)) return true
    const located = this.#located.get(hash)
    if (!located) return false
    const info = await stat(located.path).catch(() => undefined)
    if (info && statKey(info) === located.key) return true
    this.#located.delete(hash)
    return false
  }

  /** A piece's bytes, from the store or from where a manifest found it (checked against its hash), or undefined. */
  async read(hash: string): Promise<Buffer | undefined> {
    const stored = await readFile(this.#piecePath(hash)).catch(() => undefined)
    if (stored) return stored
    const located = this.#located.get(hash)
    if (!located) return undefined
    const handle = await open(located.path, "r").catch(() => undefined)
    if (!handle) return undefined
    try {
      const bytes = Buffer.allocUnsafe(located.size)
      const { bytesRead } = await handle.read(bytes, 0, located.size, located.offset)
      if (bytesRead !== located.size || createHash("sha256").update(bytes).digest("hex") !== hash) {
        this.#located.delete(hash)
        return undefined
      }
      return bytes
    } finally {
      await handle.close()
    }
  }

  /** Keeps a piece taken from the other side, checked against its hash. */
  async put(hash: string, bytes: Buffer): Promise<void> {
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error(`A piece arrived damaged (${hash.slice(0, 12)}): send it again.`)
    const path = this.#piecePath(hash)
    await mkdir(dirname(path), { recursive: true })
    const part = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.part`
    await writeFile(part, bytes)
    await rename(part, path)
  }

  /**
   * A transfer into `dest` on this side: its entries arrive a page at a time, each answered with the pieces this side
   * lacks; `commit` writes it. What `dest` holds now is read first, so its unchanged pieces never cross.
   */
  async plan(dest: string, options: { replace: boolean }): Promise<string> {
    this.#forgetOld()
    const exists = await lstat(dest).catch(() => undefined)
    // What's there already: its pieces are found where they lie, and they needn't cross.
    if (exists && (exists.isDirectory() || exists.isFile())) await this.manifest(dest).catch(() => undefined)
    const id = randomUUID()
    this.#plans.set(id, { dest, replace: options.replace, entries: [], at: Date.now() })
    return id
  }

  async planEntries(id: string, entries: readonly Entry[]): Promise<string[]> {
    const plan = this.#plan(id)
    plan.entries.push(...entries)
    const missing = new Set<string>()
    for (const entry of entries) if (entry.kind === "file") for (const [hash] of entry.pieces) if (!missing.has(hash) && !(await this.has(hash))) missing.add(hash)
    return [...missing]
  }

  async commit(id: string): Promise<{ files: number; bytes: number; removed: number }> {
    return this.takePlan(id).write()
  }

  /** Detach the plan before hashing it. Late pages cannot change the bytes a keyed commit will write. */
  takePlan(id: string) {
    const { dest, entries, replace } = this.#plan(id)
    this.#plans.delete(id)
    return {
      content: { dest, entries, replace },
      write: async () => {
        const written = await this.assemble(dest, entries, replace)
        this.trimSoon()
        return written
      },
    }
  }

  #plan(id: string): Plan {
    const plan = this.#plans.get(id)
    if (!plan) throw new Error("That transfer was forgotten here: send it again (its pieces already here won't cross again).")
    plan.at = Date.now()
    return plan
  }

  /**
   * Writes `entries` at `dest` from the pieces this side holds: a single file's one entry is `dest` itself, a tree's
   * are under it. Each file is written beside its place and renamed over it; with `replace`, what `dest` holds that the
   * entries don't name is removed.
   */
  async assemble(dest: string, entries: readonly Entry[], replace: boolean): Promise<{ files: number; bytes: number; removed: number }> {
    const single = entries.length === 1 && entries[0]!.path === ""
    let files = 0
    let bytes = 0
    if (!single) await mkdir(dest, { recursive: true })
    const place = (path: string) => single ? dest : join(dest, ...path.split("/"))
    for (const entry of entries) {
      const at = place(entry.path)
      if (!single && relative(dest, at).startsWith("..")) throw new Error(`${entry.path} is outside the destination.`)
      if (entry.kind === "dir") {
        await mkdir(at, { recursive: true })
        await chmod(at, entry.mode).catch(() => undefined)
        continue
      }
      await mkdir(dirname(at), { recursive: true })
      if (entry.kind === "link") {
        await rm(at, { force: true, recursive: false }).catch(() => undefined)
        await symlink(entry.target, at)
        continue
      }
      const current = await stat(at).catch(() => undefined)
      if (current?.isFile() && current.size === entry.size && await this.#same(at, current, entry.pieces)) continue
      const part = join(dirname(at), `.${basename(at)}.mako-${randomUUID().slice(0, 8)}.part`)
      const handle = await open(part, constants.O_CREAT | constants.O_WRONLY | constants.O_TRUNC, entry.mode)
      try {
        for (const [hash] of entry.pieces) {
          const piece = await this.read(hash)
          if (!piece) throw new Error(`A piece of ${entry.path} is missing here (${hash.slice(0, 12)}): send it again.`)
          await handle.write(piece)
        }
      } catch (error) {
        await handle.close()
        await rm(part, { force: true })
        throw error
      }
      await handle.close()
      await chmod(part, entry.mode).catch(() => undefined)
      await utimes(part, new Date(), new Date(entry.mtime)).catch(() => undefined)
      await rename(part, at)
      files += 1
      bytes += entry.size
    }
    let removed = 0
    if (replace && !single) {
      const named = new Set(entries.map((entry) => entry.path))
      const sweep = async (path: string, rel: string) => {
        for (const name of await namesIn(path)) {
          const childRel = rel ? `${rel}/${name}` : name
          const child = join(path, name)
          if (!named.has(childRel)) {
            await rm(child, { recursive: true, force: true })
            removed += 1
          } else if ((await lstat(child)).isDirectory()) await sweep(child, childRel)
        }
      }
      await sweep(dest, "")
    }
    return { files, bytes, removed }
  }

  /** Whether a file already holds exactly these pieces: its cut kept from a read of it, or cut again. */
  async #same(path: string, info: { dev: number; ino: number; size: number; mtimeMs: number }, pieces: readonly Piece[]): Promise<boolean> {
    const now = await this.#cuts.pieces(path, info).catch(() => undefined)
    return !!now && now.length === pieces.length && now.every(([hash], i) => hash === pieces[i]![0])
  }

  /** Drops the pieces used longest ago past `STORE_BYTES`, in the background. */
  trimSoon(): void {
    if (this.#trimming) return
    this.#trimming = this.#trim().catch(() => undefined).finally(() => {
      this.#trimming = undefined
    })
  }

  async #trim(): Promise<void> {
    const pieces: Array<{ path: string; size: number; at: number }> = []
    const root = join(this.#root, "pieces")
    for (const folder of await namesIn(root)) {
      for (const name of await namesIn(join(root, folder))) {
        const path = join(root, folder, name)
        const info = await stat(path).catch(() => undefined)
        if (info) pieces.push({ path, size: info.size, at: info.atimeMs > info.mtimeMs ? info.atimeMs : info.mtimeMs })
      }
    }
    let total = pieces.reduce((sum, piece) => sum + piece.size, 0)
    for (const piece of pieces.sort((a, b) => a.at - b.at)) {
      if (total <= STORE_BYTES) break
      await rm(piece.path, { force: true })
      total -= piece.size
    }
  }

  #forgetOld(): void {
    const now = Date.now()
    for (const [id, manifest] of this.#manifests) if (now - manifest.at > KEPT_MS) this.#manifests.delete(id)
    for (const [id, plan] of this.#plans) if (now - plan.at > KEPT_MS) this.#plans.delete(id)
  }
}

type Plan = { dest: string; replace: boolean; entries: Entry[]; at: number }

/** A folder's names, none when it's gone or isn't a folder. */
async function namesIn(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch {
    // Gone, or a file: nothing in it to walk.
    return []
  }
}

/** The most JSON one page of entries is: a page is cut at this or `MANIFEST_PAGE` entries, whichever comes first. */
const PAGE_CHARS = 2 * 1024 * 1024

/** One page of a manifest: its entries, and where the next page starts when there is one. */
export type ManifestPage = { entries: Entry[]; next?: number }

/** The entries from `cursor` that fit one page, and where the next page starts. */
export function pageOf(entries: readonly Entry[], cursor: number): ManifestPage {
  const page: Entry[] = []
  let chars = 0
  let at = cursor
  while (at < entries.length && page.length < MANIFEST_PAGE) {
    const entry = entries[at]!
    const size = JSON.stringify(entry).length
    if (page.length && chars + size > PAGE_CHARS) break
    page.push(entry)
    chars += size
    at += 1
  }
  return { entries: page, ...(at < entries.length && { next: at }) }
}

/** Entries cross as JSON: a manifest's page is read back by its schema. */
export const EntriesSchema = z.lazy(() => z.array(EntrySchema).max(MANIFEST_PAGE))

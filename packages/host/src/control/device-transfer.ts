import { ScratchReceiver, type Capacity } from "./device-transfer-receive.js"
import { digest, SCRATCH_WINDOW, ScratchSource, type Check, type Receive } from "./device-transfer-scratch.js"
import { createHash, randomUUID } from "node:crypto"
import type { Stats } from "node:fs"
import { dirname, join } from "node:path"
import { MAX_CHUNK, MAX_ENTRIES, MAX_PIECES, MIN_CHUNK, TransferTree, pageOf, type Entry, type ManifestPage, type Piece } from "./device-transfer-manifest.js"
import { checkParents, destination, existing, portable, statKey, writeTransfer } from "./device-transfer-write.js"
import { mapLimit } from "@mako/protocol/map-limit"
import { diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, mkdir, open, readdir, readlink, rename, rm, stat, writeFile } = diskFiles
export { EntriesSchema, EntrySchema, MANIFEST_PAGE, pageOf, type Entry, type ManifestPage, type Piece } from "./device-transfer-manifest.js"

/*
 * Files and folders between devices, by content (`control.device(name).pull` and `.push`). A file is cut where its
 * content says (content-defined chunking, a gear hash: pieces of 256 KiB to 4 MiB, about 1 MiB on average), each piece
 * named by its SHA-256, so an edit in the middle of a large file changes a piece or two, never the rest. A tree is the
 * list of its files and their pieces (a manifest). Only pieces the receiver can't find already cross: in its store of
 * pieces (`TransferStore`, kept between transfers up to `STORE_BYTES`) or in what the destination already holds. So a
 * folder sent again crosses as its manifest alone, one changed crosses as its changes, and a transfer cut short goes on
 * from the pieces it had taken. Files are written whole beside the destination and renamed over it.
 */

/** About 1 MiB between cuts: a cut where the hash's top 20 bits are zero. */
const CUT_MASK = 0xfffff000
/** How much of a file is read at once while it's cut. */
const READ_BYTES = 1024 * 1024
/** The pieces kept between transfers, oldest used dropped first past this. */
const STORE_BYTES = 4 * 1024 ** 3
/** A manifest or a transfer under way is forgotten after this long unused. */
const KEPT_MS = 30 * 60_000
const LISTING_MS = 10 * 60_000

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

/** Cuts one file into pieces, reading it once. */
export async function cutFile(path: string, expected?: number): Promise<Piece[]> {
  const handle = await open(path, "r")
  try {
    const pieces: Piece[] = []
    const buffer = Buffer.allocUnsafe(Math.min(READ_BYTES, (expected ?? READ_BYTES) + 1))
    let hash = createHash("sha256")
    let length = 0
    let gear = 0
    const cut = (bytesRead: number) => {
      for (let start = 0; start < bytesRead;) {
        const limit = Math.min(bytesRead, start + MAX_CHUNK - length)
        const first = start + MIN_CHUNK - length
        // Each shift forgets one bit. Only the last 32 bytes can influence the first eligible cut.
        let end = Math.min(limit, Math.max(start, first - 32))
        while (end < limit) {
          gear = ((gear << 1) + GEAR[buffer[end]!]!) | 0
          end++
          if (end >= first && (gear & CUT_MASK) === 0) break
        }
        length += end - start
        hash.update(buffer.subarray(start, end))
        start = end
        if (length === MAX_CHUNK || (length >= MIN_CHUNK && (gear & CUT_MASK) === 0)) {
          pieces.push([hash.digest("hex"), length])
          hash = createHash("sha256")
          length = 0
          gear = 0
        }
      }
    }
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      if (expected !== undefined && expected <= MIN_CHUNK && bytesRead === expected && !length)
        return [[hash.update(buffer.subarray(0, bytesRead)).digest("hex"), bytesRead]]
      cut(bytesRead)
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

/**
 * A file's pieces, kept by what says it's unchanged (device, inode, size and modification time), so a tree read again
 * cuts only what changed since.
 */
class CutCache {
  #count = 0
  readonly #kept = new Map<string, { key: string; pieces: Piece[] }>()

  async pieces(path: string, info: Stats): Promise<Piece[]> {
    const key = statKey(info)
    const kept = this.#kept.get(path)
    if (kept?.key === key) return kept.pieces
    const pieces = await cutFile(path, info.size)
    if (statKey(await lstat(path)) !== key) throw new Error(`File changed while reading "${path}".`)
    this.#count += pieces.length - (kept?.pieces.length ?? 0)
    if (this.#kept.size >= 200_000 || this.#count > MAX_PIECES) {
      this.#kept.clear()
      this.#count = pieces.length
    }
    this.#kept.set(path, { key, pieces })
    return pieces
  }
}

/** A tree's manifest as read on this side, and where each of its pieces is. */
export type Manifest = { id: string; root: string; single: boolean; entries: Entry[]; bytes: number; at: number }

/** The pieces this side holds between transfers, by hash, and where else each piece it read lies. */
export class TransferStore {
  readonly #root: string
  readonly #cuts = new CutCache()
  readonly #located = new Map<string, Located>()
  readonly #manifests = new Map<string, Manifest>()
  readonly #plans = new Map<string, Plan>()
  #trimming: Promise<void> | undefined

  readonly #listings = new Map<string, { source: ScratchSource; count: number; expires: number; timer: NodeJS.Timeout }>()
  readonly #writers = new Set<string>()
  readonly #capacity?: Capacity

  readonly window: typeof SCRATCH_WINDOW
  /** When a held listing expires is read from this clock, so a test can expire one without moving the process's. */
  readonly #now: () => number

  constructor(root: string, capacity?: Capacity, window = SCRATCH_WINDOW, now: () => number = Date.now) {
    this.window = window
    this.#root = root
    this.#capacity = capacity
    this.#now = now
  }

  #dropListing(key: string) {
    clearTimeout(this.#listings.get(key)?.timer)
    this.#listings.delete(key)
  }

  /** Only unselected metadata is cached. Copy opens a fresh source and verifies its revision. */
  async listScratch(root: string, scope: string, options: { cursor?: number; revision?: string }, check: Check) {
    const key = (revision: string) => digest(JSON.stringify([scope, root, revision]))
    for (const [id, held] of this.#listings) if (held.expires <= this.#now()) this.#dropListing(id)
    if (options.cursor) {
      const held = options.revision && this.#listings.get(key(options.revision))
      if (!held) throw new Error("The scratch listing expired or belongs to another scope. List the folder again.")
      await held.source.checkRoot()
      await check()
      return held.source.page(options.cursor)
    }
    const source = new ScratchSource(root)
    const page = await source.scan(options, check)
    if (page.next !== undefined) {
      const id = key(page.revision)
      this.#dropListing(id)
      let count = page.count
      for (const held of this.#listings.values()) count += held.count
      for (const [old, held] of this.#listings) {
        if (count <= MAX_ENTRIES && this.#listings.size < 8) break
        this.#dropListing(old)
        count -= held.count
      }
      const timer = setTimeout(() => this.#listings.delete(id), LISTING_MS).unref()
      this.#listings.set(id, { source, count: page.count, expires: this.#now() + LISTING_MS, timer })
    }
    return page
  }

  receive(dest: string, scope: string, options: Receive) {
    return new ScratchReceiver(dest, join(this.#root, "resume", digest(scope)), options, this.#writers, this.#capacity, this.window.chunk, this.window.batch)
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
    let count = 0
    const files: { path: string; at: Stats; entry: Extract<Entry, { kind: "file" }> }[] = []
    // A large tree keeps the manifest, but file metadata lives for only one batch.
    const cut = async () => {
      await mapLimit(files.splice(0), 4, async ({ path, at, entry }) => {
        const pieces = await this.#cuts.pieces(path, at)
        count += pieces.length
        if (count > MAX_PIECES) throw new Error("Too many transfer pieces. Send part of the tree.")
        entry.pieces = pieces
        let offset = 0
        const key = statKey(at)
        for (const [hash, size] of pieces) {
          this.#located.delete(hash)
          this.#located.set(hash, { path, offset, size, key })
          // Evict in batches, retaining at least the most recent full manifest.
          if (this.#located.size > MAX_PIECES + MAX_PIECES / 4) {
            for (const old of this.#located.keys()) {
              this.#located.delete(old)
              if (this.#located.size <= MAX_PIECES) break
            }
          }
          offset += size
        }
      })
    }
    const skip = new Set(exclude)
    const visit = async (path: string, rel: string) => {
      if (entries.length >= MAX_ENTRIES) throw new Error(`${root} holds more than ${MAX_ENTRIES} entries; exclude some (exclude: ["node_modules"]) or send part of it.`)
      const at = await lstat(path)
      if (at.isSymbolicLink()) return void entries.push({ kind: "link", path: rel, target: portable(await readlink(path)) })
      if (at.isDirectory()) {
        if (rel) entries.push({ kind: "dir", path: rel, mode: at.mode & 0o7777 })
        const names = (await readdir(path)).sort()
        for (const name of names) if (!skip.has(name)) await visit(join(path, name), rel ? `${rel}/${name}` : name)
        return
      }
      if (!at.isFile()) return
      const entry: Extract<Entry, { kind: "file" }> = { kind: "file", path: rel, mode: at.mode & 0o777, mtime: at.mtimeMs, size: at.size, pieces: [] }
      files.push({ path, at, entry })
      entries.push(entry)
      bytes += at.size
      if (files.length === 128) await cut()
    }
    if (!info.isDirectory() && !info.isFile()) throw new Error(`${root} is neither a regular file nor a folder.`)
    await visit(root, "")
    await cut()
    const manifest: Manifest = { id: randomUUID(), root, single: !info.isDirectory(), entries, bytes, at: Date.now() }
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

  /** A prior destination scan already verified this file. A store entry left by an interrupted transfer
   * needs its own check before we tell a sender it can skip the piece. */
  async has(hash: string): Promise<boolean> {
    const located = this.#located.get(hash)
    if (located) {
      const info = await lstat(located.path).catch(() => undefined)
      if (info?.isFile() && statKey(info) === located.key) return true
      if (this.#located.get(hash) === located) this.#located.delete(hash)
    }
    return !!await this.#stored(hash)
  }

  /** Even a corrupt store entry cannot cause an unbounded allocation or be published unchecked. */
  async #stored(hash: string): Promise<Buffer | undefined> {
    const path = this.#piecePath(hash)
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile() || info.size > MAX_CHUNK) return undefined
    return this.#verified(path, hash, info.size, 0, statKey(info))
  }

  async #verified(path: string, hash: string, size: number, offset: number, key: string): Promise<Buffer | undefined> {
    const handle = await open(path, "r").catch(() => undefined)
    if (!handle) return undefined
    try {
      const info = await handle.stat()
      if (!info.isFile() || statKey(info) !== key) return undefined
      const bytes = Buffer.allocUnsafe(size)
      for (let at = 0; at < size;) {
        const { bytesRead } = await handle.read(bytes, at, size - at, offset + at)
        if (!bytesRead) return undefined
        at += bytesRead
      }
      return createHash("sha256").update(bytes).digest("hex") === hash ? bytes : undefined
    } finally {
      await handle.close()
    }
  }

  async read(hash: string): Promise<Buffer | undefined> {
    const located = this.#located.get(hash)
    if (located) {
      const bytes = await this.#verified(located.path, hash, located.size, located.offset, located.key)
      if (bytes) return bytes
      if (this.#located.get(hash) === located) this.#located.delete(hash)
    }
    return this.#stored(hash)
  }

  /** Keeps a piece taken from the other side, checked against its hash. */
  async put(hash: string, bytes: Buffer): Promise<void> {
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error(`A piece arrived damaged (${hash.slice(0, 12)}): send it again.`)
    const path = this.#piecePath(hash)
    await mkdir(dirname(path), { recursive: true })
    const part = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.part`
    try {
      await writeFile(part, bytes, { flag: "wx", mode: 0o600 })
      await rename(part, path)
    } catch (error) {
      await rm(part, { force: true })
      throw error
    }
  }

  /**
   * A transfer into `dest` on this side: its entries arrive a page at a time, each answered with the pieces this side
   * lacks; `commit` writes it. What `dest` holds now is read first, so its unchanged pieces never cross.
   */
  async plan(dest: string, options: { replace: boolean }): Promise<string> {
    this.#forgetOld()
    dest = destination(dest)
    await checkParents(dest)
    const exists = await existing(dest)
    // What's there already: its pieces are found where they lie, and they needn't cross.
    if (exists && (exists.isDirectory() || exists.isFile())) await this.manifest(dest).then(({ id }) => this.#manifests.delete(id))
    const id = randomUUID()
    this.#plans.set(id, { dest, replace: options.replace, tree: new TransferTree(), at: Date.now() })
    return id
  }

  async planEntries(id: string, entries: readonly Entry[]): Promise<string[]> {
    const plan = this.#plan(id)
    try {
      return await this.missing([...plan.tree.add(entries, true)])
    } catch (error) {
      this.#plans.delete(id)
      throw error
    }
  }

  async missing(hashes: string[]): Promise<string[]> {
    const missing = new Set<string>()
    await mapLimit(hashes, 8, async (hash) => {
      if (!await this.has(hash)) missing.add(hash)
    })
    return hashes.filter((hash) => missing.has(hash))
  }

  async commit(id: string): Promise<{ files: number; bytes: number; removed: number }> {
    return this.takePlan(id).write()
  }

  /** Detach the plan before hashing it. Late pages cannot change the bytes a keyed commit will write. */
  takePlan(id: string, check?: () => Promise<void>) {
    const { dest, tree, replace } = this.#plan(id)
    this.#plans.delete(id)
    return {
      content: { dest, entries: tree.entries, replace },
      write: async () => {
        const written = await this.#write(dest, tree, replace, check)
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
    const tree = new TransferTree()
    tree.add(entries, false)
    return this.#write(destination(dest), tree, replace)
  }

  #write(dest: string, tree: TransferTree, replace: boolean, check?: () => Promise<void>) {
    tree.validate()
    return writeTransfer(tree, dest, replace, {
      check,
      read: (hash) => this.read(hash),
      same: (path, info, entry) => this.#same(path, info, entry.pieces),
    })
  }

  /** Whether a file already holds exactly these pieces: its cut kept from a read of it, or cut again. */
  async #same(path: string, info: Stats, pieces: readonly Piece[]): Promise<boolean> {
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

  forget(id: string): void {
    this.#manifests.delete(id)
    this.#plans.delete(id)
  }

  #forgetOld(): void {
    const now = Date.now()
    for (const [id, manifest] of this.#manifests) if (now - manifest.at > KEPT_MS) this.#manifests.delete(id)
    for (const [id, plan] of this.#plans) if (now - plan.at > KEPT_MS) this.#plans.delete(id)
  }
}

type Plan = { dest: string; replace: boolean; tree: TransferTree; at: number }

/** A folder's names, none when it's gone or isn't a folder. */
async function namesIn(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch {
    // Gone, or a file: nothing in it to walk.
    return []
  }
}

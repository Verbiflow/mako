import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes } from "node:fs/promises"
import { basename, join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { fileSha256 } from "../base/file-hash.js"
import { hostWarn } from "../base/host-log.js"
import { decodeRuntimeValue, encodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import { fileContentType } from "./file-media.js"
import { ownedFilePreviewUrl, type FileOwner, type FilePreviewGrant } from "./file-previews.js"
import { byteRange, fileResponse, localFile, typedHeaders, unsatisfiable } from "./file-response.js"

/** What this host keeps of other hosts' files before the least recently loaded go. */
const KEPT_BYTES = 512 * 1024 * 1024
/** A file larger than this is kept only as the blocks read of it, never put together whole. */
const LARGEST_KEPT = 128 * 1024 * 1024
/** A file larger than one block is fetched and kept a block at a time, each the first time it's read. */
const BLOCK_BYTES = 1024 * 1024
/** One ask of the owner fetches at most this many blocks, so a player that stops moves little more than it played. */
const RUN_BLOCKS = 8
/** A content-addressed copy (`<sha256>.<ext>`, as the owner keeps a Thread's media): verified by its name once whole. */
const CONTENT_NAME = /^([0-9a-f]{64})\.[a-z0-9]+$/

interface OwnedFilesOptions {
  /** Where the copies are kept. */
  folder: string
  /** The owner's answer to its own signed URL, as that host serves it to this one; `range` asks for part of it. */
  fetch(owner: FileOwner, url: string, init: { signal: AbortSignal; range?: string; viewer?: string }): Promise<Response>
  /** The viewing enrollment scopes both copies and addresses across account changes. */
  viewer?(): Promise<string | undefined>
  keptBytes?: number
  blockBytes?: number
}

type Owned = Extract<FilePreviewGrant, { kind: "owned" }>
type Failed = { kind: "failed"; status: number; text: string }
type Opened = { kind: "kept"; path: string } | Failed | { kind: "large" } | { kind: "blocks"; blocks: Blocks }

/**
 * The files other hosts signed, served here as this host's own (`ownedFilePreviewUrl`): a cloud Thread's screenshot,
 * another device's recording, another profile's page. Nothing moves until a window loads one, and then only what it
 * reads: a picture or page whole, a recording the blocks its player asks for, each fetched from the owner the first
 * time and streamed on as it arrives, so the first frame needs its first blocks, not the whole file. What arrived is
 * kept, by what the file is rather than its URL: the same file read again, under a new signature or after a restart,
 * loads from here and fetches only blocks it never had. A file its owner no longer has, or won't serve, answers as the
 * owner did, and nothing is kept.
 */
export class OwnedFiles {
  readonly #options: OwnedFilesOptions
  readonly #opening = new Map<string, Promise<Opened>>()
  /** The files being kept a block at a time, by key; their folders are never trimmed while here. */
  readonly #blocks = new Map<string, Blocks>()

  constructor(options: OwnedFilesOptions) {
    this.#options = options
  }

  async serve(grant: Owned, request: Request): Promise<Response> {
    if (grant.owner.kind === "socket" || !this.#options.viewer) return this.#serve(grant, request)
    const viewer = await this.#options.viewer()
    if (!viewer) return new Response("Signed out", { status: 403 })
    const answer = await this.#serve(grant, request, viewer)
    if (viewer === await this.#options.viewer()) return answer
    await answer.body?.cancel()
    return new Response("Account changed", { status: 403 })
  }

  async #serve(grant: Owned, request: Request, viewer?: string): Promise<Response> {
    const key = keyOf(grant, viewer)
    const blocks = this.#blocks.get(key)
    if (blocks && !blocks.whole) return blocks.serve(request, !grant.entry)
    let opening = this.#opening.get(key)
    if (!opening) {
      opening = this.#open(key, grant, viewer).finally(() => this.#opening.delete(key))
      this.#opening.set(key, opening)
    }
    const opened = await opening
    if (opened.kind === "failed") return new Response(opened.text, { status: opened.status, headers: { "content-type": "text/plain; charset=utf-8" } })
    if (opened.kind === "blocks") return opened.blocks.serve(request, !grant.entry)
    if (opened.kind === "large") {
      const range = request.headers.get("range")
      return this.#options.fetch(grant.owner, grant.url, { viewer, signal: request.signal, ...range && { range } })
    }
    return fileResponse(await localFile(opened.path, request.signal), opened.path, request, { cacheable: true, crossOrigin: !grant.entry, fitted: true })
  }

  async #open(key: string, grant: Owned, viewer?: string): Promise<Opened> {
    const folder = join(this.#options.folder, key)
    const path = join(folder, safeName(new URL(grant.url).pathname.split("/").at(-1)))
    const digest = contentDigest(grant)
    if (await isFile(path)) {
      const now = new Date()
      await utimes(folder, now, now).catch(() => undefined)
      // Blocks a reader still held open when the file was put together (Windows keeps an open file's folder).
      void rm(join(folder, BLOCKS), { recursive: true, force: true }).then(() => rm(join(folder, META), { force: true })).catch(() => undefined)
      return { kind: "kept", path }
    }
    const block = this.#options.blockBytes ?? BLOCK_BYTES
    const known = await readFile(join(folder, META), "utf8").then((text) => MetaSchema.parse(JSON.parse(text)), () => undefined)
    if (known) return this.#blocked(key, new Blocks({ folder, path, digest, block, ...known, filled: await filled(folder), fetch: this.#ranged(grant, viewer) }))
    const abort = new AbortController()
    let answer: Response
    try {
      answer = await this.#options.fetch(grant.owner, grant.url, { viewer, signal: abort.signal, range: `bytes=0-${block - 1}` })
      // An empty file has no first block to ask for.
      if (answer.status === 416) {
        await answer.body?.cancel()
        answer = await this.#options.fetch(grant.owner, grant.url, { viewer, signal: abort.signal })
      }
    } catch (error) {
      hostWarn("owned-files", "another host's file couldn't be fetched", { owner: grant.owner.kind, error: error instanceof Error ? error.message : String(error) })
      return { kind: "failed", status: 502, text: "The computer that has it couldn't be reached" }
    }
    if (!answer.ok || !answer.body) {
      // Said as its owner said it: gone, refused, or asleep.
      const text = await answer.text().catch(() => "")
      return { kind: "failed", status: answer.ok ? 404 : answer.status, text: text || "Not found" }
    }
    const part = answer.status === 206 ? contentRange(answer.headers.get("content-range")) : undefined
    if (part && part.start === 0 && part.size > part.end + 1) {
      // A file of more than one block: its first, which says what it is, and the rest when they're read.
      const first = Buffer.from(await answer.arrayBuffer())
      if (first.length !== part.end + 1) return { kind: "failed", status: 502, text: "The computer that has it stopped answering" }
      const mime = await fileContentType(path, first.subarray(0, 4096))
      await mkdir(join(folder, BLOCKS), { recursive: true, mode: 0o700 })
      await writeFileAtomically(join(folder, META), JSON.stringify({ size: part.size, ...mime && { mime } }))
      const blocks = new Blocks({ folder, path, digest, block, size: part.size, mime, filled: new Set(), fetch: this.#ranged(grant, viewer) })
      await blocks.put(0, first)
      return this.#blocked(key, blocks)
    }
    // A file that fits one block, or an owner that answers whole (a page it fits to its frame).
    if (!part && Number(answer.headers.get("content-length")) > LARGEST_KEPT) {
      abort.abort()
      return { kind: "large" }
    }
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const staged = join(folder, `.${randomUUID()}.part`)
    try {
      // SAFETY: a fetch body is the runtime's own web ReadableStream; only the DOM and Node typings differ.
      await pipeline(Readable.fromWeb(answer.body as import("node:stream/web").ReadableStream<Uint8Array>), createWriteStream(staged, { mode: 0o600 }))
      if (digest && await fileSha256(staged) !== digest) {
        await rm(folder, { recursive: true, force: true })
        hostWarn("owned-files", "another host's file wasn't what its name says", { owner: grant.owner.kind })
        return { kind: "failed", status: 502, text: "The computer that has it sent another file" }
      }
      await rename(staged, path)
    } catch (error) {
      await rm(staged, { force: true })
      throw error
    }
    this.#trim()
    return { kind: "kept", path }
  }

  #blocked(key: string, blocks: Blocks): Opened {
    this.#blocks.set(key, blocks)
    blocks.onWhole = () => {
      this.#blocks.delete(key)
      this.#trim()
    }
    blocks.settle()
    this.#trim()
    return { kind: "blocks", blocks }
  }

  /** Asks the owner for some of its file's bytes, as one fetch. */
  #ranged(grant: Owned, viewer?: string) {
    return (range: string, signal: AbortSignal) => this.#options.fetch(grant.owner, grant.url, { viewer, signal, range })
  }

  #trim(): void {
    void this.#prune().catch((error: Error) => hostWarn("owned-files", "couldn't trim the copies of other hosts' files", { error: error.message }))
  }

  /** Keeps the copies under their bound, the least recently loaded going first; a file being read stays. */
  async #prune(): Promise<void> {
    const bound = this.#options.keptBytes ?? KEPT_BYTES
    const reading = new Set(this.#blocks.keys())
    const entries = await readdir(this.#options.folder, { withFileTypes: true })
    const kept = await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
      const folder = join(this.#options.folder, entry.name)
      const files = await readdir(folder, { recursive: true, withFileTypes: true })
      const sizes = await Promise.all(files.filter((file) => file.isFile()).map((file) => stat(join(file.parentPath, file.name)).then((info) => info.size, () => 0)))
      const info = await stat(folder)
      return { key: entry.name, folder, bytes: sizes.reduce((sum, size) => sum + size, 0), used: info.mtimeMs }
    }))
    let total = kept.reduce((sum, entry) => sum + entry.bytes, 0)
    for (const entry of kept.sort((a, b) => a.used - b.used)) {
      if (total <= bound) return
      if (reading.has(entry.key)) continue
      await rm(entry.folder, { recursive: true, force: true, maxRetries: 3 })
      total -= entry.bytes
    }
  }
}

/** Beside a file kept a block at a time: how large it is and what it is, and the blocks read so far. */
const META = "blocks.json"
const BLOCKS = "blocks"
const MetaSchema = z.lazy(() => z.object({ size: z.number().int().positive(), mime: z.string().optional() }))

/** The blocks a folder already holds, from an earlier read, this run or before a restart. */
async function filled(folder: string): Promise<Set<number>> {
  const names = await readdir(join(folder, BLOCKS)).catch(() => [])
  return new Set(names.filter((name) => /^\d+$/.test(name)).map(Number))
}

/**
 * One owner's file kept a block at a time in its folder (`blocks/<n>`, each written whole before it's named), so a
 * read fetches only the blocks it lacks, a fetch cut off loses only its unfinished block, and a restart keeps what
 * came. Each block is fetched once however many readers want it. Once every block is here, a file small enough is put
 * together whole, checked against its name's digest when it has one, and served from then on as any kept file.
 */
class Blocks {
  readonly #folder: string
  readonly #path: string
  readonly #digest: string | undefined
  readonly #block: number
  readonly #filled: Set<number>
  readonly #fetch: (range: string, signal: AbortSignal) => Promise<Response>
  readonly #fetching = new Map<number, Promise<void>>()
  #joining = false
  readonly size: number
  readonly mime: string | undefined
  whole = false
  onWhole: (() => void) | undefined

  constructor(options: { folder: string; path: string; digest: string | undefined; block: number; size: number; mime?: string | undefined; filled: Set<number>; fetch: (range: string, signal: AbortSignal) => Promise<Response> }) {
    this.#folder = options.folder
    this.#path = options.path
    this.#digest = options.digest
    this.#block = options.block
    this.#filled = options.filled
    this.#fetch = options.fetch
    this.size = options.size
    this.mime = options.mime
  }

  get #count(): number {
    return Math.ceil(this.size / this.#block)
  }

  serve(request: Request, crossOrigin: boolean): Response {
    const headers = new Headers()
    typedHeaders(headers, this.mime, { cacheable: true, crossOrigin })
    const asked = request.headers.get("range")
    const part = asked ? byteRange(asked, this.size) : { start: 0, end: this.size - 1 }
    if (!part) return unsatisfiable(this.size)
    headers.set("content-length", String(part.end - part.start + 1))
    if (asked) headers.set("content-range", `bytes ${part.start}-${part.end}/${this.size}`)
    const last = Math.floor(part.end / this.#block)
    let next = Math.floor(part.start / this.#block)
    // A reader that keeps reading is asked ahead of, more each block, up to a run: a player probing a recording's
    // header moves a block or two, one playing it moves runs ahead of where it is.
    let ahead = 1
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (next > last) return controller.close()
        const index = next++
        this.#ahead(index, ahead, last)
        ahead = Math.min(RUN_BLOCKS, ahead * 2)
        const bytes = await this.#read(index)
        const from = index === Math.floor(part.start / this.#block) ? part.start - index * this.#block : 0
        const to = index === last ? part.end - index * this.#block + 1 : bytes.length
        controller.enqueue(new Uint8Array(bytes.subarray(from, to)))
      },
    })
    return new Response(body, { status: asked ? 206 : 200, headers })
  }

  /**
   * While the reader reads block `index`, the next `ahead` blocks that aren't here or coming, up to `last`: asked for
   * as one run once what's here or coming ahead of the reader is half used, so a reader playing through asks a run at
   * a time, never a block at a time.
   */
  #ahead(index: number, ahead: number, last: number): void {
    let next = index + 1
    while (next <= last && (this.#filled.has(next) || this.#fetching.has(next))) next++
    if (next > last || next - index > Math.ceil(ahead / 2)) return
    void this.#want(next, Math.min(ahead, last - next + 1))
  }

  /** Block `index`, fetched first when it isn't here. */
  async #read(index: number): Promise<Buffer> {
    await this.#want(index, 1)
    return readFile(join(this.#folder, BLOCKS, String(index))).catch(async (error: NodeJS.ErrnoException) => {
      // Put together whole while this reader read: the block is in the file now.
      if (error.code !== "ENOENT" || !this.whole) throw error
      const file = await open(this.#path, "r")
      try {
        const bytes = Buffer.alloc(Math.min(this.#block, this.size - index * this.#block))
        await file.read(bytes, 0, bytes.length, index * this.#block)
        return bytes
      } finally {
        await file.close()
      }
    })
  }

  /** Blocks `first` on, up to `count`, that aren't here or coming: fetched as one ask of the owner. Settles with `first`. */
  #want(first: number, count: number): Promise<void> {
    if (this.#filled.has(first)) return Promise.resolve()
    const coming = this.#fetching.get(first)
    if (coming) return coming
    let end = first
    while (end + 1 < Math.min(this.#count, first + count) && !this.#filled.has(end + 1) && !this.#fetching.has(end + 1)) end++
    const settled = new Map<number, { resolve: () => void; reject: (error: Error) => void }>()
    for (let index = first; index <= end; index++) {
      const waiting = new Promise<void>((resolve, reject) => settled.set(index, { resolve, reject }))
      // A block nobody waits for yet can fail without a reader to tell.
      waiting.catch(() => undefined)
      this.#fetching.set(index, waiting)
    }
    void this.#run(first, end, settled).catch((error: Error) => {
      hostWarn("owned-files", "another host's file stopped coming", { error: error.message })
      for (const [index, waiting] of settled) {
        this.#fetching.delete(index)
        waiting.reject(error)
      }
    })
    return this.#fetching.get(first)!
  }

  async #run(first: number, end: number, settled: Map<number, { resolve: () => void; reject: (error: Error) => void }>): Promise<void> {
    const from = first * this.#block
    const to = Math.min(this.size, (end + 1) * this.#block) - 1
    // Its own signal: a run is a few blocks, and another reader may be waiting on any of them.
    const answer = await this.#fetch(`bytes=${from}-${to}`, new AbortController().signal)
    const part = answer.status === 206 ? contentRange(answer.headers.get("content-range")) : undefined
    if (!part || part.start !== from || part.end !== to || part.size !== this.size || !answer.body) {
      await answer.body?.cancel()
      throw new Error(`The owner answered ${answer.status} for bytes ${from}-${to}`)
    }
    let index = first
    let pending: Buffer[] = []
    let length = 0
    for await (const chunk of answer.body) {
      let bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      while (bytes.length) {
        if (index > end) throw new Error(`The owner's answer for bytes ${from}-${to} ran long`)
        const want = Math.min(this.size, (index + 1) * this.#block) - index * this.#block - length
        pending.push(bytes.subarray(0, want))
        length += Math.min(want, bytes.length)
        bytes = bytes.subarray(want)
        if (length === Math.min(this.size, (index + 1) * this.#block) - index * this.#block) {
          await this.put(index, Buffer.concat(pending))
          this.#fetching.delete(index)
          settled.get(index)?.resolve()
          settled.delete(index)
          index++
          pending = []
          length = 0
        }
      }
    }
    if (index <= end) throw new Error(`The owner's answer for bytes ${from}-${to} ended early`)
  }

  /** Keeps block `index`, named only once it's written whole. */
  async put(index: number, bytes: Buffer): Promise<void> {
    await writeFileAtomically(join(this.#folder, BLOCKS, String(index)), bytes)
    this.#filled.add(index)
    this.settle()
  }

  /** Once every block is here, a file small enough to keep whole is put together. */
  settle(): void {
    if (this.#joining || this.#filled.size < this.#count || this.size > LARGEST_KEPT) return
    this.#joining = true
    void this.#join().catch((error: Error) => {
      this.#joining = false
      hostWarn("owned-files", "couldn't put another host's file together", { error: error.message })
    })
  }

  /** The blocks, once all are here, as one file. */
  async #join(): Promise<void> {
    const staged = join(this.#folder, `.${randomUUID()}.part`)
    try {
      const out = createWriteStream(staged, { mode: 0o600 })
      await pipeline(async function* (folder: string, count: number) {
        for (let index = 0; index < count; index++) yield* createReadStream(join(folder, BLOCKS, String(index)))
      }(this.#folder, this.#count), out)
      if (this.#digest && await fileSha256(staged) !== this.#digest) {
        // What came isn't the file its name says: none of it is kept, and the next read asks again.
        hostWarn("owned-files", "another host's file wasn't what its name says", {})
        this.whole = true
        this.onWhole?.()
        await rm(this.#folder, { recursive: true, force: true, maxRetries: 3 })
        return
      }
      await rename(staged, this.#path)
      this.whole = true
      this.onWhole?.()
      await rm(join(this.#folder, BLOCKS), { recursive: true, force: true, maxRetries: 3 })
      await rm(join(this.#folder, META), { force: true })
    } finally {
      await rm(staged, { force: true })
    }
  }
}

/** The part a 206 answer says it holds, and the whole file's size; undefined when it doesn't say. */
function contentRange(header: string | null): { start: number; end: number; size: number } | undefined {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header ?? "")
  if (!match) return undefined
  const [start, end, size] = [Number(match[1]), Number(match[2]), Number(match[3])]
  return Number.isSafeInteger(size) && start <= end && end < size ? { start, end, size } : undefined
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isFile(), () => false)
}

const SIGNED_URLS = ["previewUrl", "posterUrl", "thumbnailUrl"] as const
const OwnerReadSchema = z.lazy(() => z.looseObject(Object.fromEntries(SIGNED_URLS.map((key) => [key, z.string().optional()]))))

/**
 * A file read another host answered (`mako:read-live-file` routed to its owner), as this host's windows load it: each
 * URL the owner signed, signed here for that owner (`ownedFilePreviewUrl`). Without it a window asks this host for a
 * URL only its owner can verify, and every picture of a cloud Thread or another computer draws as broken.
 */
export function ownerFileRead(owner: FileOwner, value: EncodedValue): EncodedValue {
  const read = OwnerReadSchema.safeParse(decodeRuntimeValue(value))
  if (!read.success) return value
  const owned = Object.fromEntries(SIGNED_URLS.flatMap((key) => {
    const url = read.data[key]
    const signed = url ? ownedFilePreviewUrl(owner, url) : undefined
    return signed ? [[key, signed]] : []
  }))
  return Object.keys(owned).length ? encodeRuntimeValue({ ...read.data, ...owned }) : value
}

/**
 * What a copy is kept by: its owner, the file as the owner signed it but for when that signature ends, the asset of
 * its page asked for, and the rendition. A file replaced since has another identity, so another copy.
 */
function keyOf(grant: Owned, viewer?: string): string {
  const url = new URL(grant.url)
  const [payload = "", , ...rest] = url.pathname.slice(1).split("/")
  const where = grant.owner.kind === "thread" ? grant.owner.threadId : grant.owner.kind === "device" ? grant.owner.deviceId : grant.owner.socket
  const digest = contentDigest(grant)
  // The entry signs only its own identity. A sibling can change without touching the page.
  const identity = !grant.entry ? url.pathname : digest ? `sha256:${digest}` : signedIdentity(payload)
  return createHash("sha256").update(JSON.stringify([grant.owner.kind, where, identity, rest, url.searchParams.get("rendition"), ...(viewer ? [viewer] : [])])).digest("hex").slice(0, 40)
}

/**
 * The digest an owner's file is named by, when it's one of the owner's content-addressed copies (`<sha256>.<ext>`) read
 * as it is: kept by that, it's the same copy however often the owner keeps it again, and checked against it once whole.
 */
function contentDigest(grant: Owned): string | undefined {
  const url = new URL(grant.url)
  const [payload = "", , ...rest] = url.pathname.slice(1).split("/")
  const path = ownerPath(payload)
  const name = path ? basename(path.replaceAll("\\", "/")) : undefined
  // The signed file itself, as it is: not an asset beside a page, nor a smaller picture of it.
  if (!name || rest.length !== 1 || rest[0] !== encodeURIComponent(name) || url.searchParams.get("rendition")) return undefined
  return CONTENT_NAME.exec(name)?.[1]
}

/** An owner's signed file as its payload names it (path, expiry, device, inode, size, modification time, folder). */
const OwnerFieldsSchema = z.lazy(() => z.tuple([z.string(), z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]))

/** The path an owner's payload names, when it's of the shape this host knows. */
function ownerPath(payload: string): string | undefined {
  try {
    return OwnerFieldsSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString())).data?.[0]
  } catch {
    return undefined
  }
}

/** The file an owner's payload names, without when its signature ends; an owner of another shape, its payload whole. */
function signedIdentity(payload: string): string {
  let decoded: z.infer<ReturnType<typeof z.json>> | undefined
  try {
    decoded = z.json().parse(JSON.parse(Buffer.from(payload, "base64url").toString()))
  } catch {
    return payload
  }
  const fields = OwnerFieldsSchema.safeParse(decoded)
  if (!fields.success) return payload
  const [path, , ...identity] = fields.data
  return JSON.stringify([path, ...identity])
}

/** A name to keep a copy under: its own, without anything that could leave its folder. */
function safeName(part: string | undefined): string {
  const name = decodeURIComponent(part ?? "").replace(/[\\/\0]/g, "_").replace(/^\.+/, "")
  return name || "file"
}

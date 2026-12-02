import { createHash, randomBytes } from "node:crypto"
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { hiddenValue, REDACT_MIN_CHARS, VARIABLE_NAME } from "@mako/protocol/variables"
import type { RecordRow, RecordValue } from "./harness-records.js"
import { SqlValueSchema } from "./record-rows.js"

/*
 * The person's environment variables' values (`@mako/protocol/variables`) hidden in what Mako keeps of a session: the
 * record store's copy of a harness's files, which the account takes, a move carries and a restore writes back, and every
 * view the catalog serves of one. The harness's own files keep what its agent printed, since it resumes from them; they
 * stay where the value already is.
 *
 * Nothing here holds a value. A host that holds values writes their prints (`HeldPrint`: a value's length, a keyed digest
 * of it, and 20 bits of a keyed hash of its first `REDACT_MIN_CHARS` bytes) to a file of its own in the record store's
 * `held` folder, before any process it starts gets them; every process that captures or serves sessions reads that folder.
 * A value no longer held (changed, deleted, or a Thread's that ended) keeps its prints there, a bounded number a name
 * (`RETIRED_PER_NAME`), so what an agent printed of it before is hidden from every later capture of the same file.
 *
 * A capture hides a value by masking it in place: the mask is as many bytes as the value's form (`maskFor`), so every
 * size and offset the store keeps of a file is the harness's own (an append from where the file was, a restore's
 * comparison of a file that kept the value with the masked copy), and a protobuf or SQLite value stays well-formed. A
 * view hides it as its name (`hiddenValue`), as a live conversation does.
 *
 * A value is found by its prints alone, in one pass over the bytes, whatever the number of values: a rolling hash of
 * each `WINDOW` bytes, a bitmap of the prints' prefixes, and the digest checked only where a prefix matches.
 */

/** The bytes the rolling hash covers: the shortest value hidden. */
const WINDOW = REDACT_MIN_CHARS
/** Bits of a prefix's rolling hash a print keeps: few enough to tell nothing of a value, enough that a check is rare. */
const PREFIX_BITS = 20
const PREFIX_SHIFT = 32 - PREFIX_BITS
/** A value's retired prints kept a name, newest first. */
export const RETIRED_PER_NAME = 16
/** Prints a host's file keeps at most: every held one, then the newest retired. */
const PRINTS_MOST = 1_024
/**
 * How long a reader trusts what it read of a folder whose own time hasn't moved. A host writes its prints by a rename,
 * which moves the folder's time, so a print is read at the next capture; a placed value rewritten in place is read
 * within this.
 */
const LOOK_MS = 2_000
/** The folder's key: made once, by whoever is first, and shared by every host on this account of the computer. */
const KEY_FILE = "key.json"

/** One form of a held value, as text holds it. */
export interface HeldPrint {
  name: string
  /** Its length in bytes. */
  bytes: number
  /** The top `PREFIX_BITS` of the keyed rolling hash of its first `WINDOW` bytes. */
  prefix: number
  /** SHA-256 of the key's salt and its bytes, hex. */
  digest: string
}

export const HeldPrintSchema = z.object({
  name: z.string().regex(VARIABLE_NAME),
  bytes: z.number().int().min(WINDOW),
  prefix: z.number().int().min(0).max(2 ** PREFIX_BITS - 1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()

const KeptPrintSchema = HeldPrintSchema.extend({
  /** Whether the host holds it now; a retired one is kept `RETIRED_PER_NAME` a name. */
  held: z.boolean(),
  /** When it was last held. */
  at: z.number(),
}).strict()
type KeptPrint = z.infer<typeof KeptPrintSchema>

const PrintsFileSchema = z.object({ version: z.literal(1), prints: z.array(KeptPrintSchema) }).strict()
const KeyFileSchema = z.object({ version: z.literal(1), salt: z.string().regex(/^[0-9a-f]{32}$/), base: z.number().int() }).strict()

/** What the prints are keyed with: a salt for the digests, an odd base for the rolling hash. */
export interface PrintKey {
  salt: Buffer
  base: number
}

/** The folder's key, made with a random salt and base when it has none. */
export async function printKey(folder: string): Promise<PrintKey> {
  const path = join(folder, KEY_FILE)
  const read = async (): Promise<PrintKey | null> => {
    const text = await readFile(path, "utf8").catch(() => null)
    if (text === null) return null
    const parsed = KeyFileSchema.safeParse(JSON.parse(text))
    return parsed.success ? { salt: Buffer.from(parsed.data.salt, "hex"), base: parsed.data.base | 1 } : null
  }
  const found = await read()
  if (found) return found
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const made = { version: 1, salt: randomBytes(16).toString("hex"), base: (randomBytes(4).readUInt32LE(0) | 1) >>> 0 }
  try {
    // Exclusive: two hosts starting together agree on whichever wrote first.
    const handle = await open(path, "wx", 0o600)
    try {
      await handle.writeFile(JSON.stringify(made))
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
  }
  const settled = await read()
  if (!settled) throw new Error(`The held values' key at ${path} can't be read`)
  return settled
}

/** The forms a value takes in text: as it is, and escaped as JSON once and twice (a tool's input kept as a JSON string inside JSON). */
export function valueForms(value: string): Buffer[] {
  const once = JSON.stringify(value).slice(1, -1)
  const twice = JSON.stringify(once).slice(1, -1)
  const ascii = (text: string) => text.replace(/[\u007f-￿]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
  const forms = new Set([value, once, twice, ascii(once), ascii(twice)])
  return [...forms].map((form) => Buffer.from(form, "utf8")).filter((bytes) => bytes.length >= WINDOW)
}

/** The prints of a value, one a form. None for a value shorter than `REDACT_MIN_CHARS`, which stays as it is. */
export function printsOf(name: string, value: string, key: PrintKey): HeldPrint[] {
  if (value.length < REDACT_MIN_CHARS || !VARIABLE_NAME.test(name)) return []
  return valueForms(value).map((bytes) => ({ name, bytes: bytes.length, prefix: windowHash(bytes, 0, key.base) >>> PREFIX_SHIFT, digest: digestOf(key.salt, bytes, 0, bytes.length) }))
}

function windowHash(bytes: Uint8Array, at: number, base: number): number {
  let hash = 0
  for (let index = at; index < at + WINDOW; index += 1) hash = (Math.imul(hash, base) + (bytes[index] ?? 0)) >>> 0
  return hash
}

function digestOf(salt: Buffer, bytes: Uint8Array, at: number, length: number): string {
  return createHash("sha256").update(salt).update(bytes.subarray(at, at + length)).digest("hex")
}

/**
 * What a value's form is masked with: as many ASCII bytes as it has, saying its name where there's room
 * (`[DATABASE_URL hidden***]`, `[DATABASE_URL]`, `[hidden]`), stars where there isn't.
 */
export function maskFor(name: string, bytes: number): Buffer {
  for (const words of [`${name} hidden`, name, "hidden"]) {
    const room = bytes - words.length - 2
    if (room >= 0) return Buffer.from(`[${words}${"*".repeat(room)}]`, "ascii")
  }
  return Buffer.alloc(bytes, "*")
}

type Found = { at: number; print: HeldPrint }

/** Hides held values in bytes and text by their prints. */
export class HeldRedaction {
  /** Prints by prefix, longest first. */
  readonly #byPrefix = new Map<number, HeldPrint[]>()
  readonly #bitmap = new Uint8Array(2 ** PREFIX_BITS / 8)
  readonly #key: PrintKey
  readonly #high: number
  /** The longest form's bytes: what a stream holds back to find one that crosses its pieces. */
  readonly longest: number
  readonly size: number

  constructor(prints: readonly HeldPrint[], key: PrintKey) {
    this.#key = key
    // base ** (WINDOW - 1), what the byte leaving the window weighed.
    let high = 1
    for (let index = 1; index < WINDOW; index += 1) high = Math.imul(high, key.base) >>> 0
    this.#high = high
    const seen = new Set<string>()
    let longest = 0
    for (const print of prints) {
      if (seen.has(print.digest)) continue
      seen.add(print.digest)
      const list = this.#byPrefix.get(print.prefix) ?? []
      list.push(print)
      this.#byPrefix.set(print.prefix, list)
      this.#bitmap[print.prefix >>> 3]! |= 1 << (print.prefix & 7)
      longest = Math.max(longest, print.bytes)
    }
    for (const list of this.#byPrefix.values()) list.sort((left, right) => right.bytes - left.bytes)
    this.longest = longest
    this.size = seen.size
  }

  /**
   * The held values starting before `end` in `bytes` and ending inside it, leftmost first and the longest where two
   * start together, none overlapping another.
   */
  #find(bytes: Uint8Array, end = bytes.length): Found[] {
    const found: Found[] = []
    if (bytes.length < WINDOW || !this.size) return found
    const base = this.#key.base
    const last = Math.min(end, bytes.length - WINDOW + 1)
    let hash = windowHash(bytes, 0, base)
    let clear = 0
    for (let at = 0; at < last; at += 1) {
      if (at > 0) hash = (Math.imul((hash - Math.imul(bytes[at - 1]!, this.#high)) >>> 0, base) + bytes[at + WINDOW - 1]!) >>> 0
      if (at < clear) continue
      const prefix = hash >>> PREFIX_SHIFT
      if (!(this.#bitmap[prefix >>> 3]! & (1 << (prefix & 7)))) continue
      for (const print of this.#byPrefix.get(prefix) ?? []) {
        if (at + print.bytes > bytes.length || digestOf(this.#key.salt, bytes, at, print.bytes) !== print.digest) continue
        found.push({ at, print })
        clear = at + print.bytes
        break
      }
    }
    return found
  }

  /** `bytes` with each held value masked in place (`maskFor`), the same length; `bytes` itself when none is there. */
  mask(bytes: Buffer): Buffer {
    const found = this.#find(bytes)
    if (!found.length) return bytes
    const out = Buffer.from(bytes)
    for (const { at, print } of found) maskFor(print.name, print.bytes).copy(out, at)
    return out
  }

  /** `text` with each held value masked, the same length in bytes. */
  maskText(text: string): string {
    const bytes = Buffer.from(text, "utf8")
    const masked = this.mask(bytes)
    return masked === bytes ? text : masked.toString("utf8")
  }

  /** A database row with each held value masked in its text and its bytes; the same row when none is there. */
  maskRow(row: RecordRow): RecordRow {
    let out: RecordRow | null = null
    for (const [column, value] of Object.entries(row)) {
      const read = SqlValueSchema.parse(value ?? null)
      let masked: RecordValue | undefined = value
      if (read.type === "text") masked = this.maskText(read.value)
      else if (read.type === "blob") {
        const bytes = Buffer.from(read.value.buffer, read.value.byteOffset, read.value.byteLength)
        const hidden = this.mask(bytes)
        if (hidden !== bytes) masked = new Uint8Array(hidden)
      }
      if (masked === value) continue
      out ??= { ...row }
      out[column] = masked
    }
    return out ?? row
  }

  /**
   * A stream of bytes with each held value masked, piece for piece the same length in all. The last `longest - 1`
   * bytes of what came are held back until the next piece, so a value cut between two pieces is found whole.
   */
  async *stream(source: AsyncIterable<{ bytes: Buffer }> | Iterable<{ bytes: Buffer }>): AsyncGenerator<{ bytes: Buffer }> {
    let pending: Buffer = Buffer.alloc(0)
    for await (const { bytes } of source) {
      const joined = pending.length ? Buffer.concat([pending, bytes]) : bytes
      // A position from here may start a value the next piece ends.
      const settled = joined.length - (this.longest - 1)
      if (settled <= 0) {
        pending = Buffer.from(joined)
        continue
      }
      const found = this.#find(joined, settled)
      let out = joined
      if (found.length) {
        out = Buffer.from(joined)
        for (const { at, print } of found) maskFor(print.name, print.bytes).copy(out, at)
      }
      // A value found before `settled` may end past it: what's held back carries its mask.
      const end = found.reduce((most, each) => Math.max(most, each.at + each.print.bytes), settled)
      const cut = Math.max(settled, Math.min(end, out.length))
      if (cut > settled) {
        // Positions in [settled, cut) are inside a masked value: nothing starts there.
        yield { bytes: Buffer.from(out.subarray(0, cut)) }
        pending = Buffer.from(out.subarray(cut))
      } else {
        yield { bytes: Buffer.from(out.subarray(0, settled)) }
        pending = Buffer.from(out.subarray(settled))
      }
    }
    if (pending.length) yield { bytes: this.mask(pending) }
  }

  /**
   * `value` with each held value hidden as its name (`hiddenValue`) in every string it holds, however deep: read as its
   * JSON, the way a view keeps it. The same object when none is there.
   */
  hide<T>(value: T): T {
    const text = JSON.stringify(value)
    if (text === undefined) return value
    const hidden = this.hideJson(Buffer.from(text, "utf8"))
    // SAFETY: only the contents of JSON strings changed, each to JSON-safe ASCII, so it parses back to `value`'s shape.
    return hidden === null ? value : (JSON.parse(hidden.toString("utf8")) as T)
  }

  /** JSON's bytes with each held value hidden as its name; null when none is there. */
  hideJson(bytes: Uint8Array): Buffer | null {
    const found = this.#find(bytes)
    if (!found.length) return null
    const parts: Buffer[] = []
    let from = 0
    for (const { at, print } of found) {
      parts.push(Buffer.from(bytes.subarray(from, at)), Buffer.from(hiddenValue(print.name), "ascii"))
      from = at + print.bytes
    }
    parts.push(Buffer.from(bytes.subarray(from)))
    return Buffer.concat(parts)
  }
}

/** Where a record store keeps the prints of what each host holds. */
export function heldFolder(recordsFolder: string): string {
  return join(recordsFolder, "held")
}

/**
 * The prints of the values a host holds, kept in a file of its own in the `held` folder (`file`): each value it holds
 * now, and each it held before, `RETIRED_PER_NAME` a name. Values a host held in a life before this one are retired
 * prints from the start. Writes are atomic, one at a time, each the whole file.
 */
export class HeldPrintsWriter {
  readonly #folder: string
  readonly #file: string
  readonly #now: () => number
  #key: Promise<PrintKey> | null = null
  #kept: Promise<KeptPrint[]> | null = null
  #writing: Promise<void> = Promise.resolve()

  constructor(folder: string, file: string, now: () => number = Date.now) {
    this.#folder = folder
    this.#file = join(folder, `${file}.json`)
    this.#now = now
  }

  key(): Promise<PrintKey> {
    this.#key ??= printKey(this.#folder)
    return this.#key
  }

  /** Keeps `values` as what this host holds now, every value it held before and no longer does retired. Resolves once written. */
  hold(values: ReadonlyArray<{ name: string; value: string }>): Promise<void> {
    const write = this.#writing.then(async () => {
      const key = await this.key()
      const kept = await this.#read()
      const now = this.#now()
      const held = values.flatMap(({ name, value }) => printsOf(name, value, key))
      const next = merge(kept, held, now)
      if (sameKept(kept, next)) return
      this.#kept = Promise.resolve(next)
      await mkdir(this.#folder, { recursive: true, mode: 0o700 })
      const temporary = `${this.#file}.${process.pid}.tmp`
      await writeFile(temporary, JSON.stringify({ version: 1, prints: next }), { mode: 0o600 })
      await rename(temporary, this.#file)
    })
    this.#writing = write.catch(() => {})
    return write
  }

  /** Every print this host keeps, held or retired. */
  async prints(): Promise<HeldPrint[]> {
    await this.#writing
    return (await this.#read()).map(({ name, bytes, prefix, digest }) => ({ name, bytes, prefix, digest }))
  }

  #read(): Promise<KeptPrint[]> {
    this.#kept ??= readPrintsFile(this.#file).then((prints) => prints.map((print) => ({ ...print, held: false })))
    return this.#kept
  }
}

async function readPrintsFile(path: string): Promise<KeptPrint[]> {
  const text = await readFile(path, "utf8").catch(() => null)
  if (text === null) return []
  try {
    const parsed = PrintsFileSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.prints : []
  } catch {
    return []
  }
}

/** What a host keeps after holding `held` at `now`: those, then the rest retired, `RETIRED_PER_NAME` a name, newest first. */
function merge(kept: readonly KeptPrint[], held: readonly HeldPrint[], now: number): KeptPrint[] {
  const holding = new Set(held.map((print) => print.digest))
  const next: KeptPrint[] = held.filter((print, index) => held.findIndex((other) => other.digest === print.digest) === index).map((print) => ({ ...print, held: true, at: now }))
  const retired = kept.filter((print) => !holding.has(print.digest)).map((print) => (print.held ? { ...print, held: false, at: now } : print)).sort((left, right) => right.at - left.at)
  // A value's forms are retired together: counted by value, which its forms share a time and name with.
  const values = new Map<string, Set<string>>()
  for (const print of retired) {
    const name = values.get(print.name) ?? new Set<string>()
    const value = `${print.at}`
    if (!name.has(value) && name.size >= RETIRED_PER_NAME) continue
    name.add(value)
    values.set(print.name, name)
    next.push(print)
  }
  return next.slice(0, Math.max(PRINTS_MOST, next.filter((print) => print.held).length))
}

function sameKept(left: readonly KeptPrint[], right: readonly KeptPrint[]): boolean {
  if (left.length !== right.length) return false
  return left.every((print, index) => print.digest === right[index]?.digest && print.held === right[index]?.held)
}

/** The values a cloud machine's agent placed for its processes (`/run/mako/secrets/borrow/vars`, one file a name). */
export function placedVariablesFolder(): string {
  return join(process.env.MAKO_BORROW_DIR ?? "/run/mako/secrets/borrow", "vars")
}

/**
 * What a process that captures or serves sessions hides: every print in the record store's `held` folder, every host's,
 * and the values its machine's agent placed, read where they are. Looked at again at most every `LOOK_MS`, read again
 * only when a file changed. Null while nothing is held, so a capture costs nothing more.
 */
export class HeldPrints {
  readonly #folder: string
  readonly #placed: string | null
  #lookedAt = -Infinity
  #mark = ""
  #stamp = ""
  #current: HeldRedaction | null = null
  #looking: Promise<HeldRedaction | null> | null = null

  constructor(recordsFolder: string, options: { placed?: string | null } = {}) {
    this.#folder = heldFolder(recordsFolder)
    this.#placed = options.placed === undefined ? placedVariablesFolder() : options.placed
  }

  /** What is held now, as last read: for a step that can't wait. */
  last(): HeldRedaction | null {
    return this.#current
  }

  /** What is held now: the folders' own times looked at each call, their files read again only when one moved. */
  current(): Promise<HeldRedaction | null> {
    // Each call looks for itself, after any look under way: one that began before a host's write would miss it.
    const look = (this.#looking ?? Promise.resolve(null)).catch(() => null).then(() => this.#lookNow())
    this.#looking = look
    void look.finally(() => {
      if (this.#looking === look) this.#looking = null
    }).catch(() => {})
    return look
  }

  async #lookNow(): Promise<HeldRedaction | null> {
    const mark = (await Promise.all([this.#folder, this.#placed].map((folder) => (folder ? stat(folder).then((info) => `${info.mtimeMs}:${info.ino}`, () => "none") : "")))).join("|")
    if (mark === this.#mark && Date.now() - this.#lookedAt < LOOK_MS) return this.#current
    this.#mark = mark
    return this.#look()
  }

  async #look(): Promise<HeldRedaction | null> {
    const files = await listed(this.#folder)
    const placed = this.#placed ? await listed(this.#placed) : []
    const stamp = JSON.stringify([files, placed])
    this.#lookedAt = Date.now()
    if (stamp === this.#stamp) return this.#current
    const prints = (await Promise.all(files.filter(([name]) => name.endsWith(".json") && name !== KEY_FILE).map(([name]) => readPrintsFile(join(this.#folder, name))))).flat()
    const values = this.#placed ? await placedValues(this.#placed, placed.map(([name]) => name)) : []
    if (!prints.length && !values.length) {
      this.#stamp = stamp
      this.#current = null
      return null
    }
    const key = values.length ? await printKey(this.#folder) : await readKey(this.#folder)
    if (!key) return this.#current
    const all: HeldPrint[] = [...prints, ...values.flatMap(({ name, value }) => printsOf(name, value, key))]
    this.#current = all.length ? new HeldRedaction(all, key) : null
    this.#stamp = stamp
    return this.#current
  }
}

async function readKey(folder: string): Promise<PrintKey | null> {
  const text = await readFile(join(folder, KEY_FILE), "utf8").catch(() => null)
  if (text === null) return null
  const parsed = KeyFileSchema.safeParse(JSON.parse(text))
  return parsed.success ? { salt: Buffer.from(parsed.data.salt, "hex"), base: parsed.data.base | 1 } : null
}

/** Each file in `folder` with its size and time, by name; none when there's no folder. */
async function listed(folder: string): Promise<Array<[string, number, number]>> {
  const names = await readdir(folder).catch(() => [])
  const each = await Promise.all(names.sort().map(async (name): Promise<[string, number, number] | null> => {
    const info = await stat(join(folder, name)).catch(() => null)
    return info?.isFile() ? [name, info.size, info.mtimeMs] : null
  }))
  return each.filter((entry): entry is [string, number, number] => entry !== null)
}

async function placedValues(folder: string, names: readonly string[]): Promise<Array<{ name: string; value: string }>> {
  const read = await Promise.all(names.filter((name) => VARIABLE_NAME.test(name)).map(async (name) => ({ name, value: await readFile(join(folder, name), "utf8").catch(() => "") })))
  return read.filter((each) => each.value.length >= REDACT_MIN_CHARS)
}

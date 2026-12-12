import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto"
import type { BigIntStats } from "node:fs"
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises"
import { basename, dirname, join, sep } from "node:path"
import { z } from "zod"
import { borrowSealContext, type Borrower, type Lease, type Refusal } from "@mako/protocol/borrow"
import { stagedLeftover, stageFile, writeFileAtomically, type StagedFile } from "@mako/lazy/atomic-file"
import { withFileLock } from "./file-lock.js"
import { hostWarn } from "./host-log.js"
import { KeychainUnavailable, type LegacySafeStorage } from "./secure-storage.js"

/**
 * Every secret the host keeps, of every kind, in one store with one record
 * and one set of rules (Wayfinder: one secret system). No domain reaches the
 * keychain or a credential file itself; each is handed a `Secrets`.
 *
 * On the Mac the values are sealed with AES-256-GCM under one data key,
 * itself wrapped with AES-256-GCM under a 256-bit key the keychain keeps
 * (`data-key.ts`). In the cloud the machine agent delivers the same records to
 * tmpfs. A test uses the in-memory store. One contract test holds all three
 * to the same behaviour (`scripts/test-secrets.ts`).
 */

export const SECRET_KINDS = [
  /** A key the person saved in Settings: the Cursor key, a utility model's key. */
  "saved-key",
  /** A harness's own sign-in, declared by its driver. */
  "harness-sign-in",
  /** A file a recipe carries into a checkout, like a project's `.env`. */
  "credentials-file",
  /** A site's cookies and storage for the project's sign-in browser. */
  "browser-sign-in",
  /** This host's own sign-in to Mako's cloud. */
  "mako-sign-in",
  /** A value a server on Mako's MCP list names (`tools/mcp-list.ts`): `<server>/<secret>`. */
  "mcp-secret",
  /** A server on Mako's MCP list signed in with OAuth (`tools/mcp-oauth.ts`): its tokens, by the server's key. */
  "mcp-oauth",
] as const
export type SecretKind = (typeof SECRET_KINDS)[number]

const SEGMENT = "[a-z0-9][a-z0-9._-]{0,63}"
const NamePattern = new RegExp(`^${SEGMENT}(?:/${SEGMENT}){0,3}$`)
const KindSchema = z.enum(SECRET_KINDS)
const NameSchema = z
  .string()
  .regex(
    NamePattern,
    "A secret's name is up to four lowercase segments joined by /"
  )
const ExpirySchema = z
  .string()
  .refine(
    (value) => Number.isFinite(Date.parse(value)),
    "An expiry is an ISO time"
  )
/** Big enough for a browser sign-in's cookies; small enough to read whole. */
const MAX_VALUE_BYTES = 1024 * 1024

/** What a secret is for, never its value: safe to list, log and show. */
export interface SecretListing {
  readonly kind: SecretKind
  readonly name: string
  /** Opaque and new on every write; never derived from the value. */
  readonly version: string
  readonly savedAt: string
  /** When the provider said the value lapses; `null` when it didn't. */
  readonly expiresAt: string | null
}

export interface SecretRecord extends SecretListing {
  readonly value: string
}

/** Compare under the same lock as the mutation. Null means the name must still be absent. */
export interface SecretCondition {
  ifVersion?: string | null
}

export class SecretChanged extends Error {
  constructor() { super("The saved record changed.") }
}

function checkVersion(condition: SecretCondition, record?: SecretListing | null): void {
  if (condition.ifVersion !== undefined && condition.ifVersion !== (record?.version ?? null)) throw new SecretChanged()
}

export interface SecretWrite extends SecretCondition {
  /** When the provider said the value lapses. */
  expiresAt?: string | null
  /** Optional work may stop waiting for a borrowing lock; a write already holding it finishes atomically. */
  signal?: AbortSignal
}

/** A value lent to a Thread (`Secrets.lend`), or why it wasn't. */
export type Lent = { lease: Lease; record: SecretRecord } | { refusal: Refusal }

export interface Secrets {
  /** Whether a write outlives this process: the keychain answers, or the cloud's store is mounted. */
  durable(): Promise<boolean>
  /** The record, or `null` when none is saved. Throws {@link SecretLocked} when one is saved but can't be opened here. */
  read(kind: SecretKind, name: string): Promise<SecretRecord | null>
  /** Replace the record with a new version. Throws {@link SecretUnavailable} when nothing can be kept. */
  write(
    kind: SecretKind,
    name: string,
    value: string,
    options?: SecretWrite
  ): Promise<SecretRecord>
  delete(kind: SecretKind, name: string, condition?: SecretCondition): Promise<void>
  /** Every saved record of this kind, by name, without values. */
  list(kind: SecretKind): Promise<SecretListing[]>
  /**
   * A saved value for a Thread on this device, under a lease of the device's grant (`GrantedSecrets.lend`): the lease
   * log records it by name and version, never by value. Absent where the store keeps no grants; a reader reads then.
   */
  lend?(kind: SecretKind, name: string, borrower: Omit<Borrower, "account" | "place">, why: string, correlationId: string): Promise<Lent>
}

/**
 * A secret is saved but this host can't open it. `unavailable`: the keychain
 * doesn't answer (locked, or no login keychain). `unreadable`: it answered,
 * but the record was sealed under another key, or was changed.
 */
export class SecretLocked extends Error {
  readonly reason: "unavailable" | "unreadable"
  constructor(reason: "unavailable" | "unreadable") {
    super(
      reason === "unavailable"
        ? "The keychain that opens this secret is unavailable"
        : "This secret can't be opened with this keychain"
    )
    this.name = "SecretLocked"
    this.reason = reason
  }
}

export class SecretUnavailable extends Error {
  constructor() {
    super(
      "Nothing can be kept securely on this host: the keychain is unavailable"
    )
    this.name = "SecretUnavailable"
  }
}

function checked(kind: SecretKind, name: string): void {
  KindSchema.parse(kind)
  NameSchema.parse(name)
}

function written(
  kind: SecretKind,
  name: string,
  value: string,
  options: SecretWrite
): SecretRecord {
  checked(kind, name)
  if (Buffer.byteLength(value) > MAX_VALUE_BYTES)
    throw new Error("A secret's value is at most 1 MiB")
  const expiresAt = options.expiresAt
    ? ExpirySchema.parse(options.expiresAt)
    : null
  return {
    kind,
    name,
    version: randomUUID(),
    savedAt: new Date().toISOString(),
    value,
    expiresAt,
  }
}

function listing({
  kind,
  name,
  version,
  savedAt,
  expiresAt,
}: SecretListing): SecretListing {
  return { kind, name, version, savedAt, expiresAt }
}

/** Records in memory, gone with the process: for tests, and for a host that must not write its profile. */
export function memorySecrets({
  durable = true,
}: { durable?: boolean } = {}): Secrets {
  const records = new Map<string, SecretRecord>()
  const key = (kind: SecretKind, name: string) => `${kind}\0${name}`
  return {
    durable: async () => durable,
    async read(kind, name) {
      checked(kind, name)
      return records.get(key(kind, name)) ?? null
    },
    async write(kind, name, value, options = {}) {
      const record = written(kind, name, value, options)
      if (!durable) throw new SecretUnavailable()
      checkVersion(options, records.get(key(kind, name)))
      records.set(key(kind, name), record)
      return record
    },
    async delete(kind, name, condition = {}) {
      checked(kind, name)
      checkVersion(condition, records.get(key(kind, name)))
      records.delete(key(kind, name))
    },
    async list(kind) {
      KindSchema.parse(kind)
      return [...records.values()]
        .filter((record) => record.kind === kind)
        .map(listing)
        .sort((a, b) => a.name.localeCompare(b.name))
    },
  }
}

/**
 * How a file store keeps values. The record's kind, name and version are
 * bound into the seal, so a record copied over another, renamed, or given
 * another version's label doesn't open.
 */
export interface SecretSealer {
  readonly format: "aes-256-gcm" | "plain"
  available(): Promise<boolean>
  withLock?<T>(work: () => Promise<T>, needsKey?: boolean): Promise<T>
  seal(value: string, context: string): Promise<string>
  open(sealed: string, context: string): Promise<string>
}

/** The data key a sealer uses, from wherever this host keeps it. */
export interface SecretKey {
  available(): Promise<boolean>
  /** The 32-byte key; with `create`, made on first use. `null` when none exists and `create` is false. */
  key(create: boolean, id?: string): Promise<Buffer | null>
  /** Check where the key is kept again before the next `key`: a record didn't open under the one it gave. */
  refresh?(): void
  /**
   * Runs a record write or delete under the store's lock, serialized with data-key changes, rotation included. With
   * `needsKey` (the default) the key is opened, or made, before the lock is taken, and only checked under it: the
   * keychain is never asked while the lock is held.
   */
  withLock?<T>(work: () => Promise<T>, needsKey?: boolean): Promise<T>
}

/** A public identifier for a random 256-bit data key, never its value. */
export function keyId(key: Buffer): string {
  return createHash("sha256").update("mako-data-key\0").update(key).digest("base64url")
}

export function aesSealer(source: SecretKey, { identify = false }: { identify?: boolean } = {}): SecretSealer {
  const withLock = source.withLock
  return {
    format: "aes-256-gcm",
    available: () => source.available(),
    ...(withLock && { withLock: <T>(work: () => Promise<T>, needsKey = true) => withLock(work, needsKey) }),
    async seal(value, context) {
      const key = await source.key(true)
      if (!key) throw new SecretUnavailable()
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", key, iv)
      cipher.setAAD(Buffer.from(context))
      const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
      return (identify ? `${keyId(key)}:` : "") + [iv, cipher.getAuthTag(), data]
        .map((part) => part.toString("base64url"))
        .join(".")
    },
    async open(sealed, context) {
      if (!(await source.available())) throw new SecretLocked("unavailable")
      const separator = sealed.indexOf(":")
      const id = separator < 0 ? undefined : sealed.slice(0, separator)
      if (id !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(id)) throw new SecretLocked("unreadable")
      const key = await source.key(false, id)
      try {
        return decrypt(key, id, sealed, separator, context)
      } catch (error) {
        // A key taken from a recent check may have changed since: check again, and open with the key that's there now.
        if (!source.refresh) throw error
        source.refresh()
        const again = await source.key(false, id)
        if (!again || (key && again.equals(key))) throw error
        return decrypt(again, id, sealed, separator, context)
      }
    },
  }
}

/** The value `sealed` holds under `key`, `id` being the key it names; {@link SecretLocked} when it doesn't open. */
function decrypt(key: Buffer | null, id: string | undefined, sealed: string, separator: number, context: string): string {
  if (!key || (id !== undefined && keyId(key) !== id)) throw new SecretLocked("unreadable")
  const [iv, tag, data, ...extra] = (separator < 0 ? sealed : sealed.slice(separator + 1))
    .split(".")
    .map((part) => Buffer.from(part, "base64url"))
  if (
    !iv ||
    !tag ||
    !data ||
    extra.length ||
    iv.length !== 12 ||
    tag.length !== 16
  )
    throw new SecretLocked("unreadable")
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAAD(Buffer.from(context))
    decipher.setAuthTag(tag)
    return Buffer.concat([
      decipher.update(data),
      decipher.final(),
    ]).toString("utf8")
  } catch {
    throw new SecretLocked("unreadable")
  }
}

/** Values kept as they are, for tmpfs in the cloud: memory the machine agent filled, never a disk. */
export function plainSealer(): SecretSealer {
  return {
    format: "plain",
    available: async () => true,
    seal: async (value) => value,
    open: async (sealed) => sealed,
  }
}

/**
 * A data key kept in a file of its own, mode 0600, for a machine with no
 * keychain and no desktop to hand one over, such as a Linux server: the file
 * is the key, as an SSH host key is, so whoever can read it can open the
 * store. Its text is the key's 32 bytes in base64 (or base64url), so one made
 * elsewhere (`head -c 32 /dev/urandom | base64`) works too. Made on first use;
 * two hosts racing to make it read the winner's.
 */
export function fileKey(path: string): SecretKey {
  let known: Buffer | undefined
  const read = async (): Promise<Buffer | null> => {
    let text: string
    try {
      text = await readFile(path, "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
      throw new SecretLocked("unavailable")
    }
    const key = Buffer.from(text.trim(), "base64")
    if (key.length !== 32) throw new SecretLocked("unreadable")
    return key
  }
  const make = async (): Promise<Buffer> => {
    const key = randomBytes(32)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    try {
      await writeFileAtomically(path, `${key.toString("base64")}\n`, { exclusive: true, durable: true })
      return key
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        const theirs = await read()
        if (theirs) return theirs
      }
      throw error
    }
  }
  return {
    available: async () => true,
    async key(create) {
      if (known) return known
      const found = await read()
      if (found) return (known = found)
      if (!create) return null
      return (known = await make())
    },
  }
}

/** The account this device's own broker keeps its grants in, whoever is signed in. */
export const DEVICE_ACCOUNT = "local"

/** The grant a saved record is lent under: one per version, so a new value is a new grant and the old one ends. */
export function secretGrantId({ kind, name, version }: Pick<SecretListing, "kind" | "name" | "version">): string {
  return `secret:${createHash("sha256").update(`${kind}\0${name}`).digest("hex").slice(0, 32)}:${version}`
}

/**
 * Format 1 sealed under the store's own context; format 2 under borrowing's one seal, as every value Mako lends is.
 * This build reads both and writes `SECRET_WRITE_FORMAT`. Ordinary reads leave records unchanged; the one-time
 * data-key rotation re-seals them under the same format/context and preserves every listing field. Rotated seals
 * carry a key-id prefix so a killed sweep can distinguish the two generations.
 */
export const SECRET_READ_FORMATS = [1, 2] as const
/**
 * The format new records are written in. It stays 1 until the oldest build that may still open this store (the app's
 * rollback floor) reads format 2; raising it then is the whole migration, since records move as they're rewritten.
 */
export const SECRET_WRITE_FORMAT: (typeof SECRET_READ_FORMATS)[number] = 1

const FileRecordSchema = z.lazy(() => z.object({
  format: z.union([z.literal(1), z.literal(2)]),
  sealer: z.enum(["aes-256-gcm", "plain"]),
  kind: KindSchema,
  name: NameSchema,
  version: z.string().uuid(),
  savedAt: z.string(),
  expiresAt: ExpirySchema.nullable(),
  sealed: z.string(),
}))
type FileRecord = z.infer<typeof FileRecordSchema>
const MAX_FILE_BYTES = 2 * MAX_VALUE_BYTES

function sealContext(record: Pick<SecretListing, "kind" | "name" | "version">, format: FileRecord["format"]): string {
  if (format === 1) return `mako-secret\0${record.kind}\0${record.name}\0${record.version}`
  return borrowSealContext(DEVICE_ACCOUNT, secretGrantId(record), record.version)
}

/**
 * One file per record at `<root>/<kind>/<name>.json`, mode 0600, replaced by
 * rename so a reader sees the old record or the new one. What a record is for
 * stays readable, so listing never asks the keychain; only the value is sealed.
 * A record sealed some other way than this store's is never opened: a plain
 * record dropped into the Mac's store is not trusted as a secret.
 */
export function fileSecrets(root: string, sealer: SecretSealer): Secrets {
  const pathOf = (kind: SecretKind, name: string) =>
    join(root, kind, ...`${name}.json`.split("/"))
  let writes: Promise<unknown> = Promise.resolve()
  const queued = <T>(task: () => Promise<T>): Promise<T> => {
    const next = writes.then(task)
    writes = next.catch(() => undefined)
    return next
  }

  /** The record, and which file it was read from (`statIdentity`), so a reader can tell it was replaced since. */
  const loadFile = async (
    kind: SecretKind,
    name: string
  ): Promise<{ stored: FileRecord; identity: string } | null> => {
    const path = pathOf(kind, name)
    let text: string
    let identity: string
    try {
      const stats = await stat(path, { bigint: true })
      if (stats.size > BigInt(MAX_FILE_BYTES))
        throw new SecretLocked("unreadable")
      identity = statIdentity(stats)
      text = await readFile(path, "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null
      throw error instanceof SecretLocked
        ? error
        : new SecretLocked("unreadable")
    }
    const parsed = FileRecordSchema.safeParse(JSON.parse(text))
    if (
      !parsed.success ||
      parsed.data.kind !== kind ||
      parsed.data.name !== name
    )
      throw new SecretLocked("unreadable")
    return { stored: parsed.data, identity }
  }
  const load = async (kind: SecretKind, name: string): Promise<FileRecord | null> => (await loadFile(kind, name))?.stored ?? null

  /** The record as one file, in the format this build writes, replacing what was there by rename. */
  const put = async (record: SecretRecord): Promise<void> => {
    const file: FileRecord = { format: SECRET_WRITE_FORMAT, sealer: sealer.format, ...listing(record), sealed: await sealer.seal(record.value, sealContext(record, SECRET_WRITE_FORMAT)) }
    const path = pathOf(record.kind, record.name)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFileAtomically(path, JSON.stringify(file))
  }
  const secrets: Secrets = {
    durable: () => sealer.available(),
    async read(kind, name) {
      checked(kind, name)
      for (let attempt = 1; ; attempt++) {
        let loaded: Awaited<ReturnType<typeof loadFile>>
        try {
          loaded = await loadFile(kind, name)
        } catch (error) {
          throw error instanceof SecretLocked
            ? error
            : new SecretLocked("unreadable")
        }
        if (!loaded) return null
        const { stored, identity } = loaded
        if (stored.sealer !== sealer.format) throw new SecretLocked("unreadable")
        try {
          return { ...listing(stored), value: await sealer.open(stored.sealed, sealContext(stored, stored.format)) }
        } catch (error) {
          // Replaced while its key was opened, as a rotation re-seals it under the key handed over after: read it again.
          const replaced = error instanceof SecretLocked && error.reason === "unreadable" && attempt < 3 && (await fileIdentity(pathOf(kind, name)).catch(() => null)) !== identity
          if (!replaced) throw error
        }
      }
    },
    async write(kind, name, value, options = {}) {
      const record = written(kind, name, value, options)
      if (!(await sealer.available())) throw new SecretUnavailable()
      if (options.ifVersion !== undefined) checkVersion(options, await load(kind, name))
      await put(record)
      return record
    },
    async delete(kind, name, condition = {}) {
      checked(kind, name)
      if (condition.ifVersion !== undefined) checkVersion(condition, await load(kind, name))
      await rm(pathOf(kind, name), { force: true })
    },
    async list(kind) {
      KindSchema.parse(kind)
      const directory = join(root, kind)
      const files = await readdir(directory, { recursive: true }).catch(
        () => []
      )
      const found: SecretListing[] = []
      for (const file of files) {
        if (!file.endsWith(".json")) continue
        const name = file.slice(0, -".json".length).split(sep).join("/")
        if (!NamePattern.test(name)) continue
        const stored = await load(kind, name).catch(() => null)
        if (!stored) continue
        found.push(listing(stored))
      }
      return found.sort((a, b) => a.name.localeCompare(b.name))
    },
  }
  const locked = async <T>(work: () => Promise<T>, needsKey = true) => {
    if (sealer.withLock) return sealer.withLock(work, needsKey)
    // File keys and temporary stores have no keychain lock. Other hosts can still share their directory.
    await mkdir(root, { recursive: true, mode: 0o700 })
    return withFileLock(join(root, "records.lock"), work)
  }
  // Changes go one at a time, each under the store's lock. Reads and listings wait only for the changes queued before
  // them, and run side by side: a record is replaced by rename, so a reader sees it whole, and a record names the key
  // that sealed it. An absent record needs no key, and a listing never does.
  return {
    durable: secrets.durable,
    read: async (kind, name) => {
      checked(kind, name)
      await writes
      return secrets.read(kind, name)
    },
    write: (kind, name, value, options) => queued(() => locked(() => secrets.write(kind, name, value, options))),
    delete: (kind, name, condition) => queued(() => locked(() => secrets.delete(kind, name, condition), false)),
    list: async (kind) => {
      await writes
      return secrets.list(kind)
    },
  }
}

/** A record the rotation couldn't open, moved out of the store to quarantine: what it was, never its value. */
export interface QuarantinedRecord {
  readonly kind: SecretKind
  readonly name: string
  readonly reason: string
}

export interface RotationReport {
  /** Records re-sealed under the new key. */
  moved: number
  /** Records that couldn't be opened, each moved to `<root>/quarantine`. */
  quarantined: QuarantinedRecord[]
}

/** A rotation's records couldn't be staged: nothing was published and no record changed. */
export class RotationNotStaged extends Error {
  constructor(cause: unknown) {
    super(`The store's records couldn't be staged for rotation: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = "RotationNotStaged"
  }
}

/** Why a record can't be opened: it is quarantined, and never holds up the others. */
class Unopenable extends Error {}

const ROTATION_TAG = "rotation"

const statIdentity = (stats: BigIntStats) => `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`

async function fileIdentity(path: string): Promise<string | null> {
  try {
    return statIdentity(await stat(path, { bigint: true }))
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

/**
 * Re-seal a store under its data-key lock, keeping every listing field, particularly the version grants and leases
 * name. Every record is first staged, re-sealed, beside itself; only then is `publish` called (a fresh rotation
 * publishes both keys there) and each staged record put in place by rename. A failure while staging leaves the store
 * as it was ({@link RotationNotStaged}). A record that can't be opened (sealed under a key the store no longer has,
 * cut short, not a record, too large, or sealed some other way) is moved to `<root>/quarantine/<kind>/` and named in
 * the report; the rest rotate. Moved seals carry the new key's id, so a sweep run again after a kill skips them.
 */
export async function rotateSecretRecords(root: string, previous: Buffer, next: Buffer, { checkpoint, publish }: { checkpoint: (step: string) => Promise<void>; publish: () => Promise<void> }): Promise<RotationReport> {
  const id = keyId(next)
  const opener = aesSealer({ available: async () => true, key: async (_create, wanted) => wanted === id ? next : previous })
  const writer = aesSealer({ available: async () => true, key: async () => next }, { identify: true })
  const report: RotationReport = { moved: 0, quarantined: [] }

  const quarantine = async (kind: SecretKind, relative: string, reason: string) => {
    const name = relative.slice(0, -".json".length).split(sep).join("/")
    const target = join(root, "quarantine", kind, `${relative.slice(0, -".json".length)}.${Date.now()}.json`)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await rename(join(root, kind, relative), target)
    report.quarantined.push({ kind, name, reason })
    // Logged as it moves, so a rotation killed after it still says so; what the record is for, never its value.
    hostWarn("secrets", "a saved secret couldn't be opened; it was moved to quarantine and will be asked for again", { kind, name, reason })
  }

  /** The record at `relative` re-sealed and staged beside it; `null` when it needs nothing, or isn't there now. */
  const stage = async (kind: SecretKind, relative: string): Promise<{ staged: StagedFile; identity: string } | null> => {
    const path = join(root, kind, relative)
    let text: string
    let identity: string
    try {
      const stats = await stat(path, { bigint: true })
      identity = statIdentity(stats)
      if (stats.size > BigInt(MAX_FILE_BYTES)) throw new Unopenable("too large")
      text = await readFile(path, "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
      if (error instanceof Unopenable) throw error
      throw new Unopenable(`can't be read: ${error instanceof Error && "code" in error ? String(error.code) : "unknown"}`)
    }
    let record: FileRecord
    try {
      record = FileRecordSchema.parse(JSON.parse(text))
    } catch {
      throw new Unopenable("not a record")
    }
    if (record.kind !== kind || `${record.name}.json` !== relative.split(sep).join("/")) throw new Unopenable("filed under another name")
    if (record.sealer !== "aes-256-gcm") throw new Unopenable("sealed some other way")
    const context = sealContext(record, record.format)
    let value: string
    try {
      // Authenticate even an already-moved record before retiring the previous key.
      value = await opener.open(record.sealed, context)
    } catch {
      throw new Unopenable("sealed under a key this store doesn't have, or changed")
    }
    if (record.sealed.startsWith(`${id}:`)) return null
    const staged = await stageFile(path, JSON.stringify({ ...record, sealed: await writer.seal(value, context) }), { durable: true, tag: ROTATION_TAG })
    return { staged, identity }
  }

  const ready: { kind: SecretKind; relative: string; staged: StagedFile; identity: string }[] = []
  try {
    for (const kind of SECRET_KINDS) {
      const directory = join(root, kind)
      let files: string[]
      try { files = await readdir(directory, { recursive: true }) }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue
        throw error
      }
      // What a killed run staged and never put in place.
      for (const file of files) if (stagedLeftover(basename(file), ROTATION_TAG)) await rm(join(directory, file), { force: true })
      for (const relative of files.sort()) {
        if (!relative.endsWith(".json")) continue
        let staged: Awaited<ReturnType<typeof stage>>
        try {
          staged = await stage(kind, relative)
        } catch (error) {
          if (!(error instanceof Unopenable)) throw error
          await quarantine(kind, relative, error.message)
          continue
        }
        if (!staged) continue
        ready.push({ kind, relative, ...staged })
        await checkpoint(`record-ready:${kind}/${relative.slice(0, -".json".length).split(sep).join("/")}`)
      }
    }
  } catch (error) {
    await Promise.all(ready.map(({ staged }) => staged.discard()))
    throw new RotationNotStaged(error)
  }

  await publish()
  for (const { kind, relative, staged, identity } of ready) {
    const name = relative.slice(0, -".json".length).split(sep).join("/")
    if ((await fileIdentity(join(root, kind, relative))) !== identity) {
      // Changed since it was staged, by a build that writes without the lock: stage it again from what it holds now.
      await staged.discard()
      let again: Awaited<ReturnType<typeof stage>>
      try {
        again = await stage(kind, relative)
      } catch (error) {
        if (!(error instanceof Unopenable)) throw error
        await quarantine(kind, relative, error.message)
        continue
      }
      if (!again) continue
      await again.staged.commit()
    } else await staged.commit()
    report.moved++
    await checkpoint(`record-moved:${kind}/${name}`)
  }
  return report
}

/**
 * Where older builds kept a domain's secrets, each sealed by `safeStorage` in
 * a file of its own. Each domain declares its own; the host combines them.
 */
export interface LegacyFiles {
  /** The older file for this record, or `null` when there never was one. */
  path(kind: SecretKind, name: string): string | null
  /** The names of this kind older builds saved. */
  names(kind: SecretKind): Promise<string[]>
}

export interface LegacySecretFiles extends LegacyFiles {
  /** LEGACY: the `safeStorage` that sealed them, read only to move them into the store. */
  encryption: LegacySafeStorage
}

/** Every domain's older files, as one. */
export function legacyFiles(sources: readonly LegacyFiles[]): LegacyFiles {
  return {
    path: (kind, name) =>
      sources
        .map((source) => source.path(kind, name))
        .find((path) => path !== null) ?? null,
    names: async (kind) =>
      (await Promise.all(sources.map((source) => source.names(kind)))).flat(),
  }
}

/** The names older builds saved in `directory` as `<name><extension>`. */
export async function legacyNamesIn(
  directory: string,
  extension: string
): Promise<string[]> {
  const entries = await readdir(directory).catch(() => [])
  return entries
    .filter((entry) => entry.endsWith(extension))
    .map((entry) => entry.slice(0, -extension.length))
}

/**
 * The store, taking over each older file the first time its record is asked
 * for: the value moves into a record and the file is removed. While the
 * keychain can't open the file it stays where it is, and reading it says the
 * secret is locked, as the older build did. A record saved since wins and the
 * older file is dropped.
 */
export function adoptingLegacy(
  secrets: Secrets,
  legacy: LegacySecretFiles
): Secrets {
  const adopted = new Set<string>()
  const adopting = new Map<string, Promise<void>>()
  const adopt = (kind: SecretKind, name: string): Promise<void> => {
    const key = `${kind}\0${name}`
    if (adopted.has(key)) return Promise.resolve()
    let running = adopting.get(key)
    if (!running) {
      running = (async () => {
        try {
          await take(kind, name)
          adopted.add(key)
        } finally {
          adopting.delete(key)
        }
      })()
      adopting.set(key, running)
    }
    return running
  }
  const take = async (kind: SecretKind, name: string): Promise<void> => {
    const path = legacy.path(kind, name)
    if (!path) return
    let sealed: Buffer
    try {
      sealed = await readFile(path)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return
      throw new SecretLocked("unreadable")
    }
    if (await secrets.read(kind, name)) {
      await rm(path, { force: true })
      return
    }
    if (!(await legacy.encryption.available()))
      throw new SecretLocked("unavailable")
    let value: string
    try {
      value = await legacy.encryption.decrypt(sealed)
    } catch (error) {
      throw new SecretLocked(error instanceof KeychainUnavailable ? "unavailable" : "unreadable")
    }
    await secrets.write(kind, name, value)
    await rm(path, { force: true })
  }
  return {
    durable: () => secrets.durable(),
    async read(kind, name) {
      checked(kind, name)
      await adopt(kind, name)
      return secrets.read(kind, name)
    },
    async write(kind, name, value, options) {
      const record = await secrets.write(kind, name, value, options)
      const path = legacy.path(kind, name)
      if (path) await rm(path, { force: true })
      adopted.add(`${kind}\0${name}`)
      return record
    },
    async delete(kind, name, condition = {}) {
      checked(kind, name)
      const path = legacy.path(kind, name)
      if (path && condition.ifVersion === undefined) await rm(path, { force: true })
      await secrets.delete(kind, name, condition)
      if (path && condition.ifVersion !== undefined) await rm(path, { force: true })
      adopted.add(`${kind}\0${name}`)
    },
    async list(kind) {
      const waiting: SecretListing[] = []
      for (const name of await legacy.names(kind)) {
        if (!NamePattern.test(name)) continue
        await adopt(kind, name).catch(() => {
          waiting.push({
            kind,
            name,
            version: "legacy",
            savedAt: "",
            expiresAt: null,
          })
        })
      }
      const saved = await secrets.list(kind)
      const names = new Set(saved.map((entry) => entry.name))
      return [
        ...saved,
        ...waiting.filter((entry) => !names.has(entry.name)),
      ].sort((a, b) => a.name.localeCompare(b.name))
    },
  }
}

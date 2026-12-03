import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto"
import {
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { dirname, join, sep } from "node:path"
import { z } from "zod"
import { borrowSealContext } from "@mako/protocol/borrow"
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

export interface SecretWrite {
  /** When the provider said the value lapses. */
  expiresAt?: string | null
  /** Optional work may stop waiting for a borrowing lock; a write already holding it finishes atomically. */
  signal?: AbortSignal
}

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
  delete(kind: SecretKind, name: string): Promise<void>
  /** Every saved record of this kind, by name, without values. */
  list(kind: SecretKind): Promise<SecretListing[]>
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
      records.set(key(kind, name), record)
      return record
    },
    async delete(kind, name) {
      checked(kind, name)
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
  /** Serialize the whole record operation with data-key changes, including rotation. */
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
    ...(withLock && { withLock: <T>(work: () => Promise<T>, needsKey = true) => withLock(async () => {
      // A desktop may rotate while resolving the key. Do so before loading a record.
      if (needsKey) await source.key(false)
      return work()
    }, needsKey) }),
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
    },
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
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${key.toString("base64")}\n`, { mode: 0o600, flag: "wx" })
      await link(temporary, path)
      return key
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        const theirs = await read()
        if (theirs) return theirs
      }
      throw error
    } finally {
      await rm(temporary, { force: true })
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

const FileRecordSchema = z.object({
  format: z.union([z.literal(1), z.literal(2)]),
  sealer: z.enum(["aes-256-gcm", "plain"]),
  kind: KindSchema,
  name: NameSchema,
  version: z.string().uuid(),
  savedAt: z.string(),
  expiresAt: ExpirySchema.nullable(),
  sealed: z.string(),
})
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

  const load = async (
    kind: SecretKind,
    name: string
  ): Promise<FileRecord | null> => {
    const path = pathOf(kind, name)
    let text: string
    try {
      if ((await stat(path)).size > MAX_FILE_BYTES)
        throw new SecretLocked("unreadable")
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
    return parsed.data
  }

  /** The record as one file, in the format this build writes, replacing what was there by rename. */
  const put = async (record: SecretRecord): Promise<void> => {
    const file: FileRecord = { format: SECRET_WRITE_FORMAT, sealer: sealer.format, ...listing(record), sealed: await sealer.seal(record.value, sealContext(record, SECRET_WRITE_FORMAT)) }
    const path = pathOf(record.kind, record.name)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(file), { mode: 0o600, flag: "wx" })
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  const secrets: Secrets = {
    durable: () => sealer.available(),
    async read(kind, name) {
      checked(kind, name)
      let stored: FileRecord | null
      try {
        stored = await load(kind, name)
      } catch (error) {
        throw error instanceof SecretLocked
          ? error
          : new SecretLocked("unreadable")
      }
      if (!stored) return null
      if (stored.sealer !== sealer.format) throw new SecretLocked("unreadable")
      return { ...listing(stored), value: await sealer.open(stored.sealed, sealContext(stored, stored.format)) }
    },
    async write(kind, name, value, options = {}) {
      const record = written(kind, name, value, options)
      if (!(await sealer.available())) throw new SecretUnavailable()
      await put(record)
      return record
    },
    async delete(kind, name) {
      checked(kind, name)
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
  const locked = <T>(work: () => Promise<T>, needsKey = true) => sealer.withLock ? sealer.withLock(work, needsKey) : work()
  return {
    durable: secrets.durable,
    read: (kind, name) => queued(async () => {
      checked(kind, name)
      // An absent record needs no keychain. Check only existence here; its contents are loaded under the lock.
      try { await stat(pathOf(kind, name)) }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
        throw new SecretLocked("unreadable")
      }
      return locked(() => secrets.read(kind, name))
    }),
    write: (kind, name, value, options) => queued(() => locked(() => secrets.write(kind, name, value, options))),
    delete: (kind, name) => queued(() => locked(() => secrets.delete(kind, name), false)),
    list: (kind) => queued(() => locked(() => secrets.list(kind), false)),
  }
}

/**
 * Re-seal a store under its data-key lock. Both keys must already be durable.
 * An atomic rename advances one record; its key id makes a repeated sweep safe.
 * Keep every listing field, particularly the version grants and leases name.
 */
export async function rotateSecretRecords(root: string, previous: Buffer, next: Buffer, checkpoint: (step: string) => Promise<void>): Promise<void> {
  const id = keyId(next)
  const sealer = aesSealer({ available: async () => true, key: async (_create, wanted) => wanted === id ? next : previous })
  const writer = aesSealer({ available: async () => true, key: async () => next }, { identify: true })
  for (const kind of SECRET_KINDS) {
    const directory = join(root, kind)
    let files: string[]
    try { files = await readdir(directory, { recursive: true }) }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue
      throw error
    }
    for (const file of files.sort()) {
      if (!file.endsWith(".json")) continue
      const path = join(directory, file)
      if ((await stat(path)).size > MAX_FILE_BYTES) throw new SecretLocked("unreadable")
      const record = FileRecordSchema.parse(JSON.parse(await readFile(path, "utf8")))
      if (record.kind !== kind || `${record.name}.json` !== file.split(sep).join("/") || record.sealer !== "aes-256-gcm") throw new SecretLocked("unreadable")
      const context = sealContext(record, record.format)
      // Authenticate even an already-moved record before retiring the previous key.
      const value = await sealer.open(record.sealed, context)
      if (record.sealed.startsWith(`${id}:`)) continue
      const temporary = `${path}.rotation.tmp`
      try {
        await writeFile(temporary, JSON.stringify({ ...record, sealed: await writer.seal(value, context) }), { mode: 0o600 })
        await checkpoint(`record-ready:${kind}/${record.name}`)
        await rename(temporary, path)
        await checkpoint(`record-moved:${kind}/${record.name}`)
      } finally { await rm(temporary, { force: true }) }
    }
  }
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
    async delete(kind, name) {
      checked(kind, name)
      const path = legacy.path(kind, name)
      if (path) await rm(path, { force: true })
      await secrets.delete(kind, name)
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

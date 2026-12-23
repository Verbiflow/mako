import { AsyncLocalStorage } from "node:async_hooks"
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto"
import type { BigIntStats } from "node:fs"
import { mkdir, open, readFile, stat } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { withFileLock } from "./file-lock.js"
import { hostLog, hostWarn } from "./host-log.js"
import { keyId, RotationNotStaged, SecretLocked, SecretUnavailable } from "./secret-basics.js"
import type { SecretKey } from "./secrets.js"
import { KeychainUnavailable, type LegacySafeStorage } from "./secure-storage.js"
import type { WrappingKeys } from "./wrapping-keys.js"

/**
 * The data key's file, `<userRoot>/secrets/data-key`: the store's one 256-bit
 * data key (`aesSealer`), wrapped, and a hash that names it, so a key handed
 * over by another process can be checked without the keychain. The hash of a
 * random 256-bit key gives nothing away.
 *
 * Format 2 wraps the key with AES-256-GCM, once for each binary that has
 * opened the store, under that binary's own 256-bit wrapping key
 * (`wrapping-keys.ts`). Each wrap is bound to the key's id and its holder, so
 * a wrap moved, swapped or changed doesn't open.
 *
 * Format 1 is LEGACY: the key wrapped by Electron's `safeStorage` (`v10`,
 * AES-128-CBC on macOS). It is read only to move the store to format 2, by a
 * process whose `safeStorage` reads it without asking the person (the
 * desktop). The move rotates the key and replaces the file, so no AES-128 copy stays at rest. A
 * build older than format 2 then finds the store locked: it can neither open
 * nor replace the key, and every record waits, untouched, for a build that
 * reads format 2.
 */
const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const LegacyKeyFileSchema = z.lazy(() => z.object({
  format: z.literal(1),
  id: IdSchema,
  wrapped: z.string().min(1),
}))
const WrapSchema = z.lazy(() => z.object({
  holder: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  /** 12 bytes, base64url. */
  iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  /** The key's 32 bytes sealed, then GCM's 16-byte tag, base64url. */
  sealed: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
}))
/** Enough for every binary a person runs; past it the oldest other binary's wrap goes, and it opens the store as a newcomer would. */
const MAX_WRAPS = 16
const WrappedGenerationSchema = z.lazy(() => z.object({ id: IdSchema, wraps: z.array(WrapSchema).min(1).max(MAX_WRAPS) }))
const RotationSchema = z.lazy(() => z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending"), previous: WrappedGenerationSchema }),
  z.object({ state: z.literal("complete") }),
]))
const KeyFileSchema = z.lazy(() => z.discriminatedUnion("format", [
  LegacyKeyFileSchema,
  z.object({ format: z.literal(2), id: IdSchema, wraps: z.array(WrapSchema).min(1).max(MAX_WRAPS), rotation: RotationSchema.optional() }),
]))
type KeyFile = z.infer<typeof KeyFileSchema>
type CurrentKeyFile = Extract<KeyFile, { format: 2 }>
type Wrap = z.infer<typeof WrapSchema>

export { keyId } from "./secret-basics.js"

function wrapContext(id: string, holder: string): Buffer {
  return Buffer.from(`mako-data-key\0${id}\0${holder}`)
}

/** `key` wrapped for `holder` under its wrapping key: AES-256-GCM, a fresh IV, bound to the key's id and the holder. */
function wrap(key: Buffer, wrapping: Buffer, holder: string): Wrap {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", wrapping, iv)
  cipher.setAAD(wrapContext(keyId(key), holder))
  const sealed = Buffer.concat([cipher.update(key), cipher.final(), cipher.getAuthTag()])
  return { holder, iv: iv.toString("base64url"), sealed: sealed.toString("base64url") }
}

/** The key `entry` wraps, or `null` when it doesn't open under `wrapping`: another key, or changed since it was written. */
function unwrap(entry: Wrap, wrapping: Buffer, id: string): Buffer | null {
  const sealed = Buffer.from(entry.sealed, "base64url")
  try {
    const decipher = createDecipheriv("aes-256-gcm", wrapping, Buffer.from(entry.iv, "base64url"))
    decipher.setAAD(wrapContext(id, entry.holder))
    decipher.setAuthTag(sealed.subarray(32))
    const key = Buffer.concat([decipher.update(sealed.subarray(0, 32)), decipher.final()])
    return keyId(key) === id ? key : null
  } catch {
    return null
  }
}

async function readKeyFile(path: string): Promise<KeyFile | null> {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw new SecretLocked("unreadable")
  }
  return parseKeyFile(text)
}

function parseKeyFile(text: string): KeyFile {
  try {
    return KeyFileSchema.parse(JSON.parse(text))
  } catch {
    throw new SecretLocked("unreadable")
  }
}

/** Where a file stands in the one-time move: format 1 and an unrotated format 2 are yet to move. */
const rotationState = (file: KeyFile) => file.format === 1 ? "legacy" : file.rotation?.state ?? "unrotated"
const pending = (file: KeyFile) => rotationState(file) === "pending"

/**
 * The key file as last read, kept while the file on disk is that same file: every secret operation checks it, and a
 * stat costs far less than a read and a parse. Every change, here or in another process, replaces the file by rename
 * (`atomic-file.ts`), so a changed file is a new inode with new times; this process's own writes drop it at once.
 */
function keyFileReader(path: string) {
  let cached: { identity: string; file: KeyFile; checked: number } | undefined
  const identity = (stats: BigIntStats) => `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
  const read = async (): Promise<KeyFile | null> => {
      let now: string
      try {
        now = identity(await stat(path, { bigint: true }))
      } catch (error) {
        cached = undefined
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
        throw new SecretLocked("unreadable")
      }
      if (cached?.identity === now) {
        cached.checked = performance.now()
        return cached.file
      }
      let handle
      try {
        handle = await open(path, "r")
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
        throw new SecretLocked("unreadable")
      }
      try {
        // The identity and the text of one open file, so a replacement between them can't pair one file's name with another's text.
        const opened = identity(await handle.stat({ bigint: true }))
        const file = parseKeyFile(await handle.readFile("utf8"))
        cached = { identity: opened, file, checked: performance.now() }
        return file
      } catch (error) {
        if (error instanceof SecretLocked) throw error
        throw new SecretLocked("unreadable")
      } finally {
        await handle.close()
      }
  }
  return {
    /** The file as it is now: a stat, and a read only when it changed. What a change to the store is checked against. */
    read,
    /**
     * The file as checked within the last {@link RECHECK_MS}, without a stat: what a read opens a record with. A record
     * that doesn't open under it checks again at once (`forget`), so a key changed since is found the moment it matters.
     */
    recent: (): Promise<KeyFile | null> => cached && performance.now() - cached.checked < RECHECK_MS ? Promise.resolve(cached.file) : read(),
    /** Which file the last `read` found: changed by every replacement. */
    identity: (): string | undefined => cached?.identity,
    forget(): void {
      cached = undefined
    },
  }
}

/** How long a checked key file is taken as it was, for reads. Writes check it under the lock every time. */
const RECHECK_MS = 500

function withWrap(file: CurrentKeyFile, entry: Wrap): CurrentKeyFile {
  const others = file.wraps.filter((other) => other.holder !== entry.holder)
  return { ...file, wraps: [...others.slice(Math.max(0, others.length - (MAX_WRAPS - 1))), entry] }
}

interface WrappedKeyInput {
  /** This process's wrapping keys: what format 2 opens with and is written under. */
  wrapping: WrappingKeys
  /** LEGACY: what opens format 1. */
  safeStorage: LegacySafeStorage
  /**
   * Whether this process moves format 1 or rotates an unrotated format 2 store. Only the desktop
   * does: its `safeStorage` read the old wrap without asking, and the key it
   * writes is its own, so it goes on opening the store without asking. A host
   * that moved it would leave the desktop to ask for the host's item.
   */
  migrate: boolean
  /** Fault-injection boundary for process-kill tests; production leaves it unset. */
  checkpoint?(step: string): Promise<void>
}

/** What a guarded change came to: done, or not run because the key it was given isn't the store's now. */
export type Guarded<T> = { done: true; value: T } | { done: false }

interface WrappedKey extends SecretKey {
  /** Read only this binary's existing wrap of a fully migrated store. The caller clears the result. */
  openOwn(): Promise<Buffer | null>
  withLock<T>(work: () => Promise<T>, needsKey?: boolean): Promise<T>
  /**
   * Runs a record change sealed under `expected` (any key, when `null`) so no rotation or key change can cross it.
   * Optimistically first, with no lock: the key file is checked before and after, and only if it changed in between
   * is the change made again under the store's lock. Not run when `expected` isn't the store's key.
   */
  guarded<T>(work: () => Promise<T>, expected: Buffer | null): Promise<Guarded<T>>
  /**
   * Adds this binary's wrap of `key`, handed over by another process, when the
   * file has none, so this binary opens the store from its own item next time,
   * without a prompt and without waiting for a handover.
   */
  adopt(key: Buffer): Promise<void>
  /** Checked under withLock after acquiring a key outside it; false means retry without the lock. */
  matches(key: Buffer): Promise<boolean>
}

/** How long a desktop that couldn't move an older store hands over the key it opened before trying the move again. */
const MIGRATION_RETRY_MS = 10 * 60_000

/** The key file another process changed while this one asked the keychain: start again from what it holds now. */
const CHANGED = Symbol("changed")

/**
 * A random data key, kept in the file at `path` wrapped by each binary's
 * wrapping key. It is unwrapped once per process, so every secret after the
 * first costs no keychain call, and the file is checked by a stat, not read.
 * A keychain that can't answer leaves the key unavailable rather than
 * unreadable. Two hosts sharing the user's store race to make it safely: the
 * loser reads the winner's.
 *
 * Every change to an existing file (the move from format 1, a binary's wrap)
 * is made under the file's own lock (`<path>.lock`) from what the file holds
 * then, and record writes take that lock too. The keychain is never asked
 * while it is held, since macOS may be asking the person: everything the
 * keychain gives is fetched first, then the lock is taken briefly to check the
 * file hasn't moved on and to apply the change.
 *
 * The desktop rotates a legacy or unrotated format-2 store once: re-seal each
 * record beside it, publish both generations, put the records in place by
 * rename, then retire the previous generation. A record that can't be opened
 * is quarantined rather than holding up the rest. If the move can't be made
 * (no keychain item can be kept, or a record can't be staged), nothing has
 * changed: the desktop hands over the key it opened and tries again later. A
 * process killed after publishing leaves both keys reachable until the next
 * desktop open finishes the sweep. Fresh stores start complete.
 */
export function wrappedKey(path: string, { wrapping, safeStorage, migrate, checkpoint = async () => {} }: WrappedKeyInput): WrappedKey {
  const lock = `${path}.lock`
  const keyFile = keyFileReader(path)
  let known: Buffer | undefined
  let knownId: string | undefined
  const keep = (key: Buffer) => {
    known = key
    knownId = keyId(key)
    return key
  }
  /** Until when an older store that couldn't be moved is used as it is. */
  let movingAfter = 0
  const heldLock = new AsyncLocalStorage<boolean>()
  let directoryMade = false
  const locked = async <T>(work: () => Promise<T>): Promise<T> => {
    if (heldLock.getStore()) return work()
    // The lock creates its parent too; make a new secret directory private before it does.
    if (!directoryMade) await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    directoryMade = true
    return withFileLock(lock, () => heldLock.run(true, work))
  }

  const save = async (file: CurrentKeyFile, { durable = false }: { durable?: boolean } = {}) => {
    try {
      await writeFileAtomically(path, JSON.stringify(file), { durable })
    } finally {
      keyFile.forget()
    }
  }

  /** This binary's wrap of `key` added to the file, replacing one it had; never to a file naming another key. Best effort: the key opened either way. */
  const addOwn = async (key: Buffer, from: "handover" | "another binary") => {
    try {
      // Outside the lock: making this binary's item may be slow.
      const entry = wrap(key, await wrapping.own(), wrapping.holder)
      const id = keyId(key)
      const added = await locked(async () => {
        const file = await keyFile.read()
        if (file?.format !== 2 || file.id !== id || pending(file)) return false
        await save(withWrap(file, entry))
        return true
      })
      if (added) hostLog("secrets", "data key wrapped for this binary", { from })
    } catch (error) {
      hostWarn("secrets", "the data key couldn't be wrapped for this binary; it opens as it did", { from, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  /** LEGACY: format 1's key, through `safeStorage`. */
  const openLegacy = async (file: Extract<KeyFile, { format: 1 }>): Promise<Buffer> => {
    let key: Buffer
    try {
      key = Buffer.from(await safeStorage.decrypt(Buffer.from(file.wrapped, "base64")), "base64")
    } catch (error) {
      throw new SecretLocked(error instanceof KeychainUnavailable ? "unavailable" : "unreadable")
    }
    if (key.length !== 32 || keyId(key) !== file.id) throw new SecretLocked("unreadable")
    return key
  }

  /** Format 2's key: this binary's own wrap first, which asks nothing; another binary's only without one. */
  const openCurrent = async (file: z.infer<typeof WrappedGenerationSchema>): Promise<{ key: Buffer; own: boolean }> => {
    if (!(await wrapping.available())) throw new SecretLocked("unavailable")
    const ordered = [...file.wraps].sort((a, b) => Number(b.holder === wrapping.holder) - Number(a.holder === wrapping.holder))
    for (const entry of ordered) {
      let wrappingKey: Buffer | null
      try {
        wrappingKey = await wrapping.read(entry.holder)
      } catch (error) {
        // Refused or locked: asking for the next binary's item would only ask the person again.
        if (error instanceof KeychainUnavailable) throw new SecretLocked("unavailable")
        continue
      }
      if (!wrappingKey) continue
      const key = unwrap(entry, wrappingKey, file.id)
      if (key) return { key, own: entry.holder === wrapping.holder }
      hostWarn("secrets", "a wrap of the data key didn't open: changed, or written under another key", { holder: entry.holder, own: entry.holder === wrapping.holder })
    }
    throw new SecretLocked("unreadable")
  }

  /**
   * Rotates the store under its lock: file work only, with everything the keychain gives already in hand. A fresh
   * rotation stages every record before publishing, so a failure there changes nothing ({@link RotationNotStaged}).
   */
  const rotate = async (file: KeyFile, opened: Buffer, previousKey: Buffer | undefined, wrappingKey: Buffer | undefined): Promise<Buffer> => {
    let current: CurrentKeyFile
    let next: Buffer
    let previous: Buffer
    let publish = async () => {}
    if (file.format === 2 && file.rotation?.state === "pending") {
      if (!previousKey) throw new Error("A pending rotation resumes with its previous key")
      current = file
      next = opened
      previous = previousKey
    } else {
      if (!wrappingKey) throw new Error("A rotation wraps its new key under this binary's key")
      next = randomBytes(32)
      previous = opened
      const pendingFile: CurrentKeyFile = {
        format: 2, id: keyId(next), wraps: [wrap(next, wrappingKey, wrapping.holder)],
        rotation: { state: "pending", previous: { id: keyId(previous), wraps: [wrap(previous, wrappingKey, wrapping.holder)] } },
      }
      current = pendingFile
      await checkpoint("before-key-switch")
      // Publish both keys before changing a record. Never wrap the new key with safeStorage.
      publish = async () => {
        await save(pendingFile, { durable: true })
        await checkpoint("keys-published")
      }
    }
    // The store and what it seals records to load here, at a rotation, not with Electron main's start (`secret-basics.ts`).
    const { rotateSecretRecords } = await import("./secrets.js")
    const report = await rotateSecretRecords(dirname(path), previous, next, { checkpoint, publish })
    await checkpoint("records-complete")
    await save({ ...current, rotation: { state: "complete" } }, { durable: true })
    await checkpoint("old-key-retired")
    hostLog("secrets", "data key rotated to AES-256-GCM", { records: report.moved, quarantined: report.quarantined.length })
    return next
  }

  /**
   * The desktop's move of `file` to a rotated format 2, `opened` being its key. The keychain is asked first, outside
   * the lock; a move that can't start leaves the store as it was, and its key is handed over as it is.
   */
  const move = async (file: KeyFile, opened: Buffer): Promise<Buffer | typeof CHANGED> => {
    const resuming = pending(file)
    let previousKey: Buffer | undefined
    let wrappingKey: Buffer | undefined
    if (file.format === 2 && file.rotation?.state === "pending") previousKey = (await openCurrent(file.rotation.previous)).key
    else {
      try {
        wrappingKey = await wrapping.own()
      } catch (error) {
        movingAfter = Date.now() + MIGRATION_RETRY_MS
        hostWarn("secrets", "the data key couldn't be moved to AES-256-GCM yet; it's used as it is and moved later", { reason: error instanceof Error ? error.message : String(error) })
        return opened
      }
    }
    return locked(async () => {
      const now = await keyFile.read()
      if (!now || now.id !== file.id || rotationState(now) !== rotationState(file)) return CHANGED
      try {
        return await rotate(now, opened, previousKey, wrappingKey)
      } catch (error) {
        if (resuming || !(error instanceof RotationNotStaged)) throw error
        movingAfter = Date.now() + MIGRATION_RETRY_MS
        hostWarn("secrets", "the data key couldn't be moved to AES-256-GCM yet; it's used as it is and moved later", { reason: error.message })
        return opened
      }
    })
  }

  /** A new store's key, wrapped for this binary; `null` when another process made one first. The keychain is asked outside any lock. */
  const make = async (): Promise<Buffer | null> => {
    let wrappingKey: Buffer
    try {
      wrappingKey = await wrapping.own()
    } catch (error) {
      if (error instanceof KeychainUnavailable) throw new SecretUnavailable()
      throw error
    }
    const key = randomBytes(32)
    const file: CurrentKeyFile = { format: 2, id: keyId(key), wraps: [wrap(key, wrappingKey, wrapping.holder)], rotation: { state: "complete" } }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    try {
      // Written whole, then linked into place: a host that loses the race never reads half a key.
      await writeFileAtomically(path, JSON.stringify(file), { exclusive: true, durable: true })
      return key
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") return null
      throw error
    } finally {
      keyFile.forget()
    }
  }

  const resolve = async (create: boolean, fresh = false): Promise<Buffer | null> => {
    let waitedForRotation = false
    for (let first = true; ; first = false) {
      const file = await (first && !fresh && known ? keyFile.recent() : keyFile.read())
      if (!file) {
        if (!create) return null
        if (!(await wrapping.available())) throw new SecretUnavailable()
        const made = await make()
        if (made) return keep(made)
        continue
      }
      const unmoved = rotationState(file) === "legacy" || rotationState(file) === "unrotated"
      const moving = migrate && (pending(file) || (unmoved && Date.now() >= movingAfter))
      const knownNow = known && knownId === file.id ? known : undefined
      if (knownNow && !moving && !pending(file)) return knownNow
      if (pending(file) && !migrate) {
        // A desktop is rotating and holds the lock until it's done; one killed mid-way leaves the store for the next desktop.
        if (waitedForRotation) throw new SecretLocked("unavailable")
        waitedForRotation = true
        await locked(async () => {}).catch(() => undefined)
        continue
      }
      // Outside the lock: the keychain may be asking the person.
      const opened = knownNow
        ? { key: knownNow, own: true }
        : file.format === 1 ? { key: await openLegacy(file), own: true } : await openCurrent(file)
      if (moving) {
        if (pending(file) || (await wrapping.available())) {
          const moved = await move(file, opened.key)
          if (moved === CHANGED) continue
          return keep(moved)
        }
        // No keychain item can be kept here yet: the store is used as it is.
        movingAfter = Date.now() + MIGRATION_RETRY_MS
      }
      if (!opened.own) await addOwn(opened.key, "another binary")
      return keep(opened.key)
    }
  }

  const matches = async (key: Buffer) => {
    const file = await keyFile.read()
    return file?.id === keyId(key) && !pending(file)
  }

  const guarded = async <T>(work: () => Promise<T>, expected: Buffer | null): Promise<Guarded<T>> => {
    // A change that needs no key (a delete) goes ahead in a store with no key file yet: there is nothing to rotate.
    const usable = (file: KeyFile | null) => file === null ? expected === null : !pending(file) && (expected === null || file.id === keyId(expected))
    if (!heldLock.getStore()) {
      const before = await keyFile.read()
      if (!usable(before)) return { done: false }
      const identity = keyFile.identity()
      const value = await work()
      // Unchanged throughout: no rotation began, so nothing it moved can have crossed this change.
      const after = await keyFile.read()
      if ((after === null) === (before === null) && keyFile.identity() === identity) return { done: true, value }
    }
    // The key file changed while it ran (a rotation, a wrap added): made again under the lock, from what's there now.
    return locked(async () => usable(await keyFile.read()) ? { done: true, value: await work() } : { done: false })
  }

  return {
    available: () => wrapping.available(),
    async openOwn() {
      const file = await keyFile.read()
      if (file?.format !== 2 || file.rotation?.state !== "complete") return null
      const entry = file.wraps.find(item => item.holder === wrapping.holder)
      if (!entry || !(await wrapping.available())) return null
      const key = await wrapping.read(wrapping.holder)
      return key && unwrap(entry, key, file.id)
    },
    async withLock(work, needsKey = true) {
      for (;;) {
        // The key is opened, or made, before anything else; then only checked to be the file's still.
        const result = await guarded(work, needsKey ? await resolve(true) : null)
        if (result.done) return result.value
      }
    },
    guarded,
    matches,
    refresh: () => keyFile.forget(),
    async key(create, id) {
      const found = await resolve(create, id !== undefined && id !== knownId)
      if (found && id !== undefined && id !== keyId(found)) throw new SecretLocked("unreadable")
      return found
    },
    async adopt(key) {
      if (!(await wrapping.available())) return
      const file = await keyFile.read()
      if (file?.format !== 2 || pending(file) || file.id !== keyId(key) || file.wraps.some((entry) => entry.holder === wrapping.holder)) return
      await addOwn(key, "handover")
    },
  }
}

interface HandedKey extends SecretKey {
  /** The key held now, checked against the key file; `undefined` when none is held or the held one went stale. */
  current(options?: { fresh?: boolean; id?: string | undefined }): Promise<Buffer | undefined>
  held(): Promise<boolean>
  /** Whether a key is held, without checking it against the key file: what `available` needs, not what a seal does. */
  holds(): boolean
  /** When the held key last went stale (epoch ms), or `undefined` if it never has. */
  staleSince(): number | undefined
  /** Whether the key is held, waiting up to `ms` for it to be handed over. */
  arrival(ms: number): Promise<boolean>
  /** Take the key; refused unless the key file at `path` names it. */
  offer(key: Buffer): Promise<void>
  /** Calls `listener` each time a held key goes stale, so whoever hands it over is asked again at once. Returns its removal. */
  onStale(listener: () => void): () => void
}

/**
 * The data key supplied by the desktop or opened from the host's own wrap.
 * It is kept in this process's
 * memory only, and never made here: the process that hands it over makes it
 * if the store has none. Each use checks it is still the file's key (a stat);
 * when another process has changed the store, it is dropped and those
 * listening (`onStale`) hear at once.
 */
export function handedKey(path: string): HandedKey {
  const keyFile = keyFileReader(path)
  let held: Buffer | undefined
  let heldId: string | undefined
  let stale: number | undefined
  const waiting = new Set<() => void>()
  const staleListeners = new Set<() => void>()
  /** The held key; checked against the file by a stat when `fresh`, or when a record names a key other than it (`id`). */
  const current = async ({ fresh = false, id }: { fresh?: boolean; id?: string | undefined } = {}) => {
    const offered = held
    if (!offered) return undefined
    const file = await (fresh || (id !== undefined && id !== heldId) ? keyFile.read() : keyFile.recent())
    if (held === offered && (!file || file.id !== heldId || pending(file))) {
      offered.fill(0)
      held = undefined
      stale = Date.now()
      for (const listener of staleListeners) listener()
    }
    return held
  }
  return {
    available: async () => (await current()) !== undefined,
    refresh: () => keyFile.forget(),
    async key(create, id) {
      const key = await current({ id })
      if (key) return key
      if (create) throw new SecretUnavailable()
      return null
    },
    current,
    held: async () => (await current({ fresh: true })) !== undefined,
    holds: () => held !== undefined,
    staleSince: () => stale,
    arrival(ms) {
      if (held || ms <= 0) return Promise.resolve(held !== undefined)
      return new Promise((resolve) => {
        const arrived = () => {
          clearTimeout(timer)
          resolve(true)
        }
        const timer = setTimeout(() => {
          waiting.delete(arrived)
          resolve(held !== undefined)
        }, ms)
        waiting.add(arrived)
      })
    },
    async offer(key) {
      if (key.length !== 32) throw new Error("A data key is 32 bytes")
      const file = await readKeyFile(path).catch(() => {
        throw new Error("This store's data key file can't be read")
      })
      if (!file) throw new Error("This store has no data key yet")
      if (pending(file)) throw new Error("This store is rotating its data key")
      if (!timingSafeEqual(Buffer.from(keyId(key)), Buffer.from(file.id))) throw new Error("That isn't this store's data key")
      held = Buffer.from(key)
      heldId = file.id
      for (const arrived of waiting) arrived()
      waiting.clear()
    },
    onStale(listener) {
      staleListeners.add(listener)
      return () => staleListeners.delete(listener)
    },
  }
}

import { AsyncLocalStorage } from "node:async_hooks"
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { withFileLock } from "./file-lock.js"
import { hostLog, hostWarn } from "./host-log.js"
import { keyId, rotateSecretRecords, SecretLocked, SecretUnavailable, type SecretKey } from "./secrets.js"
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
const LegacyKeyFileSchema = z.object({
  format: z.literal(1),
  id: IdSchema,
  wrapped: z.string().min(1),
})
const WrapSchema = z.object({
  holder: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  /** 12 bytes, base64url. */
  iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  /** The key's 32 bytes sealed, then GCM's 16-byte tag, base64url. */
  sealed: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
})
/** Enough for every binary a person runs; past it the oldest other binary's wrap goes, and it opens the store as a newcomer would. */
const MAX_WRAPS = 16
const WrappedGenerationSchema = z.object({ id: IdSchema, wraps: z.array(WrapSchema).min(1).max(MAX_WRAPS) })
const RotationSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending"), previous: WrappedGenerationSchema }),
  z.object({ state: z.literal("complete") }),
])
const KeyFileSchema = z.discriminatedUnion("format", [
  LegacyKeyFileSchema,
  z.object({ format: z.literal(2), id: IdSchema, wraps: z.array(WrapSchema).min(1).max(MAX_WRAPS), rotation: RotationSchema.optional() }),
])
type KeyFile = z.infer<typeof KeyFileSchema>
type CurrentKeyFile = Extract<KeyFile, { format: 2 }>
type Wrap = z.infer<typeof WrapSchema>

export { keyId } from "./secrets.js"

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
  try {
    return KeyFileSchema.parse(JSON.parse(text))
  } catch {
    throw new SecretLocked("unreadable")
  }
}

function withWrap(file: CurrentKeyFile, entry: Wrap): CurrentKeyFile {
  const others = file.wraps.filter((other) => other.holder !== entry.holder)
  return { ...file, wraps: [...others.slice(Math.max(0, others.length - (MAX_WRAPS - 1))), entry] }
}

export interface WrappedKeyInput {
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

export interface WrappedKey extends SecretKey {
  withLock<T>(work: () => Promise<T>): Promise<T>
  /**
   * Adds this binary's wrap of `key`, handed over by another process, when the
   * file has none, so this binary opens the store from its own item next time,
   * without a prompt and without waiting for a handover.
   */
  adopt(key: Buffer): Promise<void>
  /** Checked under withLock after acquiring a key outside it; false means retry without the lock. */
  matches(key: Buffer): Promise<boolean>
}

/**
 * A random data key, kept in the file at `path` wrapped by each binary's
 * wrapping key. It is unwrapped once per process, so every secret after the
 * first costs no keychain call. A keychain that can't answer leaves the key
 * unavailable rather than unreadable. Two hosts sharing the user's store race
 * to make it safely: the loser reads the winner's. Every change to an
 * existing file (the move from format 1, a binary's wrap) is made under the
 * file's own lock (`<path>.lock`) from what the file holds then. Record operations
 * take that lock too. The desktop rotates a legacy or unrotated format-2 store
 * once: publish both generations, re-seal each record by rename, then retire
 * the previous generation. A killed process leaves both keys reachable until
 * the next desktop open finishes the sweep. Fresh stores start complete.
 */
export function wrappedKey(path: string, { wrapping, safeStorage, migrate, checkpoint = async () => {} }: WrappedKeyInput): WrappedKey {
  const lock = `${path}.lock`
  let known: Buffer | undefined
  const heldLock = new AsyncLocalStorage<boolean>()
  const locked = async <T>(work: () => Promise<T>): Promise<T> => {
    if (heldLock.getStore()) return work()
    // The lock creates its parent too; make a new secret directory private before it does.
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    return withFileLock(lock, () => heldLock.run(true, work))
  }

  const save = async (file: CurrentKeyFile) => {
    const temporary = `${path}.rotation.tmp`
    try {
      await writeFile(temporary, JSON.stringify(file), { mode: 0o600 })
      await rename(temporary, path)
    } finally { await rm(temporary, { force: true }) }
  }

  /** Rewrites the file under its lock with what `change` makes of it then; nothing when it returns `null`. */
  const edit = (change: (file: KeyFile | null) => CurrentKeyFile | null) => locked(async () => {
    const next = change(await readKeyFile(path))
    if (!next) return false
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" })
      await rename(temporary, path)
      return true
    } finally {
      await rm(temporary, { force: true })
    }
  })

  /** This binary's wrap of `key` added to the file, replacing one it had; never to a file naming another key. */
  const addOwn = async (key: Buffer, from: "handover" | "another binary") => {
    const entry = wrap(key, await wrapping.own(), wrapping.holder)
    const id = keyId(key)
    const added = await edit((file) => {
      if (file?.format !== 2 || file.id !== id) return null
      return withWrap(file, entry)
    })
    if (added) hostLog("secrets", "data key wrapped for this binary", { from })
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

  /** The lock excludes all record readers and writers through this entire resumable sweep. */
  const rotate = async (file: KeyFile, old: Buffer): Promise<Buffer> => {
    let current: CurrentKeyFile
    let next: Buffer
    let previous: Buffer
    if (file.format === 2 && file.rotation?.state === "pending") {
      current = file
      next = old
      previous = (await openCurrent(file.rotation.previous)).key
    } else {
      const wrappingKey = await wrapping.own()
      next = randomBytes(32)
      previous = old
      current = {
        format: 2, id: keyId(next), wraps: [wrap(next, wrappingKey, wrapping.holder)],
        rotation: { state: "pending", previous: { id: keyId(old), wraps: [wrap(old, wrappingKey, wrapping.holder)] } },
      }
      await checkpoint("before-key-switch")
      // Publish both keys before changing a record. Never wrap the new key with safeStorage.
      await save(current)
      await checkpoint("keys-published")
    }
    await rotateSecretRecords(dirname(path), previous, next, checkpoint)
    await checkpoint("records-complete")
    await save({ ...current, rotation: { state: "complete" } })
    await checkpoint("old-key-retired")
    hostLog("secrets", "data key rotated to AES-256-GCM")
    return next
  }

  const open = async (): Promise<Buffer | null> => {
    const file = await readKeyFile(path)
    if (!file) return null
    if (file.format === 1) {
      const key = known && keyId(known) === file.id ? known : await openLegacy(file)
      return migrate && (await wrapping.available()) ? rotate(file, key) : key
    }
    const opened = known && keyId(known) === file.id ? { key: known, own: true } : await openCurrent(file)
    if (file.rotation?.state !== "complete" && migrate) return rotate(file, opened.key)
    // A killed desktop must resume before any host writes using the new generation.
    if (file.rotation?.state === "pending") throw new SecretLocked("unavailable")
    if (!opened.own) await addOwn(opened.key, "another binary")
    return opened.key
  }

  const make = async (): Promise<Buffer> => {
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
    // Written whole, then linked into place: a host that loses the race never reads half a key.
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(file), { mode: 0o600, flag: "wx" })
      await link(temporary, path)
      return key
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        const theirs = await open()
        if (theirs) return theirs
      }
      throw error
    } finally {
      await rm(temporary, { force: true })
    }
  }

  return {
    available: () => wrapping.available(),
    withLock: locked,
    async matches(key) {
      const file = await readKeyFile(path)
      return file?.id === keyId(key) && !(file.format === 2 && file.rotation?.state === "pending")
    },
    key: (create, id) => locked(async () => {
      const found = await open()
      if (found) {
        known = found
        if (id !== undefined && id !== keyId(found)) throw new SecretLocked("unreadable")
        return found
      }
      if (!create) return null
      if (!(await wrapping.available())) throw new SecretUnavailable()
      return (known = await make())
    }),
    adopt: (key) => locked(async () => {
      if (!(await wrapping.available())) return
      const file = await readKeyFile(path)
      if (file?.format !== 2 || file.rotation?.state === "pending" || file.id !== keyId(key) || file.wraps.some((entry) => entry.holder === wrapping.holder)) return
      await addOwn(key, "handover")
    }),
  }
}

export interface HandedKey extends SecretKey {
  held(): Promise<boolean>
  /** Whether the key is held, waiting up to `ms` for it to be handed over. */
  arrival(ms: number): Promise<boolean>
  /** Take the key; refused unless the key file at `path` names it. */
  offer(key: Buffer): Promise<void>
}

/**
 * The data key handed over by the desktop app, whose keychain access asks
 * nothing, to a host in Node mode, which would. It is kept in this process's
 * memory only, and never made here: the process that hands it over makes it
 * if the store has none.
 */
export function handedKey(path: string): HandedKey {
  let held: Buffer | undefined
  const waiting = new Set<() => void>()
  const current = async () => {
    const offered = held
    if (!offered) return false
    const file = await readKeyFile(path)
    if (held === offered && (!file || file.id !== keyId(offered) || (file.format === 2 && file.rotation?.state === "pending"))) {
      offered.fill(0)
      held = undefined
    }
    return held !== undefined
  }
  return {
    available: current,
    async key(create) {
      if (await current()) return held ?? null
      if (create) throw new SecretUnavailable()
      return null
    },
    held: current,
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
      if (file.format === 2 && file.rotation?.state === "pending") throw new Error("This store is rotating its data key")
      if (!timingSafeEqual(Buffer.from(keyId(key)), Buffer.from(file.id))) throw new Error("That isn't this store's data key")
      held = Buffer.from(key)
      for (const arrived of waiting) arrived()
      waiting.clear()
    },
  }
}

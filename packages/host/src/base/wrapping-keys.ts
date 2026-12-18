import { createHash, randomBytes } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { withFileLock } from "./file-lock.js"
import { hostWarn } from "./host-log.js"
import type { Keychain, KeychainItem } from "./keychain.js"
import { KeychainUnavailable } from "./secure-storage.js"

/** A wrapping key's length: AES-256. */
const KEY_BYTES = 32

/**
 * The keys that wrap a store's data key (`data-key.ts`): 32 random bytes each,
 * one per binary that opens the store, each kept in a keychain item that
 * binary made itself.
 *
 * A local rebuild can change the code hash macOS associated with an item,
 * even when the executable path stays the same. Mako runs as several binaries:
 * Mako for the desktop, Mako Helper for a host in Node mode, Electron and
 * Node in development. With one item, every binary but its maker would ask
 * the person. With one each, a binary reads its own without a prompt, and
 * reads another's (which may prompt) only when it has never held the data key
 * any other way.
 */
export interface WrappingKeys {
  /** This binary, as the data key file names it (`keyHolder`). */
  readonly holder: string
  /** Whether the keychain may be asked here: one is reachable and hasn't refused this process. */
  available(): Promise<boolean>
  /**
   * The key in `holder`'s item, `null` when it has none. Throws
   * {@link KeychainUnavailable} when the keychain refused or is locked; after
   * a refusal nothing is asked again in this process.
   */
  read(holder: string): Promise<Buffer | null>
  /** This binary's key, made the first time it is needed. Throws {@link KeychainUnavailable} when it can't be read or kept. */
  own(): Promise<Buffer>
}

/** The item a binary keeps its wrapping key in. */
export function wrappingKeyItem(appName: string, holder: string): KeychainItem {
  return { service: `${appName} Wrapping Key`, account: holder }
}

/**
 * The name a binary's wrapping key goes by: a hash of its path, so the store
 * names no path, and the same binary finds its own after a restart or an
 * update in place.
 */
export function keyHolder(executable = process.execPath): string {
  return createHash("sha256").update("mako-key-holder\0").update(executable).digest("base64url").slice(0, 22)
}

export interface KeychainWrappingKeysInput {
  /** `HostEnvironment.appName`, or the desktop's `app.getName()`: the same name, so each finds the other's item. */
  appName: string
  /** The keychain as this process (`processKeychain`, `persistent`), so the item it makes is its own. */
  keychain: Keychain
  /** Whether a keychain can be asked at all here (`keychainReachable`; false for a host off macOS). */
  reachable(): Promise<boolean>
  holder?: string
  /**
   * The lock two processes of this binary take to make its key once: the
   * keychain can't add an item only if it's absent, so the loser of a race
   * would replace the winner's key and lock away what it wrapped. Kept in
   * the home whose keychain holds the item (macOS finds it under `HOME`),
   * one per app and holder, since the item is the keychain's, not a store's.
   */
  lockPath?: string
}

function makingLock(appName: string, holder: string): string {
  const scope = createHash("sha256").update(`${appName}\0${holder}`).digest("hex").slice(0, 24)
  return join(homedir(), ".mako", "locks", `wrapping-key-${scope}.lock`)
}

/**
 * Wrapping keys kept in this process's keychain. Each item is read at most
 * once per process; a refusal holds for the rest of it, so the person is asked
 * once at most, never once per secret.
 */
export function keychainWrappingKeys({ appName, keychain, reachable, holder = keyHolder(), lockPath }: KeychainWrappingKeysInput): WrappingKeys {
  const lock = lockPath ?? makingLock(appName, holder)
  const known = new Map<string, Promise<Buffer | null>>()
  let owned: Promise<Buffer> | undefined
  let refused = false
  const available = async () => !refused && (await reachable())

  const ask = async (of: string): Promise<Buffer | null> => {
    const item = wrappingKeyItem(appName, of)
    const answer = await keychain.read(item)
    if (answer.kind === "failed") {
      refused = true
      hostWarn("secrets", "the keychain refused a wrapping key; secrets stay locked this run", { service: item.service, reason: answer.reason })
      throw new KeychainUnavailable(`The keychain didn't give "${item.service}": ${answer.reason}`)
    }
    if (answer.kind === "missing") return null
    const key = Buffer.from(answer.value, "base64")
    // Not one this code made: never used, and never replaced, since something else may depend on it.
    if (key.length !== KEY_BYTES || key.toString("base64") !== answer.value) throw new Error(`"${item.service}" doesn't hold a wrapping key`)
    return key
  }
  const read = async (of: string): Promise<Buffer | null> => {
    if (!(await available())) throw new KeychainUnavailable("No keychain can be asked here")
    let reading = known.get(of)
    if (!reading) {
      reading = ask(of)
      known.set(of, reading)
    }
    try {
      const key = await reading
      // Missing now may be made later by its binary: asked again next time, which costs no prompt.
      if (!key) known.delete(of)
      return key
    } catch (error) {
      known.delete(of)
      throw error
    }
  }
  const make = () => withFileLock(lock, async () => {
    const found = await read(holder)
    if (found) return found
    const key = randomBytes(KEY_BYTES)
    const item = wrappingKeyItem(appName, holder)
    try {
      await keychain.write(item, key.toString("base64"))
    } catch (error) {
      throw new KeychainUnavailable(error instanceof Error ? error.message : `Couldn't save "${item.service}"`)
    }
    known.delete(holder)
    const saved = await read(holder)
    if (!saved?.equals(key)) throw new KeychainUnavailable(`"${item.service}" didn't read back as it was saved`)
    return key
  })
  return {
    holder,
    available,
    read,
    async own() {
      if (!(await available())) throw new KeychainUnavailable("No keychain can be asked here")
      owned ??= make()
      try {
        return await owned
      } catch (error) {
        // A failure isn't kept: a later secret tries again. After a refusal `available` is false, so nothing is asked.
        owned = undefined
        throw error
      }
    },
  }
}

/** No keychain: a host off macOS, or one with no login keychain. */
export const NO_WRAPPING_KEYS: WrappingKeys = {
  holder: keyHolder(),
  available: async () => false,
  read: async () => { throw new KeychainUnavailable("This process can't reach a keychain") },
  own: async () => { throw new KeychainUnavailable("This process can't reach a keychain") },
}

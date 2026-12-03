import { createDecipheriv, pbkdf2 } from "node:crypto"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { hostWarn } from "./host-log.js"
import type { Keychain, KeychainItem } from "./keychain.js"
import { nodePlatform } from "./platform.js"

/**
 * LEGACY, read only. Electron's `safeStorage` as older builds used it to wrap
 * the data key and to seal each domain's own secret files. On macOS that is
 * AES-128-CBC under a key PBKDF2-SHA1 derives from a keychain password, with a
 * fixed IV and no MAC: about 64-bit strength against Grover's algorithm, and
 * malleable. Nothing is sealed this way any more. It is read only to move what
 * older builds left (`data-key.ts`'s format 1, `adoptingLegacy`'s files) under
 * AES-256-GCM, after which the old copy is gone.
 */
export interface LegacySafeStorage {
  available(): Promise<boolean>
  decrypt(value: Buffer): Promise<string>
}

/**
 * The keychain didn't give the key: it refused, is locked, or has no item yet.
 * Unlike a value that won't open, waiting or asking elsewhere can fix it.
 */
export class KeychainUnavailable extends Error {}

/**
 * Whether this machine has a keychain that could hold Mako's keys, without asking it anything.
 *
 * - macOS: a login keychain. A host started with a temporary `HOME`, like a review profile, has none. Asking for a key
 *   there makes macOS show "A keychain cannot be found to store …" on every attempt, and the commit box asks each time
 *   its window gains focus.
 * - Linux: a Secret Service, reached over the session's D-Bus. With no session bus (a server, a container, SSH without
 *   a desktop) there is none; with one, the first read finds out whether a Secret Service answers on it
 *   (`keychainWrappingKeys` treats a failed read as no keychain for the rest of the run).
 * - Windows: the Credential Manager, always there.
 */
export function keychainReachable(home = homedir(), { platform = nodePlatform(), env = process.env }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): boolean {
  if (platform === "darwin") return existsSync(join(home, "Library", "Keychains"))
  if (platform === "linux") return Boolean(env.DBUS_SESSION_BUS_ADDRESS) || (env.XDG_RUNTIME_DIR !== undefined && existsSync(join(env.XDG_RUNTIME_DIR, "bus")))
  return true
}

/** Where Electron's `safeStorage` keeps its password on macOS, named after the app (`HostEnvironment.appName`). */
export function safeStorageItem(appName: string): KeychainItem {
  return { service: `${appName} Safe Storage`, account: `${appName} Key` }
}

const SEALED_PREFIX = Buffer.from("v10")
const SALT = "saltysalt"
const ROUNDS = 1003
const IV = Buffer.alloc(16, " ")
const derive = promisify(pbkdf2)

export interface ChromiumSafeStorageInput {
  appName: string
  keychain: Keychain
  platform?: NodeJS.Platform
  home?: string
}

/**
 * LEGACY, read only: opens what Electron's `safeStorage` sealed on macOS, for
 * a process that has none (Electron's Helper in Node mode, or Node), so a host
 * on its own can still move an older build's data key or files. Chromium keeps
 * one password in the login keychain ({@link safeStorageItem}), derives an
 * AES-128 key from it with PBKDF2, and seals each value as `v10` then
 * AES-128-CBC. It never seals and never makes the password: Electron owns that
 * item, and its own cookies are sealed under it.
 *
 * The keychain is read once per process. macOS asks the person the first time
 * a binary other than the item's maker reads it (Mako Helper, for a host in
 * Node mode), and "Always Allow" adds it to the item's access list. A refusal
 * holds for the rest of the process: nothing is available after it, so nothing
 * asks again.
 */
export function chromiumSafeStorage({ appName, keychain, platform = nodePlatform(), home }: ChromiumSafeStorageInput): LegacySafeStorage {
  const item = safeStorageItem(appName)
  let key: Promise<Buffer> | undefined
  let refused = false
  const available = async () => platform === "darwin" && !refused && keychainReachable(home)
  const read = async (): Promise<Buffer> => {
    const answer = await keychain.read(item)
    if (answer.kind === "failed") {
      refused = true
      // Older secrets read as locked for the rest of the run: said once, with the keychain's own reason (its error's
      // words, never a secret), so the log says why.
      hostWarn("secrets", "the keychain refused the safe-storage item; older secrets can't be moved this run", { service: item.service, reason: answer.reason })
      throw new KeychainUnavailable(`The keychain didn't give "${item.service}": ${answer.reason}`)
    }
    if (answer.kind === "missing") throw new KeychainUnavailable(`The keychain has no "${item.service}"`)
    return derive(answer.value, SALT, ROUNDS, 16, "sha1")
  }
  const sealingKey = async (): Promise<Buffer> => {
    if (!(await available())) throw new KeychainUnavailable(`"${item.service}" can't be read here`)
    key ??= read()
    try {
      return await key
    } catch (error) {
      key = undefined
      throw error
    }
  }
  return {
    available,
    async decrypt(value) {
      if (!value.subarray(0, SEALED_PREFIX.length).equals(SEALED_PREFIX)) throw new Error("This wasn't sealed by safeStorage on macOS")
      const decipher = createDecipheriv("aes-128-cbc", await sealingKey(), IV)
      return Buffer.concat([decipher.update(value.subarray(SEALED_PREFIX.length)), decipher.final()]).toString("utf8")
    },
  }
}

/** No `safeStorage` to read older secrets with: Node off macOS, or a store that never had any. */
export const NO_SAFE_STORAGE: LegacySafeStorage = {
  available: async () => false,
  decrypt: async () => { throw new KeychainUnavailable("This process can't reach a keychain") },
}

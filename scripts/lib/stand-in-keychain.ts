import { createCipheriv, pbkdf2Sync } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Keychain, KeychainItem, KeychainRead } from "@mako/host/base/keychain"
import type { LegacySafeStorage } from "@mako/host/base/secure-storage"
import { keychainWrappingKeys, keyHolder, type WrappingKeys } from "@mako/host/base/wrapping-keys"

/**
 * A keychain in memory for tests: items by service and account, every read
 * counted, and shut (no keychain to ask) or refusing (the person said no) at
 * will. Each binary's wrapping keys over it run the host's real code
 * (`keychainWrappingKeys`).
 */
export interface StandInKeychain {
  readonly keychain: Keychain
  readonly items: Map<string, string>
  reads: number
  writes: number
  /** False: no keychain can be asked (`reachable` answers false). */
  open: boolean
  /** True: every read fails as a refusal does. */
  refuse: boolean
  /** While set, every read waits for it: a prompt nobody has answered yet. */
  gate?: Promise<void>
}

const itemKey = (item: Pick<KeychainItem, "service"> & { account?: string }) => `${item.service}/${item.account ?? ""}`

export function standInKeychain(items: Record<string, string> = {}): StandInKeychain {
  const state: StandInKeychain = {
    items: new Map(Object.entries(items)),
    reads: 0,
    writes: 0,
    open: true,
    refuse: false,
    keychain: {
      async read(item): Promise<KeychainRead> {
        state.reads++
        await state.gate
        if (state.refuse) return { kind: "failed", reason: "User canceled the operation." }
        const value = state.items.get(itemKey(item))
        return value === undefined ? { kind: "missing" } : { kind: "found", value }
      },
      async write(item, value) {
        state.writes++
        state.items.set(itemKey(item), value)
      },
      async delete(item) {
        return state.items.delete(itemKey(item))
      },
    },
  }
  return state
}

/** A stand-in binary's name as the data key file holds it. */
export function standInHolder(binary: string): string {
  return keyHolder(`/stand-in/${binary}`)
}

/**
 * The wrapping keys of `binary` (the desktop, a host…) over `chain`, as a fresh process holds them. Its making lock is
 * in one folder every run reuses, never the person's `~/.mako`, where a real binary's goes.
 */
export function standInWrapping(chain: StandInKeychain, binary = "desktop", appName = "mako"): WrappingKeys {
  const holder = standInHolder(binary)
  return keychainWrappingKeys({ appName, keychain: chain.keychain, reachable: async () => chain.open, holder, lockPath: join(tmpdir(), "mako-stand-in-wrapping-locks", `${appName}-${holder}.lock`) })
}

/** LEGACY `safeStorage` stand-in: reversible, refusing what another one sealed, counting every decrypt. */
export function standInSafeStorage(id = "one"): LegacySafeStorage & { open: boolean; decrypts: number; seal(value: string): Buffer } {
  const state = {
    open: true,
    decrypts: 0,
    available: async () => state.open,
    seal: (value: string) => Buffer.from(`${id}:${Buffer.from(value).toString("base64")}`),
    async decrypt(value: Buffer) {
      state.decrypts++
      if (!state.open) throw new Error("keychain locked")
      const [owner, body] = value.toString().split(":")
      if (owner !== id || body === undefined) throw new Error("not this keychain's")
      return Buffer.from(body, "base64").toString()
    },
  }
  return state
}

/** LEGACY: what Electron's `safeStorage` makes of `value` on macOS under keychain password `password` (`v10`, AES-128-CBC). */
export function chromiumSealed(password: string, value: string): Buffer {
  const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1")
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "))
  return Buffer.concat([Buffer.from("v10"), cipher.update(value, "utf8"), cipher.final()])
}

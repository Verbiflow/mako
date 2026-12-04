import { createHash } from "node:crypto"
import { access, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { keyId, wrappedKey } from "@mako/host/base/data-key"
import type { Keychain } from "@mako/host/base/keychain"
import { NO_SAFE_STORAGE } from "@mako/host/base/secure-storage"
import { keychainWrappingKeys } from "@mako/host/base/wrapping-keys"
import { standInHolder } from "./stand-in-keychain.ts"

/**
 * One process of `test-data-key.ts`'s prompt case: a binary with no wrap of its own opens the store at `path`, and its
 * read of another binary's item waits, as a keychain prompt nobody has answered yet does, until the file `gate` exists.
 * It tells the parent when it starts waiting, and prints the data key's id once it has it. The keychain is the folder
 * `data-key-rotation-child.ts` keeps items in.
 */
const [path, keychainDirectory, gate] = process.argv.slice(2)
if (!path || !keychainDirectory || !gate) throw new Error("usage: <data-key> <keychain folder> <gate file>")

const holder = standInHolder("newcomer")
const file = (service: string, account = "") => join(keychainDirectory, createHash("sha256").update(`${service}\0${account}`).digest("hex"))
const keychain: Keychain = {
  async read(item) {
    if (item.account !== holder) {
      process.send?.("asking")
      for (;;) {
        try {
          await access(gate)
          break
        } catch { await delay(20) }
      }
    }
    try {
      return { kind: "found", value: await readFile(file(item.service, item.account), "utf8") }
    } catch {
      return { kind: "missing" }
    }
  },
  write: (item, value) => writeFile(file(item.service, item.account), value, { mode: 0o600 }),
  delete: async () => false,
}

const key = await wrappedKey(path, {
  wrapping: keychainWrappingKeys({ appName: "mako-rotation-test", keychain, reachable: async () => true, holder, lockPath: join(keychainDirectory, "newcomer.lock") }),
  safeStorage: NO_SAFE_STORAGE,
  migrate: false,
}).key(false)
if (!key) throw new Error("no data key")
console.log(keyId(key))
process.disconnect?.()

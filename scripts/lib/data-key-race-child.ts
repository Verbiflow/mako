import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { keyId, wrappedKey } from "@mako/host/base/data-key"
import type { Keychain } from "@mako/host/base/keychain"
import { keychainWrappingKeys } from "@mako/host/base/wrapping-keys"
import { standInHolder, standInSafeStorage } from "./stand-in-keychain.ts"

/**
 * One process of `test-data-key.ts`'s race: opens the store at `path` as
 * `binary` and prints the data key's id. Its keychain is a folder every
 * racer shares, a file per item, replaced on write as the real keychain
 * replaces an item's value: what makes a binary's key twice would show.
 */
const [path, keychainDirectory, binary, mode] = process.argv.slice(2)
if (!path || !keychainDirectory || !binary || !mode) throw new Error("usage: <data-key> <keychain folder> <binary> migrate|open")

const file = (service: string, account = "") => join(keychainDirectory, createHash("sha256").update(`${service}\0${account}`).digest("hex"))
const keychain: Keychain = {
  async read(item) {
    try {
      return { kind: "found", value: await readFile(file(item.service, item.account), "utf8") }
    } catch {
      return { kind: "missing" }
    }
  },
  async write(item, value) {
    await mkdir(keychainDirectory, { recursive: true })
    const temporary = `${file(item.service, item.account)}.${randomUUID()}`
    await writeFile(temporary, value)
    await rename(temporary, file(item.service, item.account))
  },
  delete: async () => false,
}

const store = wrappedKey(path, {
  wrapping: keychainWrappingKeys({ appName: "mako-race", keychain, reachable: async () => true, holder: standInHolder(binary), lockPath: join(keychainDirectory, `${binary}.lock`) }),
  safeStorage: standInSafeStorage(),
  migrate: mode === "migrate",
})
const key = await store.key(true)
if (!key) throw new Error("no key")
console.log(JSON.stringify({ binary, id: keyId(key) }))

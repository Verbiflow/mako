import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { keyId, wrappedKey } from "@mako/host/base/data-key"
import { followHostLog } from "@mako/host/base/host-log"
import type { Keychain } from "@mako/host/base/keychain"
import { keychainWrappingKeys } from "@mako/host/base/wrapping-keys"
import { standInHolder, standInSafeStorage } from "./stand-in-keychain.ts"

/** Shared, replace-on-write keychain for the real-process rotation/crash tests. No login keychain is reached. */
export function rotationWrapping(directory: string) {
  const file = (service: string, account = "") => join(directory, createHash("sha256").update(`${service}\0${account}`).digest("hex"))
  const keychain: Keychain = {
    async read(item) {
      try { return { kind: "found", value: await readFile(file(item.service, item.account), "utf8") } }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return { kind: "missing" }
        throw error
      }
    },
    async write(item, value) {
      await mkdir(directory, { recursive: true })
      const path = file(item.service, item.account)
      const temporary = `${path}.${randomUUID()}.tmp`
      await writeFile(temporary, value, { mode: 0o600 })
      await rename(temporary, path)
    },
    delete: async () => false,
  }
  return keychainWrappingKeys({ appName: "mako-rotation-test", keychain, reachable: async () => true, holder: standInHolder("desktop"), lockPath: join(directory, "wrapping.lock") })
}

// Importing the test keychain doesn't run the child entry.
if (process.argv[1]?.endsWith("data-key-rotation-child.ts")) {
  // What the host would log, one JSON line each, before the key's id on the last line.
  followHostLog((line) => { if (line.level !== "info") console.log(JSON.stringify(line)) })
  const [path, directory, stopAt] = process.argv.slice(2)
  if (!path || !directory) throw new Error("usage: <data-key> <scratch keychain directory> [stop-at]")
  const key = await wrappedKey(path, {
    wrapping: rotationWrapping(directory), safeStorage: standInSafeStorage(), migrate: true,
    async checkpoint(step) {
      if (step !== stopAt) return
      process.on("message", () => {}) // Keep the IPC channel alive until the parent sends a real SIGKILL.
      process.send?.({ step })
      await new Promise<void>(() => {})
    },
  }).key(true)
  if (!key) throw new Error("no data key")
  console.log(keyId(key))
}

import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openHostSecrets } from "@mako/host/base/host-secrets"
import type { Keychain, KeychainItem, KeychainRead } from "@mako/host/base/keychain"
import { passwordRead, securityValue } from "@mako/host/base/keychain"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { keyId } from "@mako/host/base/data-key"
import { chromiumSafeStorage, KeychainUnavailable, safeStorageItem } from "@mako/host/base/secure-storage"
import type { WrappingKeys } from "@mako/host/base/wrapping-keys"
import { chromiumSealed, standInHolder, standInKeychain, standInWrapping } from "./lib/stand-in-keychain.ts"

/**
 * LEGACY: a host in Node mode reads the keychain item behind Electron's
 * `safeStorage` itself, and opens what Chromium sealed, only to move an older
 * build's store. And the host's own path: the desktop's handover first, its
 * own wrapping key without one. Stand-in keychains here; the real one is
 * proven by test-secrets-keychain.mjs against scratch items.
 */
const root = await mkdtemp(join(tmpdir(), "mako-keychain-safe-storage-"))
const home = join(root, "home")
await mkdir(join(home, "Library", "Keychains"), { recursive: true })

/** The login keychain: counts reads, can refuse. */
function keychain(items: Record<string, string> = {}) {
  const state = {
    items: new Map(Object.entries(items)),
    reads: 0,
    refuse: false,
  }
  const keychain: Keychain = {
    async read(item): Promise<KeychainRead> {
      state.reads++
      if (state.refuse) return { kind: "failed", reason: "User canceled the operation." }
      const value = state.items.get(`${item.service}/${item.account}`)
      return value === undefined ? { kind: "missing" } : { kind: "found", value }
    },
    async write(item: KeychainItem, value: string) { state.items.set(`${item.service}/${item.account}`, value) },
    async delete(item: KeychainItem) { return state.items.delete(`${item.service}/${item.account}`) },
  }
  return { state, keychain }
}

const password = "a7Lh3eT6UjvF4qZ2bW9xNg=="
const item = safeStorageItem("mako")
const itemKey = `${item.service}/${item.account}`

try {
  assert.deepEqual(item, { service: "mako Safe Storage", account: "mako Key" }, "Electron's item for an app named mako")

  // Chromium's format on macOS, from its own recipe.
  const chromium = (value: string) => chromiumSealed(password, value)
  const { state, keychain: login } = keychain({ [itemKey]: password })
  const storage = chromiumSafeStorage({ appName: "mako", keychain: login, platform: "darwin", home })
  assert.equal(await storage.available(), true)
  assert.equal(state.reads, 0, "being available asks the keychain nothing")
  assert.equal(await storage.decrypt(chromium("from Electron ü")), "from Electron ü", "opens what safeStorage sealed")
  await Promise.all([storage.decrypt(chromium("a")), storage.decrypt(chromium("b"))])
  assert.equal(state.reads, 1, "the keychain is read once per process")
  await assert.rejects(storage.decrypt(Buffer.from("plain")), /wasn't sealed by safeStorage/, "only v10 values open")
  assert.equal("encrypt" in storage, false, "legacy: it reads what older builds sealed, and seals nothing")

  // No item: nothing to read, and it is never made here.
  const empty = keychain()
  const before = chromiumSafeStorage({ appName: "mako", keychain: empty.keychain, platform: "darwin", home })
  await assert.rejects(before.decrypt(chromium("x")), KeychainUnavailable)
  assert.equal(empty.state.items.size, 0, "the password is never made here")
  assert.equal(await before.available(), true, "missing isn't refused")
  empty.state.items.set(itemKey, password)
  assert.equal(await before.decrypt(chromium("now")), "now", "read once it exists")

  // A refusal holds for the process: nothing asks again, and the log says why, once.
  const warned: HostLogLine[] = []
  const stopHearing = followHostLog((line) => { if (line.level === "warn" && line.scope === "secrets") warned.push(line) })
  const refusing = keychain({ [itemKey]: password })
  refusing.state.refuse = true
  const refused = chromiumSafeStorage({ appName: "mako", keychain: refusing.keychain, platform: "darwin", home })
  await assert.rejects(refused.decrypt(chromium("x")), KeychainUnavailable)
  assert.equal(await refused.available(), false)
  await assert.rejects(refused.decrypt(chromium("x")), KeychainUnavailable)
  stopHearing()
  assert.equal(refusing.state.reads, 1, "one prompt, not one per secret")
  assert.deepEqual(warned.map(({ message, fields }) => [message, fields]), [
    ["the keychain refused the safe-storage item; older secrets can't be moved this run", { service: "mako Safe Storage", reason: "User canceled the operation." }],
  ], "the refusal is logged once, with the keychain's reason")

  assert.equal(await chromiumSafeStorage({ appName: "mako", keychain: login, platform: "linux", home }).available(), false, "Linux keeps its password elsewhere")
  assert.equal(await chromiumSafeStorage({ appName: "mako", keychain: login, platform: "darwin", home: join(root, "no-home") }).available(), false, "no login keychain, no ask")

  // The host in Node mode: the desktop's handover first, its own wrapping key without one.
  const userRoot = join(root, "user")
  const chain = standInKeychain()
  const host = (wrapping: WrappingKeys, handoverUntil = 0) => openHostSecrets({ userRoot, wrapping, safeStorage: chromiumSafeStorage({ appName: "mako", keychain: keychain({ [itemKey]: password }).keychain, platform: "darwin", home }), legacy: [], handoverUntil })
  const first = host(standInWrapping(chain, "desktop"))
  await first.secrets.write("saved-key", "cursor", "cursor-key")
  const desktopKey = await electronKey(userRoot, chain)

  // Handed the key, a host wraps it for itself behind the answer, so a successor on its own reads only its own item.
  const graced = host(standInWrapping(chain, "helper"), Date.now() + 5_000)
  const readsBefore = chain.reads
  const waiting = graced.secrets.read("saved-key", "cursor")
  // The socket's route clears its buffer once the offer is taken, as `server.ts` does.
  const offered = Buffer.from(desktopKey)
  await graced.handover.offer(offered)
  offered.fill(0)
  assert.equal((await waiting)?.value, "cursor-key")
  await until(async () => JSON.parse(await readFile(join(userRoot, "secrets", "data-key"), "utf8")).wraps.length === 2)
  assert.deepEqual(JSON.parse(await readFile(join(userRoot, "secrets", "data-key"), "utf8")).wraps.map((entry: { holder: string }) => entry.holder), [standInHolder("desktop"), standInHolder("helper")])
  assert.equal(chain.reads - readsBefore, 2, "a desktop that started the host hands the key over; the host's keychain then makes and checks its own item, reading no other")

  const alone = standInKeychain(Object.fromEntries([...chain.items].filter(([item]) => !item.endsWith(standInHolder("desktop")))))
  const nodeMode = host(standInWrapping(alone, "helper"))
  assert.equal((await nodeMode.secrets.read("saved-key", "cursor"))?.value, "cursor-key", "a host with no desktop reads its own item")
  assert.equal(alone.reads, 1)
  assert.equal(await nodeMode.handover.wanted(), false, "a host with its own wrap spares an updated desktop a Keychain prompt")

  const restarted = standInKeychain(Object.fromEntries(alone.items))
  const successor = host(standInWrapping(restarted, "helper"), Date.now() + 5_000)
  const reading = successor.secrets.read("saved-key", "cursor")
  assert.deepEqual(await Promise.all([successor.handover.wanted(), successor.handover.wanted()]), [false, false])
  assert.equal((await reading)?.value, "cursor-key")
  assert.deepEqual([restarted.reads, restarted.writes], [1, 0], "concurrent attaches use only the Helper's existing item")

  const missing = standInKeychain()
  assert.equal(await host(standInWrapping(missing, "helper")).handover.wanted(), true)
  assert.deepEqual([missing.reads, missing.writes], [1, 0], "a missing item asks the desktop without trying another binary's item")
  const other = standInKeychain(Object.fromEntries(chain.items))
  assert.equal(await host(standInWrapping(other, "other")).handover.wanted(), true)
  assert.equal(other.reads, 0, "without its own wrap the host waits for the desktop")

  const late = standInKeychain(Object.fromEntries(chain.items))
  const lapsed = host(standInWrapping(late, "helper"), Date.now() + 100)
  const startedAt = Date.now()
  assert.equal((await lapsed.secrets.read("saved-key", "cursor"))?.value, "cursor-key")
  assert.ok(Date.now() - startedAt >= 90, "with no desktop, it waits out the grace once")
  assert.equal(late.reads, 1)

  const denied = standInKeychain(Object.fromEntries(chain.items))
  denied.refuse = true
  const refusedHost = host(standInWrapping(denied, "helper"))
  await assert.rejects(refusedHost.secrets.read("saved-key", "cursor"), { name: "SecretLocked", reason: "unavailable" }, "refused is waiting for a key, not broken")
  await assert.rejects(refusedHost.secrets.read("saved-key", "cursor"), { name: "SecretLocked", reason: "unavailable" })
  assert.equal(denied.reads, 1, "after a refusal the host doesn't ask again")
  await refusedHost.handover.offer(desktopKey)
  assert.equal((await refusedHost.secrets.read("saved-key", "cursor"))?.value, "cursor-key", "the desktop's handover still opens it")

  // An older store, in format 1, read by a host on its own: through safeStorage's item, and left for the desktop to move.
  const olderRoot = join(root, "older")
  const olderKey = Buffer.alloc(32, 3)
  await mkdir(join(olderRoot, "secrets"), { recursive: true })
  await writeFile(join(olderRoot, "secrets", "data-key"), JSON.stringify({ format: 1, id: keyId(olderKey), wrapped: chromium(olderKey.toString("base64")).toString("base64") }))
  const olderChain = standInKeychain()
  const older = openHostSecrets({ userRoot: olderRoot, wrapping: standInWrapping(olderChain, "helper"), safeStorage: chromiumSafeStorage({ appName: "mako", keychain: keychain({ [itemKey]: password }).keychain, platform: "darwin", home }), legacy: [] })
  await older.secrets.write("saved-key", "cursor", "older-store")
  assert.equal((await older.secrets.read("saved-key", "cursor"))?.value, "older-store")
  assert.equal(JSON.parse(await readFile(join(olderRoot, "secrets", "data-key"), "utf8")).format, 1, "a host doesn't move it")
  assert.equal(olderChain.writes, 0)

  // An older file sealed by safeStorage is taken over in Node mode too.
  const legacyDirectory = join(root, "legacy")
  await mkdir(legacyDirectory)
  await writeFile(join(legacyDirectory, "openai.bin"), chromium("legacy-openai-key"))
  const adopting = openHostSecrets({
    userRoot,
    wrapping: standInWrapping(chain, "helper"),
    safeStorage: chromiumSafeStorage({ appName: "mako", keychain: keychain({ [itemKey]: password }).keychain, platform: "darwin", home }),
    legacy: [{
      path: (kind, name) => kind === "saved-key" ? join(legacyDirectory, `${name}.bin`) : null,
      names: async (kind) => kind === "saved-key" ? ["openai"] : [],
    }],
  })
  assert.equal((await adopting.secrets.read("saved-key", "openai"))?.value, "legacy-openai-key")
  await assert.rejects(readFile(join(legacyDirectory, "openai.bin")), { code: "ENOENT" }, "the older file is gone once its record is written")

  assert.equal(securityValue('password: "plain"\n'), "plain")
  assert.equal(securityValue(`password: 0x${Buffer.from("a\nb").toString("hex").toUpperCase()}  "a\\012b"\n`), "a\nb")
  assert.equal(securityValue("keychain: \"/Users/x/login.keychain-db\"\n"), null)

  console.log("Keychain safe storage: opens exactly what safeStorage sealed on macOS and seals nothing; one keychain read per process; never makes the password; a refusal asks once; a Node-mode host takes the desktop's handover first and wraps it for itself, reads its own item without one, reads an older store without moving it, and takes over older files")
} finally {
  await rm(root, { recursive: true, force: true })
}

async function electronKey(userRoot: string, chain: ReturnType<typeof standInKeychain>): Promise<Buffer> {
  const { wrappedKey } = await import("@mako/host/base/data-key")
  const { dataKeyPath } = await import("@mako/host/base/host-secrets")
  const { NO_SAFE_STORAGE } = await import("@mako/host/base/secure-storage")
  const key = await wrappedKey(dataKeyPath(userRoot), { wrapping: standInWrapping(chain, "desktop"), safeStorage: NO_SAFE_STORAGE, migrate: true }).key(false)
  assert.ok(key)
  return key
}

async function until(done: () => Promise<boolean>, ms = 5_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await done().catch(() => false))) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

// The addon reads no item as null, not undefined: nothing found, never a found value that isn't one.
assert.deepEqual(passwordRead(null), { kind: "missing" })
assert.deepEqual(passwordRead(undefined), { kind: "missing" })
assert.deepEqual(passwordRead("secret"), { kind: "found", value: "secret" })

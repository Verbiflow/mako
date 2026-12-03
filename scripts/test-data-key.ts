import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { handedKey, keyId, wrappedKey } from "@mako/host/base/data-key"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { openHostSecrets } from "@mako/host/base/host-secrets"
import { aesSealer, fileSecrets, type SecretKey } from "@mako/host/base/secrets"
import { NO_SAFE_STORAGE, type LegacySafeStorage } from "@mako/host/base/secure-storage"
import { NO_WRAPPING_KEYS, wrappingKeyItem } from "@mako/host/base/wrapping-keys"
import { standInHolder, standInKeychain, standInSafeStorage, standInWrapping, type StandInKeychain } from "./lib/stand-in-keychain.ts"

/**
 * The data key's file: format 2 wraps the key with AES-256-GCM under each
 * binary's own 256-bit key; format 1 (Electron's `safeStorage`, AES-128) is
 * only read, to move a store to format 2. Stand-in keychains here, the host's
 * real code over them; the real macOS keychain is `test-secrets-keychain.mjs`.
 */
const run = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), "mako-data-key-"))
const isLocked = (reason: "unavailable" | "unreadable") => ({ name: "SecretLocked", reason })
const FileSchema = z.object({ format: z.literal(2), id: z.string(), wraps: z.array(z.object({ holder: z.string(), iv: z.string(), sealed: z.string() })) }).passthrough()
const RacerSchema = z.object({ binary: z.string(), id: z.string() })
/** What a build before format 2 parsed the data key file with. */
const OlderKeyFileSchema = z.object({ format: z.literal(1), id: z.string(), wrapped: z.string().min(1) })
const readFile2 = async (path: string) => FileSchema.parse(JSON.parse(await readFile(path, "utf8")))

/** `binary` opening the store at `path` in a fresh process. */
function opened(path: string, chain: StandInKeychain, binary: string, { safeStorage = NO_SAFE_STORAGE, migrate = binary === "desktop" }: { safeStorage?: LegacySafeStorage; migrate?: boolean } = {}) {
  return wrappedKey(path, { wrapping: standInWrapping(chain, binary), safeStorage, migrate })
}
const store = (directory: string, key: SecretKey) => fileSecrets(directory, aesSealer(key))
const fixed = (key: Buffer): SecretKey => ({ available: async () => true, key: async () => key })
const itemOf = (binary: string) => `${wrappingKeyItem("mako", standInHolder(binary)).service}/${standInHolder(binary)}`

/** A store an older build left: records sealed under `key`, and the key in format 1, wrapped by `safeStorage`. */
async function olderStore(directory: string, safeStorage: ReturnType<typeof standInSafeStorage>) {
  const key = randomBytes(32)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, "data-key"), JSON.stringify({ format: 1, id: keyId(key), wrapped: safeStorage.seal(key.toString("base64")).toString("base64") }), { mode: 0o600 })
  const older = store(directory, fixed(key))
  for (const name of ["cursor", "utility/openai", "utility/anthropic"]) await older.write("saved-key", name, `${name}-value`)
  await older.write("harness-sign-in", "claude/default", "sign-in-value")
  await older.write("mako-sign-in", "cloud/mako", "cloud-value")
  return key
}
async function readsEverything(directory: string, key: SecretKey) {
  const secrets = store(directory, key)
  for (const name of ["cursor", "utility/openai", "utility/anthropic"]) assert.equal((await secrets.read("saved-key", name))?.value, `${name}-value`, name)
  assert.equal((await secrets.read("harness-sign-in", "claude/default"))?.value, "sign-in-value")
  assert.equal((await secrets.read("mako-sign-in", "cloud/mako"))?.value, "cloud-value")
}

try {
  // A fresh store: format 2, one AES-256-GCM wrap under the maker's 256-bit key, and nothing in format 1's shape.
  {
    const directory = join(root, "fresh")
    const path = join(directory, "data-key")
    const chain = standInKeychain()
    const secrets = store(directory, opened(path, chain, "desktop"))
    await secrets.write("saved-key", "cursor", "fresh-value")
    const file = await readFile2(path)
    assert.equal(file.wraps.length, 1)
    assert.equal(file.wraps[0]?.holder, standInHolder("desktop"))
    assert.equal(JSON.stringify(file).includes("wrapped"), false, "no safeStorage wrap")
    assert.equal(Buffer.from(chain.items.get(itemOf("desktop")) ?? "", "base64").length, 32, "the wrapping key is 32 random bytes")
    assert.equal(Buffer.from(file.wraps[0]?.sealed ?? "", "base64url").length, 48, "32 bytes of key and GCM's 16-byte tag")
    assert.equal((await store(directory, opened(path, chain, "desktop")).read("saved-key", "cursor"))?.value, "fresh-value")
  }

  // An older build's store moves on the desktop's first open, and every secret reads after.
  {
    const directory = join(root, "migrated")
    const path = join(directory, "data-key")
    const safeStorage = standInSafeStorage()
    const original = await olderStore(directory, safeStorage)
    const chain = standInKeychain()

    // A host doesn't move it: it reads format 1 as before and leaves it to the desktop.
    const host = opened(path, chain, "helper", { safeStorage })
    await readsEverything(directory, host)
    assert.equal(JSON.parse(await readFile(path, "utf8")).format, 1, "a host leaves the move to the desktop")
    assert.equal(chain.writes, 0, "and makes no keychain item for it")

    const heard: HostLogLine[] = []
    const stop = followHostLog((line) => { if (line.scope === "secrets") heard.push(line) })
    const desktop = opened(path, chain, "desktop", { safeStorage })
    const decryptsBefore = safeStorage.decrypts
    const rotated = await desktop.key(false)
    assert.ok(rotated && !rotated.equals(original), "a new data key: every record is re-sealed")
    stop()
    assert.equal(safeStorage.decrypts - decryptsBefore, 1, "safeStorage is read once, for the move")
    assert.deepEqual(heard.map((line) => line.message), ["data key rotated to AES-256-GCM"])
    const file = await readFile2(path)
    assert.equal(file.id, keyId(rotated))
    assert.deepEqual(file.wraps.map((entry) => entry.holder), [standInHolder("desktop")])

    // After the move nothing reads safeStorage: a closed one, or none at all, changes nothing.
    safeStorage.open = false
    await readsEverything(directory, opened(path, chain, "desktop", { safeStorage }))
    await readsEverything(directory, opened(path, chain, "desktop", { safeStorage: NO_SAFE_STORAGE }))
    assert.equal(safeStorage.decrypts - decryptsBefore, 1)

    // An older build reading the moved file: format 1 only, so it finds the store locked, and can't replace the key.
    assert.equal(OlderKeyFileSchema.safeParse(JSON.parse(await readFile(path, "utf8"))).success, false, "an older build can't parse it: locked, not lost")
    await readsEverything(directory, opened(path, chain, "desktop"))

    // The handed key: the host takes it, then wraps it for itself, so on its own later it asks nothing of the desktop's item.
    const handed = handedKey(path)
    await handed.offer(rotated)
    await opened(path, chain, "helper").adopt(rotated)
    assert.deepEqual((await readFile2(path)).wraps.map((entry) => entry.holder).sort(), [standInHolder("desktop"), standInHolder("helper")].sort())
    const withoutDesktop = standInKeychain(Object.fromEntries([...chain.items].filter(([item]) => item !== itemOf("desktop"))))
    await readsEverything(directory, opened(path, withoutDesktop, "helper"))
    assert.equal(withoutDesktop.reads, 1, "one read: its own item")
  }

  // A binary with no wrap reads another's (where a prompt would be), wraps the key for itself, and from then asks only its own.
  {
    const directory = join(root, "newcomer")
    const path = join(directory, "data-key")
    const chain = standInKeychain()
    await store(directory, opened(path, chain, "desktop")).write("saved-key", "cursor", "value")
    assert.equal((await store(directory, opened(path, chain, "dev-electron")).read("saved-key", "cursor"))?.value, "value")
    assert.deepEqual((await readFile2(path)).wraps.map((entry) => entry.holder), [standInHolder("desktop"), standInHolder("dev-electron")])
    const alone = standInKeychain(Object.fromEntries([...chain.items].filter(([item]) => item !== itemOf("desktop"))))
    assert.equal((await store(directory, opened(path, alone, "dev-electron")).read("saved-key", "cursor"))?.value, "value")
    assert.equal(alone.reads, 1)
  }

  // A refusal: locked, once, and nothing asked again in that process.
  {
    const directory = join(root, "refused")
    const path = join(directory, "data-key")
    const chain = standInKeychain()
    await store(directory, opened(path, chain, "desktop")).write("saved-key", "cursor", "value")
    const refusing = standInKeychain(Object.fromEntries(chain.items))
    refusing.refuse = true
    const secrets = store(directory, opened(path, refusing, "dev-electron"))
    await assert.rejects(secrets.read("saved-key", "cursor"), isLocked("unavailable"))
    await assert.rejects(secrets.read("saved-key", "cursor"), isLocked("unavailable"))
    assert.equal(refusing.reads, 1, "one ask, not one per wrap or per secret")
  }

  // Tampering: GCM's tag, the id and the holder bound into each wrap catch every change.
  {
    const directory = join(root, "tampered")
    const path = join(directory, "data-key")
    const chain = standInKeychain()
    await store(directory, opened(path, chain, "desktop")).write("saved-key", "cursor", "value")
    const good = await readFile(path, "utf8")
    const file = await readFile2(path)
    const entry = file.wraps[0]
    assert.ok(entry)
    const flip = (text: string, at: number) => {
      const bytes = Buffer.from(text, "base64url")
      bytes[at] = (bytes[at] ?? 0) ^ 1
      return bytes.toString("base64url")
    }
    const tampered = {
      "a bit of the sealed key": { ...file, wraps: [{ ...entry, sealed: flip(entry.sealed, 3) }] },
      "a bit of the tag": { ...file, wraps: [{ ...entry, sealed: flip(entry.sealed, 40) }] },
      "a bit of the IV": { ...file, wraps: [{ ...entry, iv: flip(entry.iv, 0) }] },
      "the wrap given another holder": { ...file, wraps: [{ ...entry, holder: standInHolder("dev-electron") }] },
    }
    const warned: HostLogLine[] = []
    const stop = followHostLog((line) => { if (line.level === "warn" && line.scope === "secrets") warned.push(line) })
    for (const [what, changed] of Object.entries(tampered)) {
      await writeFile(path, JSON.stringify(changed))
      if (what === "the wrap given another holder") chain.items.set(itemOf("dev-electron"), chain.items.get(itemOf("desktop")) ?? "")
      await assert.rejects(store(directory, opened(path, chain, what === "the wrap given another holder" ? "dev-electron" : "desktop")).read("saved-key", "cursor"), isLocked("unreadable"), what)
    }
    stop()
    assert.ok(warned.some((line) => line.message.startsWith("a wrap of the data key didn't open")), "a wrap that fails its tag is logged")
    chain.items.delete(itemOf("dev-electron"))
    await writeFile(path, good)
    const replaced = standInKeychain({ [itemOf("desktop")]: randomBytes(32).toString("base64") })
    await assert.rejects(store(directory, opened(path, replaced, "desktop")).read("saved-key", "cursor"), isLocked("unreadable"), "another wrapping key in the item")
    await writeFile(path, good.replace(/"format":2/, '"format":3'))
    await assert.rejects(store(directory, opened(path, chain, "desktop")).read("saved-key", "cursor"), isLocked("unreadable"), "a format this build doesn't know")
    await writeFile(path, good)
    assert.equal((await store(directory, opened(path, chain, "desktop")).read("saved-key", "cursor"))?.value, "value", "and the untouched file still opens")

    // A changed wrap of this binary's own, beside another binary's good one: opens through the other and is written anew.
    await opened(path, chain, "helper").adopt((await opened(path, chain, "desktop").key(false)) ?? Buffer.alloc(0))
    const both = await readFile2(path)
    await writeFile(path, JSON.stringify({ ...both, wraps: both.wraps.map((wrap) => wrap.holder === standInHolder("desktop") ? { ...wrap, sealed: flip(wrap.sealed, 5) } : wrap) }))
    assert.equal((await store(directory, opened(path, chain, "desktop")).read("saved-key", "cursor"))?.value, "value")
    assert.equal((await store(directory, opened(path, standInKeychain({ [itemOf("desktop")]: chain.items.get(itemOf("desktop")) ?? "" }), "desktop")).read("saved-key", "cursor"))?.value, "value", "its own wrap was written anew")
  }

  // Many binaries: the file keeps the newest 16 wraps, and a binary whose wrap went opens as a newcomer.
  {
    const directory = join(root, "crowded")
    const path = join(directory, "data-key")
    const chain = standInKeychain()
    await store(directory, opened(path, chain, "desktop")).write("saved-key", "cursor", "value")
    for (let i = 0; i < 20; i++) assert.equal((await store(directory, opened(path, chain, `binary-${i}`)).read("saved-key", "cursor"))?.value, "value")
    const holders = (await readFile2(path)).wraps.map((entry) => entry.holder)
    assert.equal(holders.length, 16)
    assert.equal(holders.at(-1), standInHolder("binary-19"))
    assert.equal(holders.includes(standInHolder("desktop")), false)
    assert.equal((await store(directory, opened(path, chain, "desktop")).read("saved-key", "cursor"))?.value, "value")
  }

  // Racing in one process: every binary moving one older store at once ends with one key and every wrap kept.
  {
    const directory = join(root, "racing")
    const path = join(directory, "data-key")
    const safeStorage = standInSafeStorage()
    const original = await olderStore(directory, safeStorage)
    const chain = standInKeychain()
    const binaries = ["desktop", "dev-electron", "desktop-2", "dev-electron-2"]
    const keys = await Promise.all(binaries.map((binary) => opened(path, chain, binary, { safeStorage, migrate: true }).key(true)))
    for (const key of keys) {
      assert.ok(key && !key.equals(original), "every racer rotated away from the old key")
      assert.ok(key.equals(keys[0] ?? Buffer.alloc(0)), "every racer ends with the same rotated key")
    }
    assert.deepEqual((await readFile2(path)).wraps.map((entry) => entry.holder).sort(), binaries.map(standInHolder).sort(), "no racer dropped another's wrap")
    await readsEverything(directory, opened(path, chain, "desktop"))
  }

  // Racing in processes of their own, with real file locks: a move, and a fresh store made by several processes of one binary.
  {
    const keychainDirectory = join(root, "shared-keychain")
    const child = (path: string, binary: string, mode: "migrate" | "open") =>
      run(process.execPath, ["--import", "tsx", "scripts/lib/data-key-race-child.ts", path, keychainDirectory, binary, mode]).then(({ stdout }) => RacerSchema.parse(JSON.parse(stdout)))

    const moving = join(root, "race-move")
    const original = await olderStore(moving, standInSafeStorage())
    const movers = await Promise.all(["desktop", "desktop", "dev-electron", "dev-electron", "helper", "helper"].map((binary) => child(join(moving, "data-key"), binary, binary === "helper" ? "open" : "migrate")))
    const rotated = movers.filter((mover) => mover.binary !== "helper")
    assert.equal(new Set(rotated.map((mover) => mover.id)).size, 1, "every rotator holds the one new key")
    assert.notEqual(rotated[0]?.id, keyId(original))
    const moved = await readFile2(join(moving, "data-key"))
    assert.equal(moved.id, rotated[0]?.id)
    const helpersAfter = await Promise.all(["helper", "helper"].map((binary) => child(join(moving, "data-key"), binary, "open")))
    assert.ok(helpersAfter.every((helper) => helper.id === moved.id), "a helper that opened before rotation refreshes to the new key")
    for (const binary of ["desktop", "dev-electron"]) assert.ok(moved.wraps.some((entry) => entry.holder === standInHolder(binary)), `${binary}'s wrap kept`)

    const fresh = join(root, "race-fresh")
    const makers = await Promise.all(Array.from({ length: 6 }, (_, i) => child(join(fresh, "data-key"), i % 3 ? "desktop" : "helper", "migrate")))
    assert.equal(new Set(makers.map((maker) => maker.id)).size, 1, "one data key between them")
    const after = await Promise.all(["desktop", "helper"].map((binary) => child(join(fresh, "data-key"), binary, "open")))
    assert.deepEqual(new Set(after.map((opener) => opener.id)), new Set([makers[0]?.id]), "and each binary opens it after, from its own item")
  }

  // No keychain at all: a machine's own key file (`keyFile`) keeps the store, and no data key file is made.
  {
    const userRoot = join(root, "keyless")
    const keyFile = join(userRoot, "secrets", "host-key")
    const first = openHostSecrets({ userRoot, wrapping: NO_WRAPPING_KEYS, safeStorage: NO_SAFE_STORAGE, legacy: [], keyFile }).secrets
    assert.equal(await first.durable(), true)
    await first.write("mako-sign-in", "cloud/device", "device-credential")
    const again = openHostSecrets({ userRoot, wrapping: NO_WRAPPING_KEYS, safeStorage: NO_SAFE_STORAGE, legacy: [], keyFile }).secrets
    assert.equal((await again.read("mako-sign-in", "cloud/device"))?.value, "device-credential")
    assert.equal(Buffer.from((await readFile(keyFile, "utf8")).trim(), "base64").length, 32)
    await assert.rejects(readFile(join(userRoot, "secrets", "data-key")), { code: "ENOENT" })
  }

  console.log("Data key: a fresh store wraps its key with AES-256-GCM under a 256-bit key of its maker's own; an older store moves on the desktop's first open with every secret readable after and safeStorage read once; a host leaves the move to the desktop and wraps a handed key for itself; a newcomer binary asks another's item once and its own after; a refusal asks once; tampering with a wrap, its IV, tag or holder, or the wrapping key is refused; 16 wraps at most; racers in one process and in their own processes end with one key and every wrap; a keyless machine keeps its key file")
} finally {
  await rm(root, { recursive: true, force: true })
}

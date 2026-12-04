import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire, syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { z } from "zod"
import { handedKey, keyId, wrappedKey } from "@mako/host/base/data-key"
import { withFileLock } from "@mako/host/base/file-lock"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { openHostSecrets } from "@mako/host/base/host-secrets"
import { aesSealer, fileSecrets, type SecretKey } from "@mako/host/base/secrets"
import { keychainReachable, NO_SAFE_STORAGE, type LegacySafeStorage } from "@mako/host/base/secure-storage"
import { NO_WRAPPING_KEYS, wrappingKeyItem } from "@mako/host/base/wrapping-keys"
import { rotationWrapping } from "./lib/data-key-rotation-child.ts"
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
/** A host handed `key` over the socket, as the desktop does: refused unless it is the store's. */
function handedFor(path: string, key: Buffer): SecretKey {
  const handed = handedKey(path)
  const taken = handed.offer(key)
  return { available: async () => { await taken; return handed.available() }, key: async (create, id) => { await taken; return handed.key(create, id) } }
}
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

  // A move that can't be made yet never locks the store: the desktop hands over the key it opened and moves it later.
  {
    // No keychain item can be kept (a Linux desktop whose Secret Service doesn't answer): format 1 stays, and opens.
    const directory = join(root, "unmovable")
    const path = join(directory, "data-key")
    const safeStorage = standInSafeStorage()
    const original = await olderStore(directory, safeStorage)
    const shut = standInKeychain()
    shut.refuse = true
    const desktop = opened(path, shut, "desktop", { safeStorage })
    assert.ok((await desktop.key(false))?.equals(original), "the key it opened, handed over as it is")
    assert.ok((await desktop.key(false))?.equals(original), "and again, without asking the keychain again")
    assert.equal(shut.reads, 1, "one ask, then the keychain is left alone for the run")
    assert.equal(JSON.parse(await readFile(path, "utf8")).format, 1, "nothing changed")
    await readsEverything(directory, handedFor(path, original))

    // A record can't be staged (its folder can't be written): nothing is published, the key still opens, no temporary file stays.
    // Windows keeps no write bit on a folder, and root writes regardless.
    const chain = standInKeychain()
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      await chmod(join(directory, "saved-key"), 0o500)
      try {
        const staged = opened(path, chain, "desktop", { safeStorage })
        assert.ok((await staged.key(false))?.equals(original), "a sweep that can't stage leaves the store as it was")
        assert.equal(JSON.parse(await readFile(path, "utf8")).format, 1)
        assert.deepEqual((await readdir(directory, { recursive: true })).filter((file) => file.endsWith(".tmp")), [])
      } finally { await chmod(join(directory, "saved-key"), 0o700) }
    }

    // Later, with a keychain that keeps the item and a store that can be written, the move is made.
    const moved = await opened(path, chain, "desktop", { safeStorage }).key(false)
    assert.ok(moved && !moved.equals(original))
    assert.equal((await readFile2(path)).id, keyId(moved))
    await readsEverything(directory, opened(path, chain, "desktop"))
  }

  // Whether a keychain can be asked is answered honestly on each platform, before anything is asked.
  {
    assert.equal(keychainReachable(root, { platform: "linux", env: {} }), false, "Linux with no session bus has no Secret Service")
    assert.equal(keychainReachable(root, { platform: "linux", env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" } }), true)
    assert.equal(keychainReachable(root, { platform: "darwin", env: {} }), false, "a home with no login keychain")
    assert.equal(keychainReachable(root, { platform: "win32", env: {} }), true, "Windows always has its Credential Manager")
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

  // Another process waiting on a keychain prompt holds up no secret here: the lock is never held across the keychain.
  {
    const directory = join(root, "prompt")
    const path = join(directory, "data-key")
    const keychainDirectory = join(root, "prompt-keychain")
    const gate = join(root, "prompt-answered")
    const desktop = wrappedKey(path, { wrapping: rotationWrapping(keychainDirectory), safeStorage: NO_SAFE_STORAGE, migrate: true })
    const secrets = store(directory, desktop)
    await secrets.write("saved-key", "cursor", "before-the-prompt")
    const prompting = spawn(process.execPath, ["--import", "tsx", "scripts/lib/data-key-prompt-child.ts", path, keychainDirectory, gate], { stdio: ["ignore", "pipe", "inherit", "ipc"] })
    let printed = ""
    prompting.stdout?.on("data", (chunk: Buffer) => { printed += chunk.toString() })
    const exited = new Promise<number | null>((resolve) => prompting.on("exit", resolve))
    try {
      await new Promise<void>((resolve, reject) => {
        prompting.once("message", () => resolve())
        prompting.once("exit", () => reject(new Error("the prompting process ended before it asked")))
      })
      const started = performance.now()
      const work = (async () => {
        assert.deepEqual((await secrets.list("saved-key")).map((entry) => entry.name), ["cursor"])
        await secrets.write("saved-key", "during", "while-another-process-is-asked")
        assert.equal((await secrets.read("saved-key", "during"))?.value, "while-another-process-is-asked")
        await secrets.delete("saved-key", "during")
        assert.equal((await secrets.read("saved-key", "cursor"))?.value, "before-the-prompt")
      })()
      await Promise.race([work, delay(5_000).then(() => { throw new Error("a secret waited on another process's keychain prompt") })])
      assert.ok(performance.now() - started < 2_000, "every secret answered while the prompt was up")
      await writeFile(gate, "")
      assert.equal(await exited, 0, "the prompting process opens the store once answered")
      assert.equal(printed.trim(), keyId((await desktop.key(false)) ?? Buffer.alloc(0)))
    } finally {
      prompting.kill()
    }
  }

  // A host's secret operations read the key file once, then check it by a stat; reads and listings run side by side,
  // not one after another, and take no lock.
  {
    const userRoot = join(root, "cached")
    const path = join(userRoot, "secrets", "data-key")
    const chain = standInKeychain()
    const key = await opened(path, chain, "desktop").key(true)
    assert.ok(key)
    const host = openHostSecrets({ userRoot, wrapping: NO_WRAPPING_KEYS, safeStorage: NO_SAFE_STORAGE, legacy: [] })
    await host.handover.offer(key)
    for (let index = 0; index < 8; index++) await host.secrets.write("saved-key", `key-${index}`, `value-${index}`)
    const opens = { file: 0 }
    const promises = createRequire(import.meta.url)("node:fs/promises")
    const { open: realOpen, readFile: realRead } = promises
    const counted = (target: string) => { if (target === path) opens.file++ }
    promises.open = (target: string, ...rest: unknown[]) => { counted(target); return realOpen(target, ...rest) }
    promises.readFile = (target: string, ...rest: unknown[]) => { counted(target); return realRead(target, ...rest) }
    syncBuiltinESMExports()
    try {
      // Another process holding the store's lock (a write, a rotation) holds up no read or listing.
      await withFileLock(`${path}.lock`, async () => {
        const reads = (async () => {
          await Promise.all(Array.from({ length: 64 }, (_, index) => host.secrets.read("saved-key", `key-${index % 8}`)))
          for (let index = 0; index < 64; index++) assert.equal((await host.secrets.read("saved-key", `key-${index % 8}`))?.value, `value-${index % 8}`)
          for (let index = 0; index < 16; index++) assert.equal((await host.secrets.list("saved-key")).length, 8)
        })()
        await Promise.race([reads, delay(3_000).then(() => { throw new Error("a read or listing waited for the store's lock") })])
      })
    } finally {
      promises.open = realOpen
      promises.readFile = realRead
      syncBuiltinESMExports()
    }
    assert.ok(opens.file <= 1, `the key file is read once, then checked by stat (${opens.file} reads for 144 operations)`)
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
    // A delete with no data key file at all (signing out) finishes, and promptly.
    await Promise.race([again.delete("mako-sign-in", "cloud/device"), delay(3_000).then(() => { throw new Error("a delete with no data key file never finished") })])
    assert.equal(await again.read("mako-sign-in", "cloud/device"), null)
  }

  console.log("Data key: a fresh store wraps its key with AES-256-GCM under a 256-bit key of its maker's own; an older store moves on the desktop's first open with every secret readable after and safeStorage read once; a host leaves the move to the desktop and wraps a handed key for itself; a newcomer binary asks another's item once and its own after; a refusal asks once; tampering with a wrap, its IV, tag or holder, or the wrapping key is refused; 16 wraps at most; racers in one process and in their own processes end with one key and every wrap; a keyless machine keeps its key file")
} finally {
  await rm(root, { recursive: true, force: true })
}

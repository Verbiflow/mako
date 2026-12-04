import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createCipheriv, randomBytes } from "node:crypto"
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { keyId, wrappedKey } from "@mako/host/base/data-key"
import { dataKeyPath, openHostSecrets } from "@mako/host/base/host-secrets"
import { GrantedSecrets, secretVersion } from "@mako/host/base/secret-grants"
import { aesSealer, fileSecrets, SECRET_KINDS, type SecretKey } from "@mako/host/base/secrets"
import { NO_SAFE_STORAGE } from "@mako/host/base/secure-storage"
import { standInKeychain, standInSafeStorage, standInWrapping } from "./lib/stand-in-keychain.ts"
import { rotationWrapping } from "./lib/data-key-rotation-child.ts"

const root = await mkdtemp(join(tmpdir(), "mako-rotation-"))
const NAMES = ["a", "nested/b", "z"]
const OlderFileSchema = z.object({ format: z.literal(1), id: z.string(), wrapped: z.string() })
const RecordSealSchema = z.object({ sealed: z.string() }).passthrough()
const CheckpointSchema = z.object({ step: z.string() })
const LoggedSchema = z.object({ message: z.string(), fields: z.object({ kind: z.string().optional(), name: z.string().optional() }).passthrough() })
const CurrentSchema = z.object({ format: z.literal(2), id: z.string(), rotation: z.object({ state: z.literal("complete") }) })
const fixed = (key: Buffer): SecretKey => ({ available: async () => true, key: async () => key })
const store = (directory: string, key: SecretKey) => fileSecrets(directory, aesSealer(key))

async function older(directory: string) {
  const key = randomBytes(32)
  const safeStorage = standInSafeStorage()
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, "data-key"), JSON.stringify({ format: 1, id: keyId(key), wrapped: safeStorage.seal(key.toString("base64")).toString("base64") }), { mode: 0o600 })
  const secrets = store(directory, fixed(key))
  for (const name of NAMES) {
    await secrets.write("saved-key", name, `${name}-value`)
    // An actual pre-rotation record has no key-id prefix.
    const path = join(directory, "saved-key", `${name}.json`)
    const record = RecordSealSchema.parse(JSON.parse(await readFile(path, "utf8")))
    await writeFile(path, JSON.stringify({ ...record, sealed: record.sealed.slice(record.sealed.indexOf(":") + 1) }))
  }
  return { key, listings: await secrets.list("saved-key") }
}

/** What every rotation process logged as a warning, as JSON lines. */
const logged: string[] = []

function child(path: string, chain: string, stopAt?: string) {
  const process = spawn(globalThis.process.execPath, ["--import", "tsx", "scripts/lib/data-key-rotation-child.ts", path, chain, ...(stopAt ? [stopAt] : [])], { stdio: ["ignore", "pipe", "pipe", "ipc"] })
  let output = ""
  let error = ""
  let killed = false
  assert.ok(process.stdout && process.stderr)
  process.stdout.on("data", (chunk: Buffer) => { output += chunk.toString() })
  process.stderr.on("data", (chunk: Buffer) => { error += chunk.toString() })
  process.on("message", (message) => {
    assert.deepEqual(CheckpointSchema.parse(message), { step: stopAt })
    killed = process.kill("SIGKILL")
  })
  const timer = setTimeout(() => process.kill("SIGKILL"), 15_000)
  return new Promise<string>((resolve, reject) => {
    process.on("error", reject)
    process.on("exit", (code, signal) => {
      clearTimeout(timer)
      try {
        if (stopAt) {
          assert.equal(killed, true, `reached ${stopAt}: ${error}`)
          assert.equal(signal, "SIGKILL")
        } else assert.equal(code, 0, error)
        const lines = output.trim().split("\n").filter(Boolean)
        const id = stopAt ? "" : lines.pop() ?? ""
        logged.push(...lines)
        resolve(id)
      } catch (cause) { reject(cause) }
    })
  })
}

async function verify(directory: string, chain: string, before: Awaited<ReturnType<typeof older>>) {
  const path = join(directory, "data-key")
  const key = wrappedKey(path, { wrapping: rotationWrapping(chain), safeStorage: NO_SAFE_STORAGE, migrate: true })
  const secrets = store(directory, key)
  for (const name of NAMES) assert.equal((await secrets.read("saved-key", name))?.value, `${name}-value`)
  assert.deepEqual(await secrets.list("saved-key"), before.listings, "rotation preserves versions, expiry and save times")
  const current = CurrentSchema.parse(JSON.parse(await readFile(path, "utf8")))
  assert.notEqual(current.id, keyId(before.key))
  assert.equal((await readFile(path, "utf8")).includes("previous"), false, "old key retired")
  for (const name of NAMES) await assert.rejects(store(directory, fixed(before.key)).read("saved-key", name), { name: "SecretLocked" }, "a key from a v10 backup cannot open a rotated record")
  return current.id
}

try {
  const steps = ["before-key-switch", "keys-published", ...NAMES.flatMap((name) => [`record-ready:saved-key/${name}`, `record-moved:saved-key/${name}`]), "records-complete", "old-key-retired"]
  for (const format of [1, 2]) for (const [index, step] of steps.entries()) {
    const directory = join(root, `kill-${format}-${index}`, "secrets")
    const chain = join(root, `kill-${format}-${index}`, "keychain")
    const before = await older(directory)
    if (format === 2) {
      // The previous commit moved a store to GCM without rotating. It must rotate once too.
      const wrapping = rotationWrapping(chain)
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", await wrapping.own(), iv)
      cipher.setAAD(Buffer.from(`mako-data-key\0${keyId(before.key)}\0${wrapping.holder}`))
      const sealed = Buffer.concat([cipher.update(before.key), cipher.final(), cipher.getAuthTag()])
      await writeFile(join(directory, "data-key"), JSON.stringify({ format: 2, id: keyId(before.key), wraps: [{ holder: wrapping.holder, iv: iv.toString("base64url"), sealed: sealed.toString("base64url") }] }))
    }
    await child(join(directory, "data-key"), chain, step)
    // Resume in a fresh process, not the killed process's memory or a test-only recovery helper.
    const id = await child(join(directory, "data-key"), chain)
    assert.equal(await verify(directory, chain, before), id)
    assert.equal(await child(join(directory, "data-key"), chain), id, "opening again never rotates twice")
    console.log(`Format ${format} SIGKILL ${step}: resumed; all records open; old key refused`)
  }

  // Records that can't be opened never hold the store pending: each is quarantined and named, the rest rotate, and a
  // rotation killed mid-way among them resumes. A real rotating process, then a fresh one, as the desktop would.
  for (const stopAt of [undefined, "record-moved:saved-key/a"]) {
    const directory = join(root, `unopenable-${stopAt ? "killed" : "whole"}`, "secrets")
    const chain = join(root, `unopenable-${stopAt ? "killed" : "whole"}`, "keychain")
    const before = await older(directory)
    logged.length = 0
    const other = store(directory, fixed(randomBytes(32)))
    await other.write("saved-key", "orphan", "sealed-under-a-deleted-key")
    const orphan = RecordSealSchema.parse(JSON.parse(await readFile(join(directory, "saved-key", "orphan.json"), "utf8")))
    await writeFile(join(directory, "saved-key", "orphan.json"), JSON.stringify({ ...orphan, sealed: orphan.sealed.slice(orphan.sealed.indexOf(":") + 1) }))
    await mkdir(join(directory, "harness-sign-in"), { recursive: true })
    const good = await readFile(join(directory, "saved-key", "a.json"), "utf8")
    const bad = {
      "saved-key/truncated.json": good.slice(0, 40),
      "saved-key/schema.json": JSON.stringify({ format: 9, sealer: "aes-256-gcm" }),
      "saved-key/plain.json": JSON.stringify({ ...JSON.parse(good), name: "plain", sealer: "plain", sealed: "in-the-clear" }),
      "saved-key/misfiled.json": good,
      "harness-sign-in/large.json": JSON.stringify({ ...JSON.parse(good), kind: "harness-sign-in", name: "large", sealed: "A".repeat(2 * 1024 * 1024 + 1) }),
    }
    for (const [file, text] of Object.entries(bad)) await writeFile(join(directory, file), text)
    if (stopAt) await child(join(directory, "data-key"), chain, stopAt)
    const id = await child(join(directory, "data-key"), chain)
    assert.equal(await verify(directory, chain, before), id, "every good record rotated; the store isn't left pending")
    const quarantined = (await readdir(join(directory, "quarantine"), { recursive: true })).filter((file) => file.endsWith(".json")).map((file) => file.replace(/\.\d+\.json$/, "")).sort()
    assert.deepEqual(quarantined, ["harness-sign-in/large", "saved-key/misfiled", "saved-key/orphan", "saved-key/plain", "saved-key/schema", "saved-key/truncated"], "each unopenable record is moved to quarantine, whole")
    for (const file of Object.keys(bad)) await assert.rejects(readFile(join(directory, file)), { code: "ENOENT" }, `${file} left the store`)
    const named = logged.splice(0).map((line) => LoggedSchema.parse(JSON.parse(line))).filter((line) => line.message.includes("quarantine")).map((line) => `${line.fields.kind}/${line.fields.name}`).sort()
    assert.deepEqual(named, quarantined, "the log names each quarantined secret, never its value")
    await assert.rejects(readFile(join(directory, "saved-key", "orphan.json")), { code: "ENOENT" })
    assert.equal((await store(directory, wrappedKey(join(directory, "data-key"), { wrapping: rotationWrapping(chain), safeStorage: NO_SAFE_STORAGE, migrate: true })).read("saved-key", "orphan")), null, "a quarantined secret is asked for again, not locked")
    assert.equal(await child(join(directory, "data-key"), chain), id, "opening again never rotates twice")
    console.log(`Unopenable records${stopAt ? `, killed at ${stopAt}` : ""}: quarantined and named; every other record rotated; the store completes`)
  }

  // A planted temporary name never redirects a write: every replacement goes through a unique, exclusive temporary file.
  // (Windows makes a symbolic link only with a privilege CI doesn't hold.)
  if (process.platform !== "win32") {
    const directory = join(root, "planted", "secrets")
    const chain = join(root, "planted", "keychain")
    const before = await older(directory)
    const decoy = join(root, "planted", "decoy")
    await writeFile(decoy, "untouched")
    await symlink(decoy, join(directory, "data-key.rotation.tmp"))
    await symlink(decoy, join(directory, "saved-key", "a.json.rotation.tmp"))
    const id = await child(join(directory, "data-key"), chain)
    assert.equal(await readFile(decoy, "utf8"), "untouched", "nothing is written through a name another process planted")
    assert.equal((await lstat(join(directory, "data-key"))).isFile(), true)
    assert.equal(await verify(directory, chain, before), id)
    console.log("Planted temporary names: never written through; the key file and records stay regular files")
  }

  // Two independent desktop processes race a rotation under the same kernel-released lock.
  {
    const directory = join(root, "race", "secrets")
    const chain = join(root, "race", "keychain")
    const before = await older(directory)
    const ids = await Promise.all([child(join(directory, "data-key"), chain), child(join(directory, "data-key"), chain)])
    assert.equal(ids[0], ids[1])
    assert.equal(await verify(directory, chain, before), ids[0])
    console.log("Two rotation processes: one new key; all records readable")
  }

  // A live host was handed the v10-era key. Its existing grant and version survive the move.
  {
    const userRoot = join(root, "live-host")
    const directory = join(userRoot, "secrets")
    const before = await older(directory)
    const chain = standInKeychain()
    const safeStorage = standInSafeStorage()
    const hostWrapping = standInWrapping(chain, "helper")
    const host = openHostSecrets({ userRoot, wrapping: hostWrapping, safeStorage, legacy: [] })
    assert.ok(host.secrets instanceof GrantedSecrets)
    const grants = host.secrets
    try {
      await host.handover.offer(before.key)
      const record = await grants.read("saved-key", "a")
      assert.ok(record)
      const version = secretVersion(record)
      await grants.seed()
      const borrower = { thread: "rotation-reader", repository: "/example/repository" }
      const lent = await grants.lend("saved-key", "a", borrower, "rotation test", "same-launch")
      assert.ok("lease" in lent)
      let published: () => void = () => {}
      const publishedKeys = new Promise<void>((resolve) => { published = resolve })
      let release: () => void = () => {}
      const proceed = new Promise<void>((resolve) => { release = resolve })
      const desktop = wrappedKey(dataKeyPath(userRoot), {
        wrapping: standInWrapping(chain, "desktop"), safeStorage, migrate: true,
        async checkpoint(step) { if (step === "keys-published") { published(); await proceed } },
      })
      const rotating = desktop.key(false)
      await publishedKeys
      assert.equal(await host.handover.wanted(), true, "a stale handover asks again during rotation")
      const pending = grants.read("saved-key", "a")
      const writing = grants.write("saved-key", "after", "written-through-old-host")
      release()
      const key = await rotating
      assert.ok(key)
      await host.handover.offer(key)
      assert.equal((await pending)?.value, "a-value", "an in-flight old host read waits for the new handover")
      assert.equal(await grants.version("saved-key", "a"), version, "secretVersion is unchanged")
      const again = await grants.lend("saved-key", "a", borrower, "rotation test", "same-launch")
      assert.ok("lease" in again && again.lease.id === lent.lease.id && again.record.value === "a-value", "an active borrowing lease survives re-sealing")
      await writing
      assert.equal((await store(directory, desktop).read("saved-key", "after"))?.value, "written-through-old-host")
      for (const kind of SECRET_KINDS) await grants.list(kind)
      // An old build's actual parser and attempted read/write fail before touching any record.
      const snapshot = await readFile(join(directory, "saved-key", "a.json"), "utf8")
      const oldKey: SecretKey = { available: async () => true, async key() {
        OlderFileSchema.parse(JSON.parse(await readFile(dataKeyPath(userRoot), "utf8")))
        throw new Error("unreachable")
      } }
      await assert.rejects(store(directory, oldKey).read("saved-key", "a"))
      await assert.rejects(store(directory, oldKey).write("saved-key", "a", "overwrite-attempt"))
      assert.equal(await readFile(join(directory, "saved-key", "a.json"), "utf8"), snapshot)
      assert.equal((await store(directory, desktop).read("saved-key", "a"))?.value, "a-value", "rolling forward restores access")
    } finally { await grants.broker.close() }
    console.log("Live host: refreshed handover; read/write and grant version survive; rollback locked without overwrite")
  }
  console.log("Data-key rotation: every persisted boundary killed with SIGKILL and resumed, process race, stale host, grants, rollback and idempotence passed")
} finally { await rm(root, { recursive: true, force: true }) }

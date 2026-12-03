import assert from "node:assert/strict"
import { createServer, request } from "node:http"
import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { dataKeyPath, openHostSecrets, type SecretKeyHandover } from "@mako/host/base/host-secrets"
import { handOverSecretKey, SecretKeyLink, type DesktopKeys } from "../electron/secret-key-link.ts"
import { keyId, wrappedKey } from "@mako/host/base/data-key"
import { aesSealer, fileSecrets, SecretUnavailable } from "@mako/host/base/secrets"
import { NO_SAFE_STORAGE } from "@mako/host/base/secure-storage"
import { NO_WRAPPING_KEYS } from "@mako/host/base/wrapping-keys"
import { startWebHost } from "@mako/host/transport/server"
import { standInHolder, standInKeychain, standInSafeStorage, standInWrapping, type StandInKeychain } from "./lib/stand-in-keychain.ts"

/**
 * A host under the Helper in Node mode can't reach the keychain; the desktop
 * app, which can, hands it the data key on the host's private socket. Real
 * sockets and a real host transport, with a stand-in keychain.
 */
const root = await mkdtemp(join(tmpdir(), "mako-key-handover-"))
const userRoot = join(root, "user")
const keyPath = dataKeyPath(userRoot)
const socketAt = (name: string) => join(root, `${name}.sock`)

/** The desktop's keys over `chain`, as one desktop process holds them. */
const desktopKeys = (chain: StandInKeychain): DesktopKeys => ({ wrapping: standInWrapping(chain, "desktop"), safeStorage: NO_SAFE_STORAGE })
/** A host that can't reach a keychain: only a handover opens its store. */
const nodeMode = { wrapping: NO_WRAPPING_KEYS, safeStorage: NO_SAFE_STORAGE }

const hosts: { close(): void }[] = []
const links: SecretKeyLink[] = []
async function serve(socket: string, handover?: SecretKeyHandover) {
  const host = await startWebHost(socket, async () => JSON.stringify(null), async () => new Response(""), undefined, undefined, undefined, handover)
  hosts.push(host)
  return host
}
function link(socket: string, keys: DesktopKeys) {
  const made = new SecretKeyLink(() => socket, keyPath, keys)
  links.push(made)
  return made
}
function call(socket: string, method: string, path: string, body?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, method, path }, (response) => {
      let text = ""
      response.setEncoding("utf8").on("data", (chunk: string) => { text += chunk }).on("end", () => resolve({ status: response.statusCode ?? 0, text }))
    })
    req.on("error", reject).end(body)
  })
}
async function until(what: string, done: () => Promise<boolean> | boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`)
    await delay(25)
  }
}
const locked = { name: "SecretLocked", reason: "unavailable" }

try {
  // A fresh store under a Node-mode host: locked until the desktop arrives, then the desktop makes the key.
  const socket = socketAt("host")
  const first = openHostSecrets({ userRoot, ...nodeMode, legacy: [] })
  let host = await serve(socket, first.handover)
  assert.deepEqual(JSON.parse((await call(socket, "GET", "/secret-key")).text), { wanted: true })
  assert.equal(await first.secrets.read("saved-key", "cursor"), null, "a fresh store has nothing to wait for")
  await assert.rejects(first.secrets.write("saved-key", "cursor", "v"), SecretUnavailable, "nothing is written that couldn't be read back")
  const desktop = standInKeychain()
  const desk = link(socket, desktopKeys(desktop))
  assert.equal(await desk.attached(), "handed")
  assert.equal((await stat(keyPath)).mode & 0o777, 0o600, "the desktop made the key, the user's alone")
  assert.deepEqual(JSON.parse(await readFile(keyPath, "utf8")).wraps.map((entry: { holder: string }) => entry.holder), [standInHolder("desktop")], "wrapped under the desktop's own key")
  assert.equal(await first.handover.wanted(), false)
  await first.secrets.write("saved-key", "cursor", "handed-value")
  assert.equal((await first.secrets.read("saved-key", "cursor"))?.value, "handed-value")
  const keychainSide = fileSecrets(join(userRoot, "secrets"), aesSealer(wrappedKey(keyPath, { ...desktopKeys(desktop), migrate: true })))
  assert.equal((await keychainSide.read("saved-key", "cursor"))?.value, "handed-value", "one store, whichever side sealed it")
  assert.equal(await desk.attached(), "not-wanted", "a host holding the key isn't handed it again")
  const madeReads = desktop.reads
  await delay(100)
  assert.deepEqual(host.clients(), [], "the desktop watching for a successor isn't a client keeping the host up")

  // Refused at the socket: another key, a malformed offer, another method.
  const refused = await call(socket, "POST", "/secret-key", JSON.stringify({ key: Buffer.alloc(32, 9).toString("base64") }))
  assert.equal(refused.status, 409)
  assert.match(refused.text, /isn't this store's/)
  for (const body of ["{not json", JSON.stringify({ key: 32 }), JSON.stringify({ key: "AA==", more: 1 }), JSON.stringify({ key: "A".repeat(2048) })])
    assert.equal((await call(socket, "POST", "/secret-key", body)).status, 400, body.slice(0, 40))
  assert.equal((await call(socket, "PUT", "/secret-key", "{}")).status, 405)
  assert.equal((await first.secrets.read("saved-key", "cursor"))?.value, "handed-value", "a refused offer leaves the held key")

  // A successor host with no window attaching: the held request hands it over.
  host.close()
  const successor = openHostSecrets({ userRoot, ...nodeMode, legacy: [] })
  host = await serve(socket, successor.handover)
  await until("the successor is handed its key", async () => !(await successor.handover.wanted()))
  assert.equal((await successor.secrets.read("saved-key", "cursor"))?.value, "handed-value")
  assert.equal(desktop.reads, madeReads, "the desktop's own item is read once per process, not once per handover")

  // A desktop whose keychain is shut, or refuses: one ask per window, never a loop of prompts.
  const lockedSocket = socketAt("locked")
  const waiting = openHostSecrets({ userRoot, ...nodeMode, legacy: [] })
  let lockedHost = await serve(lockedSocket, waiting.handover)
  await assert.rejects(waiting.secrets.read("saved-key", "cursor"), locked, "a record waits for the key, it isn't broken")
  const shut = standInKeychain()
  shut.open = false
  assert.equal(await handOverSecretKey(lockedSocket, keyPath, desktopKeys(shut)), "unavailable")
  const refusing = standInKeychain()
  const denied = link(lockedSocket, desktopKeys(refusing))
  assert.equal(await denied.attached(), "failed")
  assert.equal(refusing.reads, 1, "another Mac's keychain holds no key that opens it")
  lockedHost.close()
  lockedHost = await serve(lockedSocket, waiting.handover)
  await delay(1_200)
  assert.equal(refusing.reads, 1, "after a refusal the keychain isn't asked again before the next window")
  assert.equal(await denied.attached(), "failed")
  await delay(300)
  assert.equal(refusing.reads, 2, "one ask for that window")
  assert.equal(await waiting.handover.wanted(), true)

  // A keychain prompt nobody answers doesn't hold the window; the handover carries on behind it.
  let answer!: () => void
  const slow = standInKeychain(Object.fromEntries(desktop.items))
  slow.gate = new Promise((resolve) => { answer = resolve })
  const prompt = link(lockedSocket, desktopKeys(slow))
  assert.equal(await prompt.attached(50), "pending")
  answer()
  await until("the slow keychain's handover lands", async () => !(await waiting.handover.wanted()))
  assert.equal((await waiting.secrets.read("saved-key", "cursor"))?.value, "handed-value")

  // A host with no handover, or one older than it: nothing to hand over, and no request loop.
  const plainSocket = socketAt("plain")
  await serve(plainSocket)
  assert.equal((await call(plainSocket, "GET", "/secret-key")).status, 404)
  assert.equal(await handOverSecretKey(plainSocket, keyPath, desktopKeys(desktop)), "not-wanted")
  const olderSocket = socketAt("older")
  let asked = 0
  const older = createServer((req, response) => {
    if (req.url?.startsWith("/secret-key")) asked++
    response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => older.listen(olderSocket, resolve))
  hosts.push({ close: () => older.close() })
  assert.equal(await link(olderSocket, desktopKeys(desktop)).attached(), "not-wanted")
  await delay(500)
  assert.ok(asked <= 2, `an older host is asked once, then once more by the watch (${asked})`)

  // On update: the desktop finds the key an older build wrapped with safeStorage, moves it to AES-256-GCM, and hands it over.
  const olderRoot = join(root, "older")
  const olderKey = randomBytes(32)
  const olderSafeStorage = standInSafeStorage()
  await mkdir(join(olderRoot, "secrets"), { recursive: true })
  await writeFile(dataKeyPath(olderRoot), JSON.stringify({ format: 1, id: keyId(olderKey), wrapped: olderSafeStorage.seal(olderKey.toString("base64")).toString("base64") }))
  await fileSecrets(join(olderRoot, "secrets"), aesSealer({ available: async () => true, key: async () => olderKey })).write("saved-key", "cursor", "from-an-older-build")
  const updatedSocket = socketAt("updated")
  const updated = openHostSecrets({ userRoot: olderRoot, ...nodeMode, legacy: [] })
  await serve(updatedSocket, updated.handover)
  const updatedChain = standInKeychain()
  const updatedDesktop = new SecretKeyLink(() => updatedSocket, dataKeyPath(olderRoot), { wrapping: standInWrapping(updatedChain, "desktop"), safeStorage: olderSafeStorage })
  links.push(updatedDesktop)
  assert.equal(await updatedDesktop.attached(), "handed")
  assert.equal((await updated.secrets.read("saved-key", "cursor"))?.value, "from-an-older-build", "every secret reads after the move")
  const moved = JSON.parse(await readFile(dataKeyPath(olderRoot), "utf8"))
  assert.equal(moved.format, 2, "the desktop moved the store as it opened it")
  assert.notEqual(moved.id, keyId(olderKey), "the desktop rotated the data key")
  assert.equal("wrapped" in moved, false, "no safeStorage copy is left")

  console.log("Secret key handover: a Node-mode host is locked until the desktop hands its key over the private socket; a fresh store's key made by the desktop; an older store moved by the desktop as it hands the key over; wrong or malformed offers refused; successors handed the key with no window; keychain hosts never offered it; one keychain ask per window after a refusal; an unanswered prompt doesn't hold the window; older hosts left alone")
} finally {
  for (const made of links) made.dispose()
  for (const host of hosts) host.close()
  await rm(root, { recursive: true, force: true })
}

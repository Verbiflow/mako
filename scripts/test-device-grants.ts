import type { HostLogFields } from "@mako/host/base/host-log"
import { declareDevicePermissions, declareMachineThreadsChoice } from "@mako/host/usage/device-permissions"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { UnlistedProjectSigner } from "@mako/host/base/project-clone"
import { DesktopProjectRequestSchema, desktopGitSigned } from "@mako/protocol/desktop-git"
import { DeviceOperations } from "@mako/host/control/device-operations"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID, webcrypto } from "node:crypto"
import {
  DEVICE_TRUST_GRANTS_PATH, DEVICE_TRUST_KEYS_PATH, DEVICE_TRUST_OBJECT_BYTES, DEVICE_TRUST_PAIRINGS_PATH, DEVICE_TRUST_REVOKES_PATH, KeyEntrySchema, GrantSchema,
  HybridSigSchema, PairingAnswerSchema, PairingRevealSchema, PairingStartSchema, RevokeSchema, RUNNER_CERT_MOST_MS, THREAD_GRANT_MOST_MS,
  carriedAuth, grantSigned, keyEntryHash, mlDsaHalf, newKeyPair, newMlDsaPkcs8, possessionProven, readKeyList, revokeSigned, sealed, signGrant, signKeyEntry,
  signRevoke, signRunnerCert, softwareSigner, toBase64Url, verifyMlDsa, verifySignature,
  type CarriedAuth, type DeviceTrust, type Grant, type KeyEntry, type Pairing, type PlatformKey, type Revoke, type TrustPostAnswer,
} from "@mako/protocol/device-trust"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { DeviceAccess } from "@mako/host/control/device-access"
import { DeviceKeys, deviceKeyHelper } from "@mako/host/control/device-key"
import { DeviceTrustHost, type TrustAccount } from "@mako/host/control/device-trust"
import { MachineRunner } from "@mako/host/control/machine-runner"
import { RemoteControlHost, type RemoteCaller, type RemoteSessions } from "@mako/host/control/remote-control"
import { remoteCallDigest } from "@mako/host/control/remote-call-digest"
import { agentCallTrust } from "@mako/host/control/device-trust-open"
import { agentCallDigest, agentCallParts, withAuth } from "@mako/host/contracts/agent-call-trust"
import type { Json } from "@mako/protocol"

/**
 * Device grants end to end in one process (`@mako/protocol/device-trust`): two devices on one account, each a
 * `DeviceTrustHost` with its own key, the account a stand-in that keeps their list, grants, revocations and pairings as
 * the cloud does, and a cloud machine's `MachineRunner` reaching a stand-in gateway for its certificate and grants.
 * A cloud Thread's calls on the Mac run under a grant its person gave there, and are refused expired, revoked, for
 * another Thread, replayed, or not allowed; observe lets them run and writes down why enforce wouldn't; the second
 * device joins the person's list with a six-digit code, its Thread calls the Mac under its own runner, and it revokes
 * the Mac's grant from where it is.
 *
 * Keys are hybrid (ECDSA P-256 and ML-DSA-65). The Mac starts as a device from before hybrid keys: its P-256 key in a
 * file as those builds wrote it, the list it started, a grant it gave. A cloud from before hybrid keys refuses its
 * rotation, and it signs on with P-256; once the cloud takes it, it rotates on the list, its grant is given again
 * under the new key, and a call still carrying the old one is served. Another account's device stops between posting
 * its rotation and keeping its key, and its next start goes on with the same key. The cloud signs hybrid runner
 * certificates with a hybrid platform key, and a P-256 one beside them for older devices, which the Mac, pinning the
 * hybrid key, refuses.
 */

const root = mkdtempSync(join(tmpdir(), "mako-device-grants-"))
const servers: Server[] = []
const operations: DeviceOperations[] = []
const ENV = "https://cloud.example"
const ACCOUNT = "acct-proof"
let clock = Date.parse("2026-12-02T12:00:00Z")
const now = () => clock

/** The account, as the cloud keeps device trust: each object checked, and each change said to every device. */
class Account {
  keys: KeyEntry[] = []
  grants: Grant[] = []
  revokes: Revoke[] = []
  pairings: Pairing[] = []
  revision = 0
  readonly devices = new Map<string, { name: string; trust?: DeviceTrustHost }>()

  read(): DeviceTrust {
    return structuredClone({ keys: this.keys, grants: this.grants, revokes: this.revokes, pairings: this.pairings.filter((each) => each.expires > clock), revision: this.revision })
  }

  #changed(): TrustPostAnswer {
    this.revision += 1
    for (const device of this.devices.values()) device.trust?.heard(this.revision)
    return { ok: true, revision: this.revision }
  }

  /** A cloud from before hybrid keys: its strict schemas refuse any object that carries one. */
  beforeHybrid = false

  async post(poster: string, path: string, body: JsonValue, method: "POST" | "DELETE"): Promise<TrustPostAnswer> {
    const live = await readKeyList(this.keys, { env: ENV, account: ACCOUNT })
    const keys = live.ok ? live.live : new Map()
    // The account's limit on one posted object (`TRUST_BODY_BYTES` in the gateway).
    assert.ok(JSON.stringify(body).length <= DEVICE_TRUST_OBJECT_BYTES, `${path}: ${JSON.stringify(body).length} bytes`)
    if (this.beforeHybrid && JSON.stringify(body).includes("mldsa")) return { ok: false, why: "That isn't a list entry." }
    if (path === DEVICE_TRUST_KEYS_PATH) {
      const entry = KeyEntrySchema.parse(body)
      const read = await readKeyList([...this.keys, entry], { env: ENV, account: ACCOUNT })
      if (!read.ok) return { ok: false, why: read.why }
      this.keys.push(entry)
      this.pairings = this.pairings.filter((pairing) => pairing.key.id !== entry.key.id)
      return this.#changed()
    }
    if (path === DEVICE_TRUST_GRANTS_PATH) {
      const grant = GrantSchema.parse(body)
      const key = keys.get(grant.key)
      if (grant.device !== poster || key?.device !== poster) return { ok: false, why: "not this device's key" }
      if (!(await grantSigned(grant, { env: ENV, account: ACCOUNT, device: poster, key }))) return { ok: false, why: "That grant isn't signed by this device's key." }
      this.grants.push(grant)
      return this.#changed()
    }
    if (path === DEVICE_TRUST_REVOKES_PATH) {
      const revoke = RevokeSchema.parse(body)
      if (keys.get(revoke.by)?.device !== poster) return { ok: false, why: "not on the list" }
      if (!(await revokeSigned(revoke, { env: ENV, account: ACCOUNT, live: keys }))) return { ok: false, why: "That revocation isn't signed by a key on the list." }
      this.revokes.push(revoke)
      return this.#changed()
    }
    if (path === DEVICE_TRUST_PAIRINGS_PATH) {
      const start = PairingStartSchema.parse(body)
      if (!(await possessionProven(ENV, ACCOUNT, start.key, start.proof))) return { ok: false, why: "That key's holder didn't sign for it." }
      this.pairings.push({ ...start, at: clock, expires: clock + 300_000 })
      return this.#changed()
    }
    const [, id, step] = path.slice(DEVICE_TRUST_PAIRINGS_PATH.length).split("/")
    const pairing = this.pairings.find((each) => each.id === id)
    if (!pairing) return { ok: false, why: "no such pairing" }
    if (method === "DELETE") {
      this.pairings = this.pairings.filter((each) => each !== pairing)
      return this.#changed()
    }
    if (step === "answer") pairing.answer = PairingAnswerSchema.parse(body)
    if (step === "reveal") pairing.reveal = PairingRevealSchema.parse(body)
    return this.#changed()
  }

  link(device: string): TrustAccount {
    return {
      facts: async () => ({ env: ENV, account: ACCOUNT, device, name: this.devices.get(device)!.name }),
      read: async () => this.read(),
      post: (path, body, method = "POST") => this.post(device, path, body, method),
      devices: async () => [...this.devices].map(([id, each]) => ({ id, name: each.name })),
    }
  }
}

const account = new Account()
/** The cloud's P-256 platform key from before, and its hybrid one: the Mac pins both, so only a hybrid certificate is taken. */
const platform = await softwareSigner(await newKeyPair())
const hybridPlatform = await softwareSigner(await newKeyPair(), await mlDsaHalf(await newMlDsaPkcs8()))
const pins: PlatformKey[] = [{ spki: platform.spki }, { spki: hybridPlatform.spki, mldsa: { spki: hybridPlatform.mldsa!.spki } }]
const prompts: string[] = []
let promptAnswer: "thread" | "apex" | "deny" | undefined = "thread"
const logged: string[] = []
/** Each device's log lines with their fields, for the lines a call's trace is read from. */
const traced: Array<{ id: string; message: string } & HostLogFields> = []

/** A device key as a build from before hybrid keys kept it: P-256 alone, in a file of its own. */
async function legacyKey(folder: string, device: string) {
  const pair = await newKeyPair(true)
  const spki = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey("spki", pair.publicKey)))
  const pkcs8 = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey)))
  mkdirSync(join(folder, "devices"), { recursive: true })
  writeFileSync(join(folder, "devices", `key-${device}.json`), `${JSON.stringify({ posture: "file", spki, pkcs8 })}\n`)
  return softwareSigner(pair)
}

function device(id: string, name: string, on = account, pinned: readonly PlatformKey[] = pins) {
  const folder = join(root, id)
  const access = new DeviceAccess(folder)
  const trust = new DeviceTrustHost({
    userRoot: folder,
    keys: new DeviceKeys({ userRoot: folder }),
    account: on.link(id),
    platform: () => pinned,
    log: (message, fields) => {
      logged.push(`${id}: ${message}`)
      traced.push({ ...fields, id, message })
    },
    mode: () => access.protection(),
    setMode: async (mode) => void await access.setProtection(mode),
    actsAlways: () => access.actsAlways(),
    setActAlways: async (on) => void await access.setActAlways(on),
    prompt: async (prompt) => {
      prompts.push(`${prompt.label}:${prompt.apex ?? ""}`)
      return promptAnswer
    },
    now,
  })
  on.devices.set(id, { name, trust })
  const ran: string[] = []
  const sessions: RemoteSessions = {
    start: async () => undefined,
    running: () => true,
    observe: async (_binding, command, _signal, check) => {
      await check()
      return { action: String(command.action) }
    },
    call: async (_binding, command) => {
      ran.push(String(command.action))
      return { ok: true }
    },
    stop: async () => undefined,
  }
  const store = new DeviceOperations(join(folder, "operations.sqlite"))
  operations.push(store)
  const host = new RemoteControlHost(sessions, () => name, { access, trust, operations: store })
  return { id, name, access, trust, host, ran }
}

/**
 * The stand-in gateway a cloud machine reaches for its runner's certificate and its Thread's grants: a hybrid
 * certificate on a hybrid runner, and a P-256 one on its P-256 half beside it (`legacy`). `beforeHybrid`, a gateway from
 * before hybrid runners: its strict ask refuses the ML-DSA half (400), and it certifies the P-256 half alone.
 */
async function gateway(thread: string, apex?: string, beforeHybrid = false, on = account): Promise<string> {
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      void (async () => {
        if (request.url?.endsWith("/runner-cert")) {
          const ask = RunnerAsk.safeParse(JSON.parse(body))
          if (!ask.success || (beforeHybrid && ask.data.mldsa)) {
            response.statusCode = 400
            response.end()
            return
          }
          const { runner, mldsa } = ask.data
          const facts = { env: ENV, account: ACCOUNT, runner, thread, ...(apex && { apex }), machine: "m-1", at: clock, expires: clock + RUNNER_CERT_MOST_MS }
          const legacy = await signRunnerCert({ ...facts, issuer: { kind: "platform", key: platform.id } }, platform)
          if (!mldsa) {
            response.end(JSON.stringify({ cert: legacy }))
            return
          }
          const cert = await signRunnerCert({ ...facts, runnerMldsa: mldsa, issuer: { kind: "platform", key: hybridPlatform.id } }, hybridPlatform)
          response.end(JSON.stringify({ cert, legacy }))
          return
        }
        if (request.url?.endsWith("/devices/grants")) {
          const revoked = new Set(on.revokes.map((each) => each.grant))
          response.end(JSON.stringify({ grants: on.grants.filter((grant) => !revoked.has(grant.id) && grant.expires > clock && (grant.scope.kind === "thread" ? grant.scope.thread === thread : grant.scope.apex === apex)) }))
          return
        }
        response.statusCode = 404
        response.end()
      })()
    })
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return `http://127.0.0.1:${Listening.parse(server.address()).port}`
}

let finRunner: MachineRunner | undefined
/** The Mac's grant to the cloud Thread `t-cloud`. */
const cloudGrant = () => account.grants.find((grant) => grant.scope.kind === "thread" && grant.scope.thread === "t-cloud")!
/** Lets what a runner reads behind its calls arrive. */
const settle = () => new Promise((done) => setTimeout(done, 100))
const RunnerAsk = z.object({ runner: z.string(), mldsa: z.string().optional() }).strict()
const Listening = z.object({ port: z.number() })
const caller: RemoteCaller = { thread: "journal-cloud", label: "Fix the flaky test", tier: "full" }

/** A cloud machine's call on `target`, signed by its runner as `machineDeviceReach` signs it; `auth`, what the device checks of it. */
async function cloudCall(runner: MachineRunner, target: ReturnType<typeof device>, command: JsonObject, via = "cloud:t-cloud") {
  const carried = await runner.authorize(target.id, { action: String(command.action), digest: await remoteCallDigest(caller, command) })
  return { carried, auth: carried && carriedAuth(carried, pins), run: () => target.host.run(via, { ...caller, ...carried }, command, AbortSignal.timeout(10_000)) }
}

/** A call's auth with one part changed, carried where its version goes. */
function carriedWith(carried: CarriedAuth | undefined, change: Partial<NonNullable<CarriedAuth["hybrid"]>>): CarriedAuth {
  const auth = carriedAuth(carried ?? {}, pins)!
  return auth.v === 2 ? { hybrid: { ...auth, ...change } } : { auth: { ...auth, ...change } }
}

try {
  // ── A Mac from before hybrid keys: its P-256 key in a file, the list it started with it, a grant it gave.
  const macFolder = join(root, "mac")
  const macKeyFile = join(macFolder, "devices", "key-mac.json")
  const asideFile = join(macFolder, "devices", "key-mac.next.json")
  const oldMac = await legacyKey(macFolder, "mac")
  account.keys.push(await signKeyEntry({ env: ENV, account: ACCOUNT, seq: 0, prev: "", op: "genesis", key: { id: oldMac.id, spki: oldMac.spki, device: "mac", name: "Studio Mac", posture: "file" }, at: clock }, oldMac))
  const oldGrant = await signGrant({ id: randomUUID(), env: ENV, account: ACCOUNT, device: "mac", scope: { kind: "thread", thread: "t-before", label: "Before hybrid keys" }, caps: ["run", "files", "ports", "computer"], at: clock, expires: clock + THREAD_GRANT_MOST_MS }, oldMac)
  assert.equal(oldGrant.v, 1)
  account.grants.push(oldGrant)
  writeFileSync(join(macFolder, "devices", "trust.json"), JSON.stringify({ issued: [oldGrant] }))
  const mac = device("mac", "Studio Mac")
  const linux = device("linux", "Build box")

  // ── A cloud from before hybrid keys refuses the rotation: the Mac signs on with its P-256 key, the new one kept aside.
  account.beforeHybrid = true
  await mac.trust.refresh()
  assert.equal(account.keys.length, 1, "no rotation taken")
  assert.equal((await mac.trust.view()).key?.id, oldMac.id, "still its P-256 key")
  assert.ok(existsSync(asideFile), "the new key kept aside")
  assert.ok(logged.some((line) => line.includes("didn't take this device's hybrid key")))
  const aside = z.object({ spki: z.string() }).parse(JSON.parse(readFileSync(asideFile, "utf8"))).spki

  // ── An hour on, the cloud takes it: rotated on the list by its old key, the same new key, its grant given again.
  account.beforeHybrid = false
  clock += 3_600_000
  await mac.trust.refresh()
  assert.equal(account.keys.length, 2, "rotated")
  const rotation = account.keys[1]!
  assert.equal(rotation.op, "rotate")
  assert.equal(rotation.v, 2)
  assert.equal(rotation.by, oldMac.id, "signed by the old key")
  assert.equal(HybridSigSchema.safeParse(rotation.sig).success, false, "its old key's P-256 signature alone")
  assert.ok(rotation.key.mldsa && HybridSigSchema.safeParse(rotation.proof).success, "proven by both halves of the new key")
  assert.equal(rotation.key.spki, aside, "the key kept aside")
  assert.equal((await mac.trust.view()).key?.id, rotation.key.id)
  assert.equal((await mac.trust.view()).key?.listed, true)
  assert.ok(z.object({ mldsa: z.object({ spki: z.string() }) }).safeParse(JSON.parse(readFileSync(macKeyFile, "utf8"))).success, "kept as its key")
  assert.equal(existsSync(asideFile), false)
  const renewed = account.grants.find((grant) => grant.renews === oldGrant.id)
  assert.ok(renewed && renewed.v === 2 && renewed.key === rotation.key.id && renewed.expires === oldGrant.expires, "the grant given again under the new key")
  assert.ok(account.revokes.some((revoke) => revoke.grant === oldGrant.id), "the old one revoked")
  assert.deepEqual((await mac.trust.view()).refused, [], "as the device's own word: its Thread isn't refused for it")
  const read = await readKeyList(account.keys, { env: ENV, account: ACCOUNT })
  assert.ok(read.ok && !read.live.has(oldMac.id) && read.live.has(rotation.key.id))

  // ── The second device isn't on the list until it pairs; its key is hybrid from the start.
  await linux.trust.refresh()
  const selection = { device: linux.id, account: ACCOUNT, repository: "acme/shop", githubId: "1001" }
  assert.equal(await linux.trust.desktopGit(selection), undefined, "an unpaired desktop cannot sign a Git read")
  const entries = account.keys.length
  let verified = false
  const proof = { verified: false, current: () => true, eligible: () => verified }
  const waiting = await linux.trust.desktopGit(selection, proof).catch((error: Error) => error)
  assert.ok(waiting instanceof UnlistedProjectSigner)
  assert.equal(waiting.githubId, selection.githubId)
  assert.equal(waiting.eligible(), false)
  const legacy = await linux.trust.desktopGit(selection, { ...proof, verified: undefined }).catch((error: Error) => error)
  assert.ok(legacy instanceof UnlistedProjectSigner && !legacy.eligible())
  verified = true
  assert.equal(waiting.eligible(), true, "a fresh verification can wake the stopped preflight")
  const approved = { ...proof, verified: true }
  assert.equal(await linux.trust.desktopGit({ ...selection, account: "other" }, approved), undefined)
  assert.equal(await linux.trust.desktopGit({ ...selection, device: mac.id }, approved), undefined)
  assert.equal(await linux.trust.desktopGit(selection, { ...approved, current: () => false }), undefined)
  const request = DesktopProjectRequestSchema.parse(await linux.trust.desktopGit(selection, approved))
  assert.ok(await desktopGitSigned(request.grant, request.key))
  assert.ok(!await desktopGitSigned({ ...request.grant, repository: "acme/sibling" }, request.key))
  assert.equal(account.keys.length, entries)
  assert.equal(await linux.trust.desktopGit(selection), undefined, "even a verified project cannot authorize a move")
  verified = false
  assert.equal(waiting.eligible(), false)
  assert.equal((await linux.trust.view()).key?.listed, false)
  assert.ok(z.object({ mldsa: z.object({ spki: z.string() }) }).safeParse(JSON.parse(readFileSync(join(root, "linux", "devices", "key-linux.json"), "utf8"))).success)

  // ── Observe (the default): a call without a grant runs, and the audit says why enforce would have refused it.
  {
    // It ran: what it answered (the job itself is unknown here) is the device's own, not a refusal.
    const answered = await mac.host.run("cloud:t-cloud", caller, { action: "exec-stop", job: "none" }, AbortSignal.timeout(5_000)).then(() => "ran", (error: Error) => error.message)
    assert.doesNotMatch(answered, /refused it/)
    const recent = await mac.access.recent(5)
    assert.equal(recent[0]?.trust, "would-refuse")
    assert.equal(recent[0]?.refusal, "auth-missing")
  }

  // ── Enforce: the first call asks the person; "Allow for this Thread" grants it, and it runs.
  await mac.access.setProtection("enforce")
  const url = await gateway("t-cloud", "apex-release")
  const machine = new MachineRunner(() => ({ gatewayUrl: url, machine: "m-1", credential: "mmc_test" }), fetch, now)
  {
    const first = await cloudCall(machine, mac, { action: "observe" })
    assert.equal(first.auth?.grant, undefined, "no grant yet")
    assert.equal(first.carried?.hybrid?.v, 2, "a hybrid certificate on a hybrid runner")
    assert.equal(first.carried?.auth?.v, 1, "and a P-256 one beside it, for devices from before")
    assert.deepEqual(await first.run(), { ok: true })
    assert.deepEqual(prompts, ["Fix the flaky test:apex-release"], "asked once, with the Apex it runs under")
    assert.ok(cloudGrant(), "the grant reached the account")
    assert.equal(cloudGrant().v, 2, "signed by both halves of the Mac's key")
    const entry = (await mac.access.recent(1))[0]
    assert.equal(entry?.trust, "issued")
    assert.equal(entry?.grant, cloudGrant().id, "the audit names the grant")
  }

  // ── Enforce, below full access: the person answers the call itself, with no grant asked for or made; a request
  // that doesn't check out is refused before anyone is asked.
  {
    const below: RemoteCaller = { thread: "journal-below", label: "Seed the shop", tier: "ask" }
    const belowUrl = await gateway("t-below")
    const belowRunner = new MachineRunner(() => ({ gatewayUrl: belowUrl, machine: "m-below", credential: "mmc_test" }), fetch, now)
    const command = { action: "exec", cmd: "true", reason: "Check the shop's tools are installed", waitMs: 0 }
    const carried = await belowRunner.authorize(mac.id, { action: "exec", digest: await remoteCallDigest(below, command) })
    const asked = prompts.length
    const grants = account.grants.length
    const running = mac.host.run("cloud:t-below", { ...below, ...carried }, command, AbortSignal.timeout(10_000))
    let ask: Awaited<ReturnType<typeof mac.trust.view>>["asks"][number] | undefined
    while (!(ask = (await mac.trust.view()).asks.find((each) => each.call))) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(ask.call, { action: "exec", what: "true", reason: "Check the shop's tools are installed" })
    await mac.trust.act({ kind: "answer", ask: ask.id, answer: "once" })
    await running
    assert.equal(prompts.length, asked, "no grant was asked for")
    assert.equal(account.grants.length, grants, "and none was made")
    const entry = (await mac.access.recent(1))[0]
    assert.equal(entry?.trust, "per-call")
    assert.equal(entry?.approval, "once")
    // Signed for another call: refused for that, and nobody is asked.
    await assert.rejects(mac.host.run("cloud:t-below", { ...below, ...carried }, { ...command, cmd: "echo another call" }, AbortSignal.timeout(5_000)), /refused it \(request-/)
    assert.equal((await mac.trust.view()).asks.filter((each) => each.call).length, 0)
  }

  // ── Allowed: the next call is served by the Mac's own record of the grant while the machine reads its grants again
  // behind it, and the one after carries the grant; nobody is asked again.
  clock += 5_000
  {
    await (await cloudCall(machine, mac, { action: "observe" })).run()
    assert.equal((await mac.access.recent(1))[0]?.trust, "granted")
    await settle()
    const call = await cloudCall(machine, mac, { action: "exec-stop", job: "j" })
    assert.equal(call.auth?.grant?.id, cloudGrant().id, "the runner carries the grant")
    await call.run().catch(() => undefined)
    assert.equal((await mac.access.recent(1))[0]?.trust, "granted")
    assert.equal(prompts.length, 1)
  }

  // Both the ticket and the enclosed command are signed. A second delivery needs a fresh signature.
  const ticket = { id: "a".repeat(43), device: mac.id, expires: Date.now() + 60_000, key: "b".repeat(43) }
  const observer = { action: "device-call", command: { action: "targets", kind: "apps" }, ticket: { device: mac.id, expires: ticket.expires, id: "c".repeat(43) } }
  {
    const call = await cloudCall(machine, mac, observer)
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, ...call.carried }, { ...observer, command: { action: "status" } }, AbortSignal.timeout(5_000)), /request-mismatch/)
    assert.deepEqual(await call.run(), { action: "targets" })
    await assert.rejects(call.run(), /request-replayed/)
  }
  const ticketed = { action: "device-call", command: { action: "page", name: "test" }, ticket }
  {
    const before = mac.ran.length
    const call = await cloudCall(machine, mac, ticketed)
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, ...call.carried }, { ...ticketed, ticket: { ...ticket, expires: ticket.expires + 1 } }, AbortSignal.timeout(5_000)), /request-mismatch/)
    await call.run()
    await assert.rejects(call.run(), /request-replayed/)
    await assert.rejects((await cloudCall(machine, mac, ticketed)).run(), /already answered/)
    assert.equal(mac.ran.length, before + 1)
  }

  // ── Replayed: the same signed request again is refused before anything runs.
  {
    const command = { action: "observe" }
    const call = await cloudCall(machine, mac, command)
    await call.run()
    const before = mac.ran.length
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, ...call.carried }, command, AbortSignal.timeout(5_000)), /request-replayed/)
    assert.equal(mac.ran.length, before, "nothing ran")
  }

  // ── Tampered: a request signed for one command doesn't carry another.
  {
    const call = await cloudCall(machine, mac, { action: "observe" })
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, ...call.carried }, { action: "exec", cmd: "rm -rf ~" }, AbortSignal.timeout(5_000)), /request-mismatch/)
  }

  // ── Downgraded: the call's hybrid auth taken off, its P-256 one left, which the Mac, pinning a hybrid key, refuses.
  {
    // With the Mac's hybrid grant, the call's P-256 auth carries none (it stays v1), for a device pinning P-256 alone;
    // the Mac, pinning a hybrid key, refuses it alone, and with both taken off there's nothing to check.
    const granted = await cloudCall(machine, mac, { action: "observe" })
    assert.deepEqual(Object.keys(granted.carried ?? {}).sort(), ["auth", "hybrid"])
    assert.equal(granted.carried?.auth?.v, 1)
    assert.equal(granted.carried?.auth?.grant, undefined)
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, auth: granted.carried!.auth! }, { action: "observe" }, AbortSignal.timeout(5_000)), /runner-cert-invalid/)
    await assert.rejects(mac.host.run("cloud:t-cloud", caller, { action: "observe" }, AbortSignal.timeout(5_000)), /auth-missing/)
    // Without a grant, a P-256 auth goes beside it for devices from before; alone, the Mac refuses it.
    const noneUrl = await gateway("t-none")
    const call = await cloudCall(new MachineRunner(() => ({ gatewayUrl: noneUrl, machine: "m-6", credential: "mmc_test" }), fetch, now), mac, { action: "observe" }, "cloud:t-none")
    assert.deepEqual(Object.keys(call.carried ?? {}).sort(), ["auth", "hybrid"])
    await assert.rejects(mac.host.run("cloud:t-none", { ...caller, auth: call.carried!.auth! }, { action: "observe" }, AbortSignal.timeout(5_000)), /runner-cert-invalid/)
    // A cloud from before hybrid runners certifies the P-256 half alone, after refusing the ask with the ML-DSA half.
    const oldUrl = await gateway("t-cloud", "apex-release", true)
    const before = new MachineRunner(() => ({ gatewayUrl: oldUrl, machine: "m-1", credential: "mmc_test" }), fetch, now)
    const old = await cloudCall(before, mac, { action: "observe" })
    assert.equal(old.auth?.cert.v, 1, "a P-256 certificate")
    assert.equal(old.auth?.cert.runnerMldsa, undefined, "on the runner's P-256 half")
    assert.equal(HybridSigSchema.safeParse(old.auth?.sig).success, false, "the request signed by that half alone")
    await assert.rejects(old.run(), /runner-cert-invalid/)
  }

  // ── The grant the Mac gave before its key was hybrid: a call still carrying it is served by the one given again.
  {
    const beforeUrl = await gateway("t-before")
    const runner = new MachineRunner(() => ({ gatewayUrl: beforeUrl, machine: "m-5", credential: "mmc_test" }), fetch, now)
    const call = await cloudCall(runner, mac, { action: "observe" }, "cloud:t-before")
    assert.equal(call.auth?.grant?.id, renewed.id, "the machine reads the one given again")
    await call.run()
    assert.equal((await mac.access.recent(1))[0]?.trust, "granted")
    const stale = await cloudCall(runner, mac, { action: "observe" }, "cloud:t-before")
    const asked = prompts.length
    assert.deepEqual(await mac.host.run("cloud:t-before", { ...caller, ...carriedWith(stale.carried, { grant: oldGrant }) }, { action: "observe" }, AbortSignal.timeout(5_000)), { ok: true })
    assert.equal((await mac.access.recent(1))[0]?.grant, renewed.id, "served by the Mac's record of the new grant")
    assert.equal(prompts.length, asked, "nobody asked")
  }

  // ── Wrong scope: another cloud Thread with no grant of its own is asked about, and refused when the person says no.
  {
    const other = new MachineRunner(() => ({ gatewayUrl: url, machine: "m-2", credential: "mmc_test" }), fetch, now)
    const otherUrl = await gateway("t-other")
    const elsewhere = new MachineRunner(() => ({ gatewayUrl: otherUrl, machine: "m-2", credential: "mmc_test" }), fetch, now)
    void other
    promptAnswer = "deny"
    const call = await cloudCall(elsewhere, mac, { action: "observe" }, "cloud:t-other")
    // It carries no grant: the Mac's grant is for t-cloud, and the account gives t-other none.
    assert.equal(call.auth?.grant, undefined)
    await assert.rejects(call.run(), /denied/)
    // A grant for another Thread, carried anyway, is refused for its scope.
    const stolen = await (async () => {
      const auth = await elsewhere.authorize(mac.id, { action: "observe", digest: await remoteCallDigest(caller, { action: "observe" }) })
      return carriedWith(auth, { grant: cloudGrant() })
    })()
    await assert.rejects(mac.host.run("cloud:t-other", { ...caller, ...stolen }, { action: "observe" }, AbortSignal.timeout(5_000)), /scope-mismatch/)
    // Said no once, it isn't asked again for a day.
    const asked = prompts.length
    await assert.rejects((await cloudCall(elsewhere, mac, { action: "observe" }, "cloud:t-other")).run(), /denied/)
    assert.equal(prompts.length, asked)
    promptAnswer = "thread"
  }

  // Settings acts for the person, without borrowing a Thread grant. Exercise both hosts' real method tables.
  const writes: string[] = []
  const settings = ({ id, trust }: typeof mac) => {
    const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    declareDevicePermissions(methods, {
      deviceId: async () => id,
      setDeviceApiRuns: async (device, accept) => {
        assert.equal(device, id)
        writes.push(`${id}:api:${accept}`)
        return { accept }
      },
    }, () => trust, async (on) => {
      writes.push(`${id}:threads:${on}`)
      return { on, byDefault: false }
    })
    return methods
  }
  const sender = settings(linux)
  const receiver = settings(mac)
  const remote = "gateway:desktop:linux"
  let sent: readonly Json[] = []
  declareMachineThreadsChoice(sender, () => async (device, channel, args) => {
    assert.equal(device, mac.id)
    sent = args
    return decodeRuntimeValue(await receiver.invoke(channel, [...args], remote))
  })
  const toggle = () => sender.invoke("mako:device-threads-set", [mac.id, true])
  await sender.invoke("mako:device-api-runs-set", [linux.id, true])
  await sender.invoke("mako:device-threads-set", [linux.id, false])
  assert.deepEqual(writes.splice(0), ["linux:api:true", "linux:threads:false"])
  for (const method of ["mako:device-api-runs-set", "mako:device-threads-set"])
    await assert.rejects(receiver.invoke(method, [mac.id, true], remote), /own windows/)

  const desktopCaller: RemoteCaller = { thread: "desktop-check", label: "Read the project", tier: "full" }
  const readCommand = { action: "observe" }
  const signedRead = async () => ({
    ...desktopCaller,
    ...await linux.trust.callerAuth(mac.id, { thread: desktopCaller.thread, action: "observe", digest: await remoteCallDigest(desktopCaller, readCommand) }),
  })
  const fromDesktop = (who: RemoteCaller, via = "desktop:linux") =>
    mac.host.run(via, who, readCommand, AbortSignal.timeout(5_000))
  const before = [mac.ran.length, prompts.length]
  for (const mode of ["off", "observe", "enforce"] as const) {
    await mac.access.setProtection(mode)
    await assert.rejects(toggle(), /device list|Trusted devices/)
    assert.deepEqual(writes, [])
    await assert.rejects(fromDesktop(desktopCaller), /auth-missing/)
    await assert.rejects(fromDesktop(await signedRead()), /caller-key-unknown/)
  }
  assert.deepEqual([mac.ran.length, prompts.length], before, "an unpaired computer cannot operate or ask for a grant")

  // ── The second device joins with a six-digit code shown on it and typed on the Mac.
  {
    const started = await linux.trust.act({ kind: "pair-start" })
    assert.equal(started.error, undefined)
    const pairing = (await mac.trust.view()).pairings.find((each) => each.role === "trusted")
    assert.ok(pairing, "the Mac sees it asking")
    assert.equal((await mac.trust.act({ kind: "pair-answer", pairing: pairing.id })).error, undefined)
    await linux.trust.refresh()
    await mac.trust.refresh()
    const shown = (await linux.trust.view()).pairings.find((each) => each.role === "joining")
    assert.ok(shown?.role === "joining" && shown.code, "the joining device shows its code")
    const wrong = shown.code === "000000" ? "111111" : "000000"
    assert.match((await mac.trust.act({ kind: "pair-confirm", pairing: pairing.id, code: wrong })).error ?? "", /doesn't match/)
    assert.equal((await mac.trust.act({ kind: "pair-confirm", pairing: pairing.id, code: shown.code })).error, undefined)
    await linux.trust.refresh()
    assert.equal((await linux.trust.view()).key?.listed, true, "the Linux box is a trusted device now")
    const list = await readKeyList(account.keys, { env: ENV, account: ACCOUNT })
    assert.equal(waiting.eligible(), true, "only a verified key list can release the waiting project")
    const grant = await linux.trust.desktopGit(selection, approved)
    assert.ok(grant && !("grant" in grant) && list.ok && await desktopGitSigned(grant, list.live.get(grant.key)!))
    assert.equal(await linux.trust.desktopGit({ ...selection, device: mac.id }), undefined)
    assert.equal(await linux.trust.desktopGit({ ...selection, account: "other" }), undefined)
  }

  // ── Paired, each device's Threads get the other's usual capabilities without asking for each Thread. The Mac knew
  // its list before the Linux box joined, so the Linux box is `paired` there; the Linux box first read a list that
  // already named the Mac, so the Mac is `migrated` there, as a device already paired is when this build first reads.
  {
    const standing = async (on: typeof mac, other: string) => (await on.trust.view()).devices.find((each) => each.id === other)?.standing
    assert.equal((await standing(mac, linux.id))?.how, "paired")
    assert.equal((await standing(linux, mac.id))?.how, "migrated")
    assert.equal(await standing(mac, mac.id), undefined, "never for itself")
    await mac.access.setProtection("enforce")
    const paired: RemoteCaller = { thread: "paired-linux", label: "Check the build", tier: "full" }
    const exec = { action: "exec", cmd: "fixture" }
    const signed = async () => ({ ...paired, ...await linux.trust.callerAuth(mac.id, { thread: paired.thread, action: "exec", digest: await remoteCallDigest(paired, exec) }) })
    const asked = prompts.length
    const first = await signed()
    assert.equal(first.hybrid?.grant, undefined, "no grant yet")
    await mac.host.run("desktop:linux", first, exec, AbortSignal.timeout(5_000))
    assert.equal(prompts.length, asked, "the person's own device isn't asked about under enforcement")
    assert.equal((await mac.access.recent(1))[0]?.trust, "issued")
    // The call's trace: the line the Linux box logged as it signed and the Mac's decision share one correlation id.
    const signedLine = traced.findLast((each) => each.id === "linux" && each.message === "signed a call to another device")
    const decided = traced.findLast((each) => each.id === "mac" && each.message === "decided a call from elsewhere")
    assert.ok(signedLine?.correlationId && decided?.correlationId === signedLine.correlationId, JSON.stringify({ signedLine, decided }))
    assert.deepEqual([decided.outcome, decided.mode, decided.op], ["issued", "enforce", "device-trust"])
    // The grant the Mac signed is on the account: the Linux box carries it next, and it serves.
    await linux.trust.refresh()
    const second = await signed()
    assert.equal(second.hybrid?.grant?.scope.kind, "thread")
    await mac.host.run("desktop:linux", second, exec, AbortSignal.timeout(5_000))
    assert.equal((await mac.access.recent(1))[0]?.trust, "granted")
    assert.equal(prompts.length, asked)
    // The person makes the Mac ask about each of the Linux box's Threads again, in Settings › Devices; reading the
    // list again doesn't undo it. The suite goes on asking for each Thread, as it did before pairing gave standing.
    assert.equal((await mac.trust.act({ kind: "paired", device: linux.id, on: false })).error, undefined)
    assert.equal(await standing(mac, linux.id), null)
    await mac.trust.refresh()
    assert.equal(await standing(mac, linux.id), null)
    assert.match((await mac.trust.act({ kind: "paired", device: "other", on: true })).error ?? "", /isn't on your device list/)
  }

  for (const mode of ["off", "observe", "enforce"] as const) {
    await mac.access.setProtection(mode)
    await toggle()
    const receive = (args: readonly Json[], client = remote) => receiver.invoke("mako:device-permission-apply", [...args], client)
    await assert.rejects(receive(sent), /nonce/)
    await assert.rejects(receive([mac.id, "threads", false, sent[3]!]), /another call/)
    await assert.rejects(receive([mac.id, "api-runs", true, sent[3]!]), /another call/)
    await assert.rejects(receive(["other", "threads", true, sent[3]!]), /Trusted devices/)
    await assert.rejects(receive([mac.id, "threads", true, {}]), /signed/)
    for (const client of ["web", "gateway:web:linux", "gateway:runtime:gateway:slots", "gateway:desktop:other"])
      await assert.rejects(receive(sent, client))
    await sender.invoke("mako:device-api-runs-set", [mac.id, false])
    assert.deepEqual(writes.splice(0), ["mac:threads:true", "mac:api:false"])
  }

  {
    const read = account.read
    account.read = () => { throw new Error("offline") }
    try {
      await assert.rejects(mac.trust.refresh(), /offline/)
      // Several readers at once (the account's word on each change, a call, Settings) share one read, logged once.
      let reads = 0
      account.read = () => {
        reads += 1
        throw new Error("offline")
      }
      const failed = () => logged.filter((line) => line === "mac: device trust wasn't read again").length
      const before = failed()
      for (const revision of [1_000_001, 1_000_002, 1_000_003]) mac.trust.heard(revision)
      await assert.rejects(mac.trust.refresh(), /offline/)
      assert.deepEqual([reads, failed() - before], [1, 1], "one read, one line")
      await assert.rejects(toggle(), /offline/)
      assert.deepEqual(writes, [])
      // A moment out of reach: the list the Mac verified before still names the Linux box, so its call goes ahead.
      await mac.access.setProtection("off")
      await fromDesktop(await signedRead())
      const length = account.keys.length
      assert.match((await mac.trust.act({ kind: "remove-key", device: linux.id })).error ?? "", /Only a device/)
      assert.equal(account.keys.length, length, "a retained list cannot authorize removing another computer")
      // Out of reach for the retained hour: a revocation could have been missed, so it's refused, saying why.
      clock += 3_600_000
      const kept = [mac.ran.length, prompts.length]
      await assert.rejects(fromDesktop(await signedRead()), /caller-key-unknown.*hasn't reached your Mako account for over an hour.*keeps trying/)
      assert.deepEqual([mac.ran.length, prompts.length], kept, "nothing ran or asked on a list too old to trust")
    } finally {
      account.read = read
    }
    // Reachable again: the next call reads the list before it would refuse, and goes ahead without a manual refresh.
    clock += 3_000
    await fromDesktop(await signedRead())
  }
  for (const mode of ["off", "observe"] as const) {
    await mac.access.setProtection(mode)
    const signed = await signedRead()
    await assert.rejects(fromDesktop(signed, "desktop:other"), /request-mismatch/)
    await assert.rejects(fromDesktop({ ...signed, thread: "different" }), /request-mismatch/)
    await fromDesktop(signed)
    await assert.rejects(fromDesktop(signed), /request-replayed/)
    assert.equal((await mac.access.recent(1))[0]?.outcome, "refused")
  }
  await mac.access.setProtection("enforce")
  // ── A Thread on the Linux box calls the Mac under its own runner: asked once, then granted.
  {
    const command = { action: "observe" }
    const local: RemoteCaller = { thread: "journal-linux", label: "Release notes", tier: "full" }
    const checkTool = async () => {
      const digest = () => remoteCallDigest(local, { action: "device-call", command: { action: "mcp-call" } })
      const carried = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "device-call", digest: await digest() })
      return mac.trust.check({ via: "desktop:linux", thread: local.thread, label: local.label, carried, action: "device-call", digest, needs: undefined, deviceTool: true })
    }
    const passive = async () => {
      const digest = () => remoteCallDigest(local, { action: "mako:peer-workspace" })
      const action = "mako:peer-workspace"
      const carried = await linux.trust.callerAuth(mac.id, { thread: local.thread, action, digest: await digest() })
      return mac.trust.check({ via: "desktop:linux", thread: local.thread, label: local.label, carried, action, digest, needs: "files", existingOnly: true })
    }
    const beforeTool = prompts.length
    assert.equal((await passive()).run, false)
    assert.equal(prompts.length, beforeTool, "a missing grant never prompts for a background copy")
    assert.equal(linux.trust.workspaceGrant(ACCOUNT, linux.id, mac.id, local.thread), undefined)
    assert.deepEqual(await checkTool(), { run: true, trust: "free" }, "only the signature is checked, no command grant is requested")
    assert.equal(prompts.length, beforeTool)
    // The exact same signed source still needs permission to run a command, and a denial also blocks MCP.
    promptAnswer = "deny"
    const exec = { action: "exec", cmd: "fixture" }
    const carried = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "exec", digest: await remoteCallDigest(local, exec) })
    const source = carried?.hybrid?.cert.issuer
    assert.ok(source?.kind === "device" && !carried?.hybrid?.grant)
    await assert.rejects(mac.host.run("desktop:linux", { ...local, ...carried }, exec, AbortSignal.timeout(5_000)), /denied/)
    assert.equal(mac.trust.deviceToolCaller(linux.id, source.key, local.thread), undefined)
    await mac.trust.act({ kind: "allow-again", key: `thread:${local.thread}` })
    promptAnswer = "thread"
    const first = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "observe", digest: await remoteCallDigest(local, command) })
    assert.equal(first?.hybrid?.cert.issuer.kind, "device", "a hybrid device's runner is hybrid, carried as such")
    assert.equal(first?.auth, undefined)
    await mac.host.run("desktop:linux", { ...local, ...first }, command, AbortSignal.timeout(5_000))
    await linux.trust.refresh()
    const second = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "observe", digest: await remoteCallDigest(local, command) })
    assert.equal(second?.hybrid?.grant?.scope.kind, "thread")
    assert.equal(linux.trust.workspaceGrant(ACCOUNT, linux.id, mac.id, local.thread)?.id, second.hybrid.grant.id)
    assert.equal(linux.trust.workspaceGrant(ACCOUNT, mac.id, mac.id, local.thread), undefined)
    assert.equal(linux.trust.workspaceGrant(ACCOUNT, linux.id, mac.id, "another"), undefined)
    const checked = await passive()
    assert.ok(checked.run && checked.trust === "granted")
    const sender = second?.hybrid?.cert.issuer
    assert.ok(sender?.kind === "device" && mac.trust.deviceToolCaller(linux.id, sender.key, local.thread))
    assert.equal(mac.trust.deviceToolCaller("other", sender.key, local.thread), undefined)
    assert.deepEqual(await checkTool(), { run: true, trust: "free" })
    await mac.host.run("desktop:linux", { ...local, ...second }, command, AbortSignal.timeout(5_000))
    assert.equal((await mac.access.recent(1))[0]?.trust, "granted")
  }

  // ── An Apex on the Linux box driving its Fins on the Mac (`mako:agents-*` between devices): signed by the Linux box
  // under the Mac's grant for that Apex, checked by the Mac before its engine hears it. Asked once, standing for the Apex.
  {
    const caller = { kind: "apex", device: linux.id, thread: "apex-linux", session: "s-1", access: "full" }
    const signed = async (channel: string, args: Json[]) => {
      const parts = agentCallParts(args)!
      const auth = await linux.trust.callerAuth(mac.id, { thread: parts.thread, apex: parts.thread, action: channel, digest: await agentCallDigest(channel, parts.bare) })
      return withAuth(parts, auth!)
    }
    const macParts = { access: mac.access, trust: mac.trust }
    const label = () => "Apex Release captain"
    promptAnswer = "apex"
    const asked = prompts.length
    assert.equal(await agentCallTrust(macParts, "desktop:linux", "mako:agents-send", await signed("mako:agents-send", [caller, { to: "fin-1", message: "go on" }]), label), undefined, "allowed")
    assert.equal(prompts.length, asked + 1, "asked once")
    assert.equal(await agentCallTrust(macParts, "desktop:linux", "mako:agents-stop", await signed("mako:agents-stop", [caller, { child: "fin-1" }]), label), undefined, "its Apex's standing grant serves the next")
    assert.equal(prompts.length, asked + 1, "not asked again")
    const place = { version: 1, op: "op-1", clientKey: "k", parent: { device: linux.id, thread: "apex-linux", session: "s-1", access: "full" }, name: "fin-2" }
    assert.equal(await agentCallTrust(macParts, "desktop:linux", "mako:agents-place", await signed("mako:agents-place", [place]), label), undefined, "placing a Fin under it too")
    const tampered = await signed("mako:agents-send", [caller, { to: "fin-1", message: "go on" }])
    const swapped = [tampered[0]!, { to: "fin-1", message: "rm -rf ~" }]
    assert.match((await agentCallTrust(macParts, "desktop:linux", "mako:agents-send", swapped, label))?.why ?? "", /request-mismatch/)
    assert.match((await agentCallTrust(macParts, "desktop:linux", "mako:agents-send", [caller, { to: "fin-1", message: "go on" }], label))?.why ?? "", /auth-missing/, "unsigned, refused")
    assert.equal(await agentCallTrust(macParts, "desktop:linux", "mako:agents-notice", [{ any: 1 }], label), undefined, "a notice acts on nothing")
    const audited = await mac.access.recent(6)
    assert.ok(audited.some((entry) => entry.action === "agents-send" && entry.trust === "issued" && entry.scope?.startsWith("Apex")), JSON.stringify(audited.slice(0, 3)))
    promptAnswer = "thread"
  }

  // ── Revoked from the other device: the Mac hears at once, and refuses the cloud Thread's grant.
  {
    const grant = account.grants.find((each) => each.scope.kind === "thread" && each.scope.thread === "t-cloud")!
    assert.equal((await linux.trust.act({ kind: "revoke", grant: grant.id })).error, undefined)
    await mac.trust.refresh()
    const call = await cloudCall(machine, mac, { action: "observe" })
    // Whether the machine still carries it (its grants are read every 30 s) or not, the Mac refuses without asking again.
    const asked = prompts.length
    await assert.rejects(call.run(), /grant-revoked/)
    await assert.rejects((await cloudCall(machine, mac, ticketed)).run(), /grant-revoked/)
    await assert.rejects((await cloudCall(machine, mac, observer)).run(), /grant-revoked/)
    assert.equal(prompts.length, asked, "not asked again")
    clock += 31_000
    await assert.rejects((await cloudCall(machine, mac, { action: "observe" })).run(), /grant-revoked/)
    await settle()
    const fresh = await cloudCall(machine, mac, { action: "observe" })
    assert.equal(fresh.auth?.grant, undefined, "the account no longer gives the machine a revoked grant")
    await assert.rejects(fresh.run(), /grant-revoked/)
    // Carried anyway, the Mac refuses it.
    const stale = await cloudCall(machine, mac, { action: "observe" })
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, ...carriedWith(stale.carried, { grant }) }, { action: "observe" }, AbortSignal.timeout(5_000)), /grant-revoked/)
    // Allowed again from the Mac's Settings, it's asked about once more.
    const refused = (await mac.trust.view()).refused.find((each) => each.why === "revoked")
    assert.ok(refused)
    await mac.trust.act({ kind: "allow-again", key: refused.key })
    await (await cloudCall(machine, mac, { action: "observe" })).run()
    assert.equal(prompts.length, asked + 1, "asked once more")
  }

  // ── Expired: a week on, the Linux Thread's grant lapses; the runner's certificate too, and a new one is asked for.
  {
    const local: RemoteCaller = { thread: "journal-linux", label: "Release notes", tier: "full" }
    clock += 8 * 86_400_000
    const command = { action: "observe" }
    const late = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "observe", digest: await remoteCallDigest(local, command) })
    assert.ok(late?.hybrid && late.hybrid.cert.expires > clock, "a fresh runner certificate")
    const expired = account.grants.find((each) => each.scope.kind === "thread" && each.scope.thread === "journal-linux")!
    // Expired, it's the person's to answer again: asked once more, and refused when they say no.
    promptAnswer = "deny"
    const asked = prompts.length
    await assert.rejects(mac.host.run("desktop:linux", { ...local, ...carriedWith(late, { grant: expired }) }, command, AbortSignal.timeout(5_000)), /denied/)
    assert.equal(prompts.length, asked + 1, "asked again")
    promptAnswer = "thread"
  }

  // ── A standing grant for an Apex covers its Fins, and only the Mac renews it.
  {
    promptAnswer = "apex"
    const finUrl = await gateway("t-fin", "apex-release")
    const fin = new MachineRunner(() => ({ gatewayUrl: finUrl, machine: "m-3", credential: "mmc_test" }), fetch, now)
    finRunner = fin
    await (await cloudCall(fin, mac, { action: "observe" }, "cloud:t-fin")).run()
    const standing = account.grants.find((each) => each.scope.kind === "apex")
    assert.ok(standing && standing.expires - standing.at === 30 * 86_400_000, "30 days")
    const sibling = new MachineRunner(() => ({ gatewayUrl: finUrl, machine: "m-4", credential: "mmc_test" }), fetch, now)
    const asked = prompts.length
    await (await cloudCall(sibling, mac, { action: "observe" }, "cloud:t-fin")).run()
    assert.equal(prompts.length, asked, "its other Fin isn't asked about")
    assert.match((await linux.trust.act({ kind: "renew", grant: standing.id })).error ?? "", /Only the device/)
    assert.equal((await mac.trust.act({ kind: "renew", grant: standing.id })).error, undefined)
    promptAnswer = "thread"
  }

  // ── Another account's device stops between posting its rotation and keeping its new key: its next start goes on
  // with that key, and the list isn't asked again.
  {
    const other = new Account()
    const folder = join(root, "spare")
    const old = await legacyKey(folder, "spare")
    other.keys.push(await signKeyEntry({ env: ENV, account: ACCOUNT, seq: 0, prev: "", op: "genesis", key: { id: old.id, spki: old.spki, device: "spare", name: "Spare", posture: "file" }, at: clock }, old))
    // What the host does before it posts: the new key, kept aside.
    const next = await new DeviceKeys({ userRoot: folder }).fresh("spare")
    const record = { id: next.key.id, spki: next.key.spki, device: "spare", name: "Spare", posture: next.key.posture, mldsa: { spki: next.key.mldsa!.spki, posture: next.key.mldsa!.posture } }
    const entry = await signKeyEntry({ env: ENV, account: ACCOUNT, seq: 1, prev: await keyEntryHash(other.keys[0]!), op: "rotate", key: record, at: clock }, old, next.key)
    assert.equal((await other.post("spare", DEVICE_TRUST_KEYS_PATH, entry, "POST")).ok, true)
    // ...and stopped there. Its next start:
    const spare = device("spare", "Spare", other)
    await spare.trust.refresh()
    assert.equal(other.keys.length, 2, "no second rotation")
    assert.equal((await spare.trust.view()).key?.id, next.key.id, "the key the list has")
    assert.equal((await spare.trust.view()).key?.listed, true)
    assert.equal(existsSync(join(folder, "devices", "key-spare.next.json")), false)
  }

  // ── Mixed trust: a device whose build pins the cloud's P-256 key alone (production's pins today), on a cloud that
  // signs hybrid certificates with a P-256 one beside each. It takes the P-256 certificate, as it did before hybrid
  // ones, with its own hybrid grant carried in the hybrid auth: asked once, then granted.
  {
    const office = new Account()
    const officeDevice = device("office", "Office Mac", office, [{ spki: platform.spki }])
    await officeDevice.trust.refresh()
    assert.equal(office.keys.length, 1, "it started its own list, hybrid")
    await officeDevice.access.setProtection("enforce")
    const officeUrl = await gateway("t-office", undefined, false, office)
    const runner = new MachineRunner(() => ({ gatewayUrl: officeUrl, machine: "m-7", credential: "mmc_test" }), fetch, now)
    const asked = prompts.length
    const first = await cloudCall(runner, officeDevice, { action: "observe" }, "cloud:t-office")
    assert.deepEqual(Object.keys(first.carried ?? {}).sort(), ["auth", "hybrid"])
    assert.deepEqual(await first.run(), { ok: true }, "the P-256 certificate taken")
    assert.equal(prompts.length, asked + 1, "asked once")
    assert.equal((await officeDevice.access.recent(1))[0]?.trust, "issued")
    const granted = office.grants.find((grant) => grant.scope.kind === "thread" && grant.scope.thread === "t-office")
    assert.equal(granted?.v, 2, "its grant is hybrid")
    clock += 5_000
    await (await cloudCall(runner, officeDevice, { action: "observe" }, "cloud:t-office")).run()
    await settle()
    const second = await cloudCall(runner, officeDevice, { action: "observe" }, "cloud:t-office")
    assert.equal(second.carried?.hybrid?.grant?.id, granted.id, "the runner carries the grant in its hybrid auth")
    assert.equal(second.carried?.auth?.grant, undefined)
    assert.deepEqual(await second.run(), { ok: true })
    const audited = (await officeDevice.access.recent(1))[0]
    assert.equal(audited?.trust, "granted")
    assert.equal(audited?.grant, granted.id, "granted by the grant the call carried")
    assert.equal(prompts.length, asked + 1, "not asked again")
  }

  // ── A revocation signed by a key since rotated out: a device that was offline through both still honours it, and
  // refuses one that key signs after its rotation.
  {
    const away = new Account()
    const folder = join(root, "rotating")
    const oldKey = await legacyKey(folder, "rotating")
    away.keys.push(await signKeyEntry({ env: ENV, account: ACCOUNT, seq: 0, prev: "", op: "genesis", key: { id: oldKey.id, spki: oldKey.spki, device: "rotating", name: "Rotating Mac", posture: "file" }, at: clock }, oldKey))
    // The offline device's key, listed by the other's old key, and a grant it gave.
    const laptopFolder = join(root, "laptop")
    const laptopKey = await new DeviceKeys({ userRoot: laptopFolder }).key("laptop")
    const laptopRecord = { id: laptopKey.id, spki: laptopKey.spki, device: "laptop", name: "Laptop", posture: laptopKey.posture, mldsa: { spki: laptopKey.mldsa!.spki, posture: laptopKey.mldsa!.posture } }
    away.keys.push(await signKeyEntry({ env: ENV, account: ACCOUNT, seq: 1, prev: await keyEntryHash(away.keys[0]!), op: "add", key: laptopRecord, at: clock }, oldKey, laptopKey))
    const given = async (thread: string) => signGrant({ id: randomUUID(), env: ENV, account: ACCOUNT, device: "laptop", scope: { kind: "thread", thread, label: thread }, caps: ["run"], at: clock, expires: clock + THREAD_GRANT_MOST_MS }, laptopKey)
    const revokedGrant = await given("t-revoked")
    const laterGrant = await given("t-later")
    away.grants.push(revokedGrant, laterGrant)
    writeFileSync(join(laptopFolder, "devices", "trust.json"), JSON.stringify({ issued: [revokedGrant, laterGrant] }))
    // The other device revokes one with its P-256 key, then moves to a hybrid key.
    const revoke = await signRevoke({ id: randomUUID(), env: ENV, account: ACCOUNT, device: "laptop", grant: revokedGrant.id, at: clock }, oldKey)
    assert.equal((await away.post("rotating", DEVICE_TRUST_REVOKES_PATH, revoke, "POST")).ok, true)
    clock += 1_000
    const rotating = device("rotating", "Rotating Mac", away)
    await rotating.trust.refresh()
    assert.equal(away.keys.at(-1)?.op, "rotate", "rotated to a hybrid key")
    // The old key, rotated out, signs a revocation after: the account (a stand-in that keeps whatever it's given) has it.
    clock += 1_000
    away.revokes.push(await signRevoke({ id: randomUUID(), env: ENV, account: ACCOUNT, device: "laptop", grant: laterGrant.id, at: clock }, oldKey))
    // The laptop comes back online and reads it all.
    const laptop = device("laptop", "Laptop", away)
    await laptop.trust.refresh()
    const refused = (await laptop.trust.view()).refused
    assert.ok(refused.some((each) => each.key === "thread:t-revoked" && each.why === "revoked"), `the earlier revocation honoured: ${JSON.stringify(refused)}`)
    assert.equal(refused.some((each) => each.key === "thread:t-later"), false, "one signed by the retired key after its rotation isn't")
  }

  // ── A trusted device asked to rotate while it answers a pairing waits until the pairing ends, and the pairing goes
  // through with the code both devices show.
  {
    const desk = new Account()
    const folder = join(root, "answering")
    const oldKey = await legacyKey(folder, "answering")
    desk.keys.push(await signKeyEntry({ env: ENV, account: ACCOUNT, seq: 0, prev: "", op: "genesis", key: { id: oldKey.id, spki: oldKey.spki, device: "answering", name: "Answering Mac", posture: "file" }, at: clock }, oldKey))
    const trusted = device("answering", "Answering Mac", desk)
    // A cloud from before hybrid keys refuses its rotation now: it's asked again an hour on.
    desk.beforeHybrid = true
    await trusted.trust.refresh()
    assert.equal(desk.keys.length, 1)
    desk.beforeHybrid = false
    clock += 3_600_000 - 60_000
    const joining = device("joining", "Joining box", desk)
    await joining.trust.refresh()
    assert.equal((await joining.trust.act({ kind: "pair-start" })).error, undefined)
    await trusted.trust.refresh()
    const pairing = (await trusted.trust.view()).pairings.find((each) => each.role === "trusted")
    assert.ok(pairing)
    assert.equal((await trusted.trust.act({ kind: "pair-answer", pairing: pairing.id })).error, undefined)
    // Past the hour while it answers: the rotation is due, and waits.
    clock += 120_000
    await trusted.trust.refresh()
    await joining.trust.refresh()
    assert.equal(desk.keys.length, 1, "no rotation while answering")
    assert.equal((await trusted.trust.view()).key?.id, oldKey.id)
    const shown = (await joining.trust.view()).pairings.find((each) => each.role === "joining")
    assert.ok(shown?.role === "joining" && shown.code, "the joining device shows its code")
    assert.equal((await trusted.trust.act({ kind: "pair-confirm", pairing: pairing.id, code: shown.code })).error, undefined)
    await joining.trust.refresh()
    assert.equal((await joining.trust.view()).key?.listed, true, "joined")
    // The pairing over, the rotation it waited for goes on.
    await trusted.trust.refresh()
    assert.equal(desk.keys.at(-1)?.op, "rotate")
    assert.ok((await trusted.trust.view()).key?.quantum, "hybrid now")
    assert.equal((await readKeyList(desk.keys, { env: ENV, account: ACCOUNT })).ok, true)
  }

  // ── A Mac's key in the Secure Enclave, where this checkout built the helper: both halves there from macOS 26, the
  // same key each time it's opened, and what it signs verified here.
  {
    const helper = await deviceKeyHelper({ appRoot: process.cwd(), packaged: false })
    if (helper) {
      const folder = join(root, "enclave")
      const keys = new DeviceKeys({ userRoot: folder, helper: async () => helper })
      const key = await keys.key("mac-se")
      if (key.posture === "secure-enclave") {
        const bytes = new TextEncoder().encode("grant")
        assert.equal(await verifySignature(key.spki, await key.sign(bytes), bytes), true, "the enclave's signature verifies")
        const again = await new DeviceKeys({ userRoot: folder, helper: async () => helper }).key("mac-se")
        assert.equal(again.id, key.id, "opened again, the same key")
        assert.ok(key.mldsa, "hybrid")
        const grant = await signGrant({ id: randomUUID(), env: ENV, account: ACCOUNT, device: "mac-se", scope: { kind: "thread", thread: "t", label: "l" }, caps: ["run"], at: clock, expires: clock + 60_000 }, key)
        const trusted = { spki: key.spki, mldsa: { spki: key.mldsa.spki } }
        assert.equal(await sealed(trusted, grant.sig, "grant", grant), true, "both halves verify")
        assert.equal(await sealed(trusted, grant.sig, "grant", { ...grant, caps: ["run", "files"] }), false)
        const sig = HybridSigSchema.parse(grant.sig).mldsa
        assert.equal(await verifyMlDsa(key.mldsa.spki, sig, new TextEncoder().encode("other")), false)
        console.log(`device grants: Secure Enclave key ok: P-256 (${key.posture}) and ML-DSA-65 (${key.mldsa.posture}), key ${key.id}; a grant's ML-DSA-65 signature of ${Buffer.from(sig, "base64url").length} bytes from the enclave verified by this host (node:crypto)`)
      } else console.log(`device grants: no Secure Enclave here, key held as ${key.posture}`)
    }
  }

  // ── What checking costs a call: its signature, its digest and the grant's, here and on the device.
  {
    const command = { action: "observe" }
    const rounds = 200
    const began = performance.now()
    for (let index = 0; index < rounds; index += 1) await (await cloudCall(finRunner!, mac, command, "cloud:t-fin")).run()
    const per = (performance.now() - began) / rounds
    console.log(`device grants: ${per.toFixed(2)} ms a call, signed and checked`)
    assert.ok(per < 20, "well under a link's round trip")
  }

  {
    const signed = await signedRead()
    assert.equal((await mac.trust.act({ kind: "remove-key", device: linux.id })).error, undefined)
    const count = mac.ran.length
    await mac.access.setProtection("off")
    await assert.rejects(fromDesktop(signed), /caller-key-unknown/)
    assert.equal(mac.ran.length, count, "removing the sender stops even a request signed before removal")
    await assert.rejects(toggle(), /device list|Trusted devices/)
    assert.deepEqual(writes, [], "revoking trust also stops settings changes")
  }
  console.log("device grants: ok")
} finally {
  for (const server of servers) server.close()
  for (const store of operations) store.close()
  rmSync(root, { recursive: true, force: true })
}

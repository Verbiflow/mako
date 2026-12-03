import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DEVICE_TRUST_GRANTS_PATH, DEVICE_TRUST_KEYS_PATH, DEVICE_TRUST_PAIRINGS_PATH, DEVICE_TRUST_REVOKES_PATH, KeyEntrySchema, GrantSchema, PairingAnswerSchema,
  PairingRevealSchema, PairingStartSchema, RevokeSchema, RUNNER_CERT_MOST_MS,
  newKeyPair, readKeyList, signRunnerCert, softwareSigner, verifySignature,
  type DeviceTrust, type Grant, type KeyEntry, type Pairing, type Revoke, type TrustPostAnswer,
} from "@mako/protocol/device-trust"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { DeviceAccess } from "@mako/host/control/device-access"
import { DeviceKeys, deviceKeyHelper } from "@mako/host/control/device-key"
import { DeviceTrustHost, type TrustAccount } from "@mako/host/control/device-trust"
import { MachineRunner } from "@mako/host/control/machine-runner"
import { RemoteControlHost, remoteCallDigest, type RemoteCaller, type RemoteSessions } from "@mako/host/control/remote-control"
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
 */

const root = mkdtempSync(join(tmpdir(), "mako-device-grants-"))
const servers: Server[] = []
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

  async post(poster: string, path: string, body: JsonValue, method: "POST" | "DELETE"): Promise<TrustPostAnswer> {
    const live = await readKeyList(this.keys, { env: ENV, account: ACCOUNT })
    const keys = live.ok ? live.live : new Map()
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
      if (grant.device !== poster || keys.get(grant.key)?.device !== poster) return { ok: false, why: "not this device's key" }
      this.grants.push(grant)
      return this.#changed()
    }
    if (path === DEVICE_TRUST_REVOKES_PATH) {
      const revoke = RevokeSchema.parse(body)
      if (keys.get(revoke.by)?.device !== poster) return { ok: false, why: "not on the list" }
      this.revokes.push(revoke)
      return this.#changed()
    }
    if (path === DEVICE_TRUST_PAIRINGS_PATH) {
      const start = PairingStartSchema.parse(body)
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
const platform = await softwareSigner(await newKeyPair())
const prompts: string[] = []
let promptAnswer: "thread" | "apex" | "deny" | undefined = "thread"

function device(id: string, name: string) {
  const folder = join(root, id)
  const access = new DeviceAccess(folder)
  const trust = new DeviceTrustHost({
    userRoot: folder,
    keys: new DeviceKeys({ userRoot: folder }),
    account: account.link(id),
    platform: () => [platform.spki],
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
  account.devices.set(id, { name, trust })
  const ran: string[] = []
  const sessions: RemoteSessions = {
    start: async () => undefined,
    running: () => true,
    call: async (_binding, command) => {
      ran.push(String(command.action))
      return { ok: true }
    },
    stop: async () => undefined,
  }
  const host = new RemoteControlHost(sessions, () => name, { access, trust })
  return { id, name, access, trust, host, ran }
}

/** The stand-in gateway a cloud machine reaches for its runner's certificate and its Thread's grants. */
async function gateway(thread: string, apex?: string): Promise<string> {
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      void (async () => {
        if (request.url?.endsWith("/runner-cert")) {
          const { runner } = RunnerAsk.parse(JSON.parse(body))
          const cert = await signRunnerCert({ env: ENV, account: ACCOUNT, issuer: { kind: "platform", key: platform.id }, runner, thread, ...(apex && { apex }), machine: "m-1", at: clock, expires: clock + RUNNER_CERT_MOST_MS }, platform)
          response.end(JSON.stringify({ cert }))
          return
        }
        if (request.url?.endsWith("/devices/grants")) {
          const revoked = new Set(account.revokes.map((each) => each.grant))
          response.end(JSON.stringify({ grants: account.grants.filter((grant) => !revoked.has(grant.id) && grant.expires > clock && (grant.scope.kind === "thread" ? grant.scope.thread === thread : grant.scope.apex === apex)) }))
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
/** Lets what a runner reads behind its calls arrive. */
const settle = () => new Promise((done) => setTimeout(done, 100))
const RunnerAsk = z.object({ runner: z.string() })
const Listening = z.object({ port: z.number() })
const caller: RemoteCaller = { thread: "journal-cloud", label: "Fix the flaky test", tier: "full" }

/** A cloud machine's call on `target`, signed by its runner as `machineDeviceReach` signs it. */
async function cloudCall(runner: MachineRunner, target: ReturnType<typeof device>, command: JsonObject, via = "cloud:t-cloud") {
  const auth = await runner.authorize(target.id, { action: String(command.action), digest: await remoteCallDigest(caller, command) })
  return { auth, run: () => target.host.run(via, { ...caller, ...(auth && { auth }) }, command, AbortSignal.timeout(10_000)) }
}

try {
  const mac = device("mac", "Studio Mac")
  const linux = device("linux", "Build box")

  // ── The first device starts the person's key list; the second isn't on it until it pairs.
  await mac.trust.refresh()
  await linux.trust.refresh()
  assert.equal(account.keys.length, 1, "one genesis entry")
  assert.equal((await mac.trust.view()).key?.listed, true)
  assert.equal((await linux.trust.view()).key?.listed, false)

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
    assert.deepEqual(await first.run(), { ok: true })
    assert.deepEqual(prompts, ["Fix the flaky test:apex-release"], "asked once, with the Apex it runs under")
    assert.equal(account.grants.length, 1, "the grant reached the account")
    const entry = (await mac.access.recent(1))[0]
    assert.equal(entry?.trust, "issued")
    assert.equal(entry?.grant, account.grants[0]!.id, "the audit names the grant")
  }

  // ── Enforce, below full access: the person answers the call itself, with no grant asked for or made; a request
  // that doesn't check out is refused before anyone is asked.
  {
    const below: RemoteCaller = { thread: "journal-below", label: "Seed the shop", tier: "ask" }
    const belowUrl = await gateway("t-below")
    const belowRunner = new MachineRunner(() => ({ gatewayUrl: belowUrl, machine: "m-below", credential: "mmc_test" }), fetch, now)
    const command = { action: "exec", cmd: "true", reason: "Check the shop's tools are installed", waitMs: 0 }
    const auth = await belowRunner.authorize(mac.id, { action: "exec", digest: await remoteCallDigest(below, command) })
    const asked = prompts.length
    const grants = account.grants.length
    const running = mac.host.run("cloud:t-below", { ...below, ...(auth && { auth }) }, command, AbortSignal.timeout(10_000))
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
    await assert.rejects(mac.host.run("cloud:t-below", { ...below, ...(auth && { auth }) }, { ...command, cmd: "echo another call" }, AbortSignal.timeout(5_000)), /refused it \(request-/)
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
    assert.equal(call.auth?.grant?.id, account.grants[0]!.id, "the runner carries the grant")
    await call.run().catch(() => undefined)
    assert.equal((await mac.access.recent(1))[0]?.trust, "granted")
    assert.equal(prompts.length, 1)
  }

  // ── Replayed: the same signed request again is refused before anything runs.
  {
    const command = { action: "observe" }
    const call = await cloudCall(machine, mac, command)
    await call.run()
    const before = mac.ran.length
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, auth: call.auth! }, command, AbortSignal.timeout(5_000)), /request-replayed/)
    assert.equal(mac.ran.length, before, "nothing ran")
  }

  // ── Tampered: a request signed for one command doesn't carry another.
  {
    const call = await cloudCall(machine, mac, { action: "observe" })
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, auth: call.auth! }, { action: "exec", cmd: "rm -rf ~" }, AbortSignal.timeout(5_000)), /request-mismatch/)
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
      return { ...auth!, grant: account.grants[0]! }
    })()
    await assert.rejects(mac.host.run("cloud:t-other", { ...caller, auth: stolen }, { action: "observe" }, AbortSignal.timeout(5_000)), /scope-mismatch/)
    // Said no once, it isn't asked again for a day.
    const asked = prompts.length
    await assert.rejects((await cloudCall(elsewhere, mac, { action: "observe" }, "cloud:t-other")).run(), /denied/)
    assert.equal(prompts.length, asked)
    promptAnswer = "thread"
  }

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
    assert.equal((await readKeyList(account.keys, { env: ENV, account: ACCOUNT })).ok, true)
  }

  // ── A Thread on the Linux box calls the Mac under its own runner: asked once, then granted.
  {
    const command = { action: "observe" }
    const local: RemoteCaller = { thread: "journal-linux", label: "Release notes", tier: "full" }
    const first = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "observe", digest: await remoteCallDigest(local, command) })
    assert.equal(first?.cert.issuer.kind, "device")
    await mac.host.run("desktop:linux", { ...local, auth: first! }, command, AbortSignal.timeout(5_000))
    await linux.trust.refresh()
    const second = await linux.trust.callerAuth(mac.id, { thread: local.thread, action: "observe", digest: await remoteCallDigest(local, command) })
    assert.equal(second?.grant?.scope.kind, "thread")
    await mac.host.run("desktop:linux", { ...local, auth: second! }, command, AbortSignal.timeout(5_000))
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
    assert.equal(prompts.length, asked, "not asked again")
    clock += 31_000
    await assert.rejects((await cloudCall(machine, mac, { action: "observe" })).run(), /grant-revoked/)
    await settle()
    const fresh = await cloudCall(machine, mac, { action: "observe" })
    assert.equal(fresh.auth?.grant, undefined, "the account no longer gives the machine a revoked grant")
    await assert.rejects(fresh.run(), /grant-revoked/)
    // Carried anyway, the Mac refuses it.
    const stale = await cloudCall(machine, mac, { action: "observe" })
    await assert.rejects(mac.host.run("cloud:t-cloud", { ...caller, auth: { ...stale.auth!, grant } }, { action: "observe" }, AbortSignal.timeout(5_000)), /grant-revoked/)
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
    assert.ok(late && late.cert.expires > clock, "a fresh runner certificate")
    const expired = account.grants.find((each) => each.scope.kind === "thread" && each.scope.thread === "journal-linux")!
    // Expired, it's the person's to answer again: asked once more, and refused when they say no.
    promptAnswer = "deny"
    const asked = prompts.length
    await assert.rejects(mac.host.run("desktop:linux", { ...local, auth: { ...late, grant: expired } }, command, AbortSignal.timeout(5_000)), /denied/)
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

  // ── A Mac's key in the Secure Enclave, where this checkout built the helper: the same key each time it's opened.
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
        console.log("device grants: Secure Enclave key ok")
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

  console.log("device grants: ok")
} finally {
  for (const server of servers) server.close()
  rmSync(root, { recursive: true, force: true })
}

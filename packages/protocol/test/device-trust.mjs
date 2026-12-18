import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  DeviceCallAuthSchema, GrantSchema, KeyEntrySchema, MemoryNonceBook, REQUEST_SKEW_MS, RUNNER_CERT_MOST_MS, STANDING_GRANT_MOST_MS, THREAD_GRANT_MOST_MS,
  callDigest, capabilityOf, keyEntryHash, keyIdOf, newKeyPair, newNonce, pairingCode, pairingNonce, pairingRevealed, possession, readKeyList,
  revokeSigned, signDeviceCall, signGrant, signKeyEntry, signRevoke, signRunnerCert, softwareSigner, verifyDeviceCall, verifySignature,
} from "../dist/device-trust.js"
import { AccountEventSchema } from "../dist/account-events.js"
import { DeviceControlCallSchema } from "../dist/device-control.js"

const env = "https://gateway.example"
const account = "acct-1"
const HOUR = 3_600_000
const signer = async () => softwareSigner(await newKeyPair())
const record = (key, device, name = device) => ({ id: key.id, spki: key.spki, device, name, posture: "keychain" })

async function world() {
  const mac = await signer()
  const linux = await signer()
  const platform = await signer()
  const runner = await signer()
  const genesis = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key: record(mac, "mac"), at: 1 }, mac)
  const add = await signKeyEntry({ env, account, seq: 1, prev: await keyEntryHash(genesis), op: "add", key: record(linux, "linux"), at: 2 }, mac, linux)
  const list = await readKeyList([genesis, add], { env, account })
  assert.equal(list.ok, true)
  return { mac, linux, platform, runner, genesis, add, live: list.live }
}

describe("the person's key list", () => {
  test("starts with one device, takes a device another signed in and that holds its key, and pins", async () => {
    const { mac, linux, genesis, add } = await world()
    assert.deepEqual(KeyEntrySchema.parse(genesis), genesis)
    const read = await readKeyList([genesis, add], { env, account })
    assert.ok(read.ok)
    assert.deepEqual([...read.live.keys()].sort(), [mac.id, linux.id].sort())
    // A device that read the list before takes it only as it read it, and longer.
    assert.equal((await readKeyList([genesis, add], { env, account, pin: { seq: 0, head: await keyEntryHash(genesis) } })).ok, true)
    assert.equal((await readKeyList([genesis], { env, account, pin: { seq: 1, head: read.head } })).ok, false)
    const forged = await signer()
    const fork = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key: record(forged, "evil"), at: 1 }, forged)
    const forkRead = await readKeyList([fork], { env, account, pin: { seq: 0, head: await keyEntryHash(genesis) } })
    assert.equal(forkRead.ok, false)
  })

  test("refuses an entry signed by a key not on it, a key whose holder didn't sign, another cloud, a reordering", async () => {
    const { mac, linux, genesis, add } = await world()
    const stranger = await signer()
    const byStranger = await signKeyEntry({ env, account, seq: 1, prev: await keyEntryHash(genesis), op: "add", key: record(stranger, "x"), at: 2 }, stranger, stranger)
    assert.match((await readKeyList([genesis, byStranger], { env, account })).why, /not on the list/)
    const unproven = await signKeyEntry({ env, account, seq: 1, prev: await keyEntryHash(genesis), op: "add", key: record(stranger, "x"), at: 2 }, mac)
    assert.match((await readKeyList([genesis, unproven], { env, account })).why, /holder didn't sign/)
    assert.match((await readKeyList([genesis, add], { env: "https://other", account })).why, /another account or cloud/)
    assert.match((await readKeyList([add], { env, account })).why, /out of order/)
    const tampered = { ...add, key: { ...add.key, name: "renamed" } }
    assert.match((await readKeyList([genesis, tampered], { env, account })).why, /doesn't verify/)
    // A second key for a device already on it is a rotation, which only that device signs.
    const second = await signer()
    const twice = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(add), op: "add", key: record(second, "linux"), at: 3 }, mac, second)
    assert.match((await readKeyList([genesis, add, twice], { env, account })).why, /second key/)
    const rotatedByOther = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(add), op: "rotate", key: record(second, "linux"), at: 3 }, mac, second)
    assert.match((await readKeyList([genesis, add, rotatedByOther], { env, account })).why, /rotated by another/)
    const rotated = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(add), op: "rotate", key: record(second, "linux"), at: 3 }, linux, second)
    const afterRotate = await readKeyList([genesis, add, rotated], { env, account })
    assert.ok(afterRotate.ok)
    assert.equal(afterRotate.live.has(linux.id), false)
    assert.equal(afterRotate.live.has(second.id), true)
  })

  test("a device taken off can sign nothing after, and the last key stays", async () => {
    const { mac, linux, genesis, add } = await world()
    const remove = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(add), op: "remove", key: record(linux, "linux"), at: 3 }, mac)
    const read = await readKeyList([genesis, add, remove], { env, account })
    assert.ok(read.ok)
    assert.equal(read.live.has(linux.id), false)
    const third = await signer()
    const byRemoved = await signKeyEntry({ env, account, seq: 3, prev: read.head, op: "add", key: record(third, "t"), at: 4 }, linux, third)
    assert.match((await readKeyList([genesis, add, remove, byRemoved], { env, account })).why, /not on the list/)
    const last = await signKeyEntry({ env, account, seq: 3, prev: read.head, op: "remove", key: record(mac, "mac"), at: 4 }, mac)
    assert.match((await readKeyList([genesis, add, remove, last], { env, account })).why, /last key/)
  })

  test("a key's possession and ID are its own", async () => {
    const key = await signer()
    assert.equal(key.id, await keyIdOf(key.spki))
    const bytes = possession(env, account, record(key, "d"))
    assert.equal(await verifySignature(key.spki, await key.sign(bytes), bytes), true)
    assert.equal(await verifySignature(key.spki, "AAAA", bytes), false)
    assert.equal(await verifySignature("not-a-key", await key.sign(bytes), bytes), false)
  })
})

describe("a call from elsewhere, checked by the device", () => {
  const now = 1_800_000_000_000
  async function setup(grantScope = { kind: "thread", thread: "t-cloud", label: "Fix the build" }, caps = ["run", "files"]) {
    const w = await world()
    const grant = await signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: grantScope, caps, at: now - HOUR, expires: now + THREAD_GRANT_MOST_MS - HOUR }, w.mac)
    const cert = await signRunnerCert({ env, account, issuer: { kind: "platform", key: w.platform.id }, runner: w.runner.spki, thread: "t-cloud", apex: "apex-1", machine: "m-1", at: now - 60_000, expires: now - 60_000 + RUNNER_CERT_MOST_MS }, w.platform)
    const revoked = new Set()
    const nonces = new MemoryNonceBook(() => now)
    const context = (over = {}) => ({ env, account, device: "mac", own: { id: w.mac.id, spki: w.mac.spki }, platform: [{ spki: w.platform.spki }], live: w.live, revoked: (id) => revoked.has(id), nonces, now, ...over })
    const command = { action: "exec", cmd: "ls" }
    const digest = await callDigest({ caller: { thread: "journal-1" }, command })
    const request = (over = {}) => ({ device: "mac", thread: "t-cloud", apex: "apex-1", action: "exec", digest, nonce: newNonce(), at: now, ...over })
    const call = async (parts = {}) => signDeviceCall({ cert, grant, req: request(), ...parts }, parts.runner ?? w.runner)
    const facts = { action: "exec", digest, needs: "run" }
    return { ...w, grant, cert, revoked, context, request, call, facts, digest }
  }

  test("allowed: a valid grant, certificate and request", async () => {
    const s = await setup()
    const auth = await s.call()
    assert.deepEqual(DeviceCallAuthSchema.parse(auth), auth)
    assert.deepEqual(GrantSchema.parse(s.grant), s.grant)
    const verdict = await verifyDeviceCall(auth, s.context(), s.facts)
    assert.equal(verdict.ok, true, verdict.why)
    assert.equal(verdict.grant.id, s.grant.id)
    // It crosses inside the caller, as the account relays it.
    assert.equal(DeviceControlCallSchema.safeParse({ device: "mac", caller: { thread: "j", label: "l", tier: "full", auth }, command: { action: "exec" } }).success, true)
  })

  test("replayed: the same request twice is refused the second time", async () => {
    const s = await setup()
    const auth = await s.call()
    assert.equal((await verifyDeviceCall(auth, s.context(), s.facts)).ok, true)
    const again = await verifyDeviceCall(auth, s.context(), s.facts)
    assert.equal(again.refusal, "request-replayed")
  })

  test("expired: the grant, the certificate, a stale request", async () => {
    const s = await setup()
    assert.equal((await verifyDeviceCall(await s.call(), s.context({ now: s.grant.expires + 1 }), s.facts)).refusal, "runner-cert-expired")
    const late = now + THREAD_GRANT_MOST_MS
    const fresh = await signRunnerCert({ ...s.cert, at: late - 1_000, expires: late + HOUR - 1_000 }, s.platform)
    const auth = await signDeviceCall({ cert: fresh, grant: s.grant, req: s.request({ at: late }) }, s.runner)
    assert.equal((await verifyDeviceCall(auth, s.context({ now: late }), s.facts)).refusal, "grant-expired")
    const stale = await s.call({ req: s.request({ at: now - REQUEST_SKEW_MS - 1 }) })
    assert.equal((await verifyDeviceCall(stale, s.context(), s.facts)).refusal, "request-stale")
  })

  test("revoked: refused once the device holds the revocation, which only a key on the list signs", async () => {
    const s = await setup()
    const revoke = await signRevoke({ id: crypto.randomUUID(), env, account, device: "mac", grant: s.grant.id, at: now }, s.linux)
    assert.equal(await revokeSigned(revoke, { env, account, live: s.live }), true)
    const stranger = await signer()
    assert.equal(await revokeSigned(await signRevoke({ ...revoke, id: crypto.randomUUID() }, stranger), { env, account, live: s.live }), false)
    s.revoked.add(revoke.grant)
    assert.equal((await verifyDeviceCall(await s.call(), s.context(), s.facts)).refusal, "grant-revoked")
  })

  test("wrong scope, wrong capability, another device's grant", async () => {
    const other = await setup({ kind: "thread", thread: "t-other", label: "Other" })
    assert.equal((await verifyDeviceCall(await other.call(), other.context(), other.facts)).refusal, "scope-mismatch")
    const lookOnly = await setup(undefined, ["computer"])
    assert.equal((await verifyDeviceCall(await lookOnly.call(), lookOnly.context(), lookOnly.facts)).refusal, "capability-missing")
    const s = await setup()
    // The Linux device signs a grant naming the Mac: no device approves for any but itself.
    const forged = await signGrant({ ...s.grant, id: crypto.randomUUID() }, s.linux)
    assert.equal((await verifyDeviceCall(await s.call({ grant: forged }), s.context(), s.facts)).refusal, "grant-invalid")
    const elsewhere = await signGrant({ ...s.grant, id: crypto.randomUUID(), device: "linux" }, s.linux)
    assert.equal((await verifyDeviceCall(await s.call({ grant: elsewhere }), s.context(), s.facts)).refusal, "grant-other-device")
  })

  test("a standing grant covers its Apex and its Fins, for 30 days at most", async () => {
    const s = await setup({ kind: "apex", apex: "apex-1", label: "Release captain" }, ["run"])
    assert.equal((await verifyDeviceCall(await s.call(), s.context(), s.facts)).ok, true)
    await assert.rejects(signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: { kind: "apex", apex: "a", label: "" }, caps: ["run"], at: 0, expires: STANDING_GRANT_MOST_MS + 1 }, s.mac))
    await assert.rejects(signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: { kind: "thread", thread: "t", label: "" }, caps: ["run"], at: 0, expires: THREAD_GRANT_MOST_MS + 1 }, s.mac))
  })

  test("a request signed for another call, device or Thread; a certificate not the platform's; none at all", async () => {
    const s = await setup()
    assert.equal((await verifyDeviceCall(await s.call({ req: s.request({ digest: await callDigest({ other: 1 }) }) }), s.context(), s.facts)).refusal, "request-mismatch")
    assert.equal((await verifyDeviceCall(await s.call({ req: s.request({ device: "linux" }) }), s.context(), s.facts)).refusal, "request-mismatch")
    assert.equal((await verifyDeviceCall(await s.call({ req: s.request({ thread: "t-other" }) }), s.context(), s.facts)).refusal, "request-mismatch")
    const impostor = await signer()
    assert.equal((await verifyDeviceCall(await s.call({ runner: impostor }), s.context(), s.facts)).refusal, "request-signature-invalid")
    const selfMade = await signRunnerCert({ ...s.cert, issuer: { kind: "platform", key: impostor.id } }, impostor)
    assert.equal((await verifyDeviceCall(await s.call({ cert: selfMade }), s.context(), s.facts)).refusal, "runner-cert-invalid")
    assert.equal((await verifyDeviceCall(await s.call(), s.context({ platform: [] }), s.facts)).refusal, "platform-unpinned")
    assert.equal((await verifyDeviceCall(await s.call(), s.context({ account: "acct-2" }), s.facts)).refusal, "runner-cert-elsewhere")
    assert.equal((await verifyDeviceCall(undefined, s.context(), s.facts)).refusal, "auth-missing")
  })

  test("a trusted device's own runner, for its Threads; an untrusted device's refused", async () => {
    const s = await setup({ kind: "thread", thread: "journal-9", label: "On the Linux box" })
    const cert = await signRunnerCert({ env, account, issuer: { kind: "device", key: s.linux.id, device: "linux" }, runner: s.runner.spki, at: now, expires: now + HOUR }, s.linux)
    const req = s.request({ thread: "journal-9", apex: undefined })
    const ok = await verifyDeviceCall(await signDeviceCall({ cert, grant: s.grant, req }, s.runner), s.context(), { ...s.facts, thread: "journal-9" })
    assert.equal(ok.ok, true, ok.why)
    // Its word is for its own Thread: the request names the Thread the call says.
    const lying = await verifyDeviceCall(await signDeviceCall({ cert, grant: s.grant, req: { ...req, nonce: newNonce() } }, s.runner), s.context(), { ...s.facts, thread: "journal-8" })
    assert.equal(lying.refusal, "request-mismatch")
    const stranger = await signer()
    const unlisted = await signRunnerCert({ ...cert, issuer: { kind: "device", key: stranger.id, device: "x" } }, stranger)
    assert.equal((await verifyDeviceCall(await signDeviceCall({ cert: unlisted, grant: s.grant, req: { ...req, nonce: newNonce() } }, s.runner), s.context(), { ...s.facts, thread: "journal-9" })).refusal, "caller-key-unknown")
  })

  test("what each action needs", () => {
    assert.equal(capabilityOf("status"), undefined)
    assert.equal(capabilityOf("exec"), "run")
    assert.equal(capabilityOf("exec-read"), "run")
    assert.equal(capabilityOf("dispatch", { operation: { kind: "command" } }), "run")
    assert.equal(capabilityOf("dispatch", { operation: { kind: "click" } }), "computer")
    assert.equal(capabilityOf("xfer-put"), "files")
    assert.equal(capabilityOf("net-open"), "ports")
    assert.equal(capabilityOf("secret-cookies"), "sign-ins")
    assert.equal(capabilityOf("observe"), "computer")
    assert.equal(capabilityOf("mako:agents-send"), "run")
  })
})

describe("pairing a device with six digits", () => {
  test("both sides compute the same code from both keys and both nonces; a nonce other than the committed one is caught", async () => {
    const fresh = await signer()
    const trusted = await signer()
    const mine = await pairingNonce()
    const theirs = await pairingNonce()
    assert.equal(await pairingRevealed(mine.commit, mine.nonce), true)
    assert.equal(await pairingRevealed(mine.commit, theirs.nonce), false)
    const code = await pairingCode({ newSpki: fresh.spki, trustedSpki: trusted.spki, newNonce: mine.nonce, trustedNonce: theirs.nonce })
    assert.match(code, /^\d{6}$/)
    assert.equal(await pairingCode({ newSpki: fresh.spki, trustedSpki: trusted.spki, newNonce: mine.nonce, trustedNonce: theirs.nonce }), code)
    const swapped = await signer()
    assert.notEqual(await pairingCode({ newSpki: swapped.spki, trustedSpki: trusted.spki, newNonce: mine.nonce, trustedNonce: theirs.nonce }), code)
  })

  test("the account says when trust changed", () => {
    assert.equal(AccountEventSchema.safeParse({ type: "device-trust-changed", revision: 3 }).success, true)
  })
})

test("an explicit Git read is bound to this desktop, account, GitHub identity and repository", async () => {
  const { signDesktopGit, desktopGitSigned, DesktopGitGrantSchema } = await import("../dist/desktop-git.js")
  const { mac, live, linux } = await world()
  const scope = { account, device: "mac", githubId: "1001", repository: "acme/shop" }
  const grant = await signDesktopGit(scope, env, mac, Date.now())
  const key = live.get(mac.id)
  assert.ok(await desktopGitSigned(grant, key))
  assert.ok(!(await desktopGitSigned(grant, live.get(linux.id))))
  for (const change of [{ device: "linux" }, { account: "other" }, { githubId: "1002" }, { repository: "acme/other" }, { nonce: newNonce() }]) {
    assert.ok(!(await desktopGitSigned({ ...grant, ...change }, key)))
  }
  for (const change of [{ v: 2 }, { write: true }, { repository: "acme/*" }, { repository: "acme/.." }]) {
    assert.ok(!DesktopGitGrantSchema.safeParse({ ...grant, ...change }).success)
  }
})

test("a project checkout can prove possession without adding its key to the trusted list", async () => {
  const { DESKTOP_PROJECT_READ, DESKTOP_GIT_READ, DesktopProjectRequestSchema, DesktopGitGrantSchema, signDesktopGit, desktopGitSigned } = await import("../dist/desktop-git.js")
  assert.equal(DESKTOP_PROJECT_READ, "/github-access/project-read")
  assert.equal(DESKTOP_GIT_READ, "/github-access/desktop-read")
  const { live, linux } = await world()
  const desktop = await signer()
  const key = record(desktop, "desktop")
  const grant = await signDesktopGit({ account, device: key.device, githubId: "1001", repository: "acme/shop" }, env, desktop, Date.now())
  const request = DesktopProjectRequestSchema.parse({ grant, key })
  assert.ok(!live.has(key.id))
  assert.ok(await desktopGitSigned(request.grant, request.key))
  assert.ok(!await desktopGitSigned(request.grant, live.get(linux.id)))
  assert.ok(!DesktopGitGrantSchema.safeParse(request).success)
  for (const invalid of [grant, { grant }, { key }, { ...request, trusted: true }, { key, grant: { ...grant, operation: "fetch" } }]) {
    assert.ok(!DesktopProjectRequestSchema.safeParse(invalid).success)
  }
})

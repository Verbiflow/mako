import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, test } from "node:test"
import {
  CarriedAuthSchema, DEVICE_TRUST_OBJECT_BYTES, HybridSigSchema, DeviceCallAuthSchema, DeviceTrustSchema, GrantSchema, KeyEntrySchema, ML_DSA_CONTEXT, MemoryNonceBook,
  PairingStartSchema, RUNNER_CERT_MOST_MS, RevokeSchema, RunnerCertAnswerSchema, RunnerCertSchema, THREAD_GRANT_MOST_MS,
  callDigest, carriedAuth, carry, grantSigned, hybridBytes, keyEntryHash, keyIdOf, mlDsaHalf, mlDsaSpkiOfRaw, newKeyPair, newMlDsaPkcs8, newNonce,
  newBrowserSigner, newRunnerSigner, pairingCode, possessionProof, possessionProven, readKeyList, revokeSigned, seal, sealed, signDeviceCall, signGrant, signKeyEntry,
  signRevoke, signRunnerCert, signedBytes, softwareSigner, toBase64Url, fromBase64Url, verifyDeviceCall, verifyMlDsa,
} from "../dist/device-trust.js"
import { APEX_FIN_CALL_BYTES } from "../dist/apex-cloud.js"
import { DeviceControlCallSchema } from "../dist/device-control.js"

/*
 * Hybrid device trust (`device-trust.ts`): ECDSA P-256 and ML-DSA-65 over the same bytes, each half needed. Every key
 * here is a throwaway one made by the test.
 */

const env = "https://gateway.example"
const account = "acct-1"
const HOUR = 3_600_000
const now = 1_800_000_000_000
const p256 = async () => softwareSigner(await newKeyPair())
const hybrid = async () => softwareSigner(await newKeyPair(), await mlDsaHalf(await newMlDsaPkcs8()))
const record = (key, device, name = device) => ({ id: key.id, spki: key.spki, device, name, posture: "keychain", ...(key.mldsa && { mldsa: { spki: key.mldsa.spki, posture: "keychain" } }) })
const v1 = JSON.parse(readFileSync(new URL("./fixtures/device-trust-v1.json", import.meta.url), "utf8"))

/** The same object with its signature's one half replaced by that half's signature of other bytes. */
async function otherHalf(signer, half) {
  const other = await seal(signer, "grant", { other: true })
  return (sig) => ({ ...sig, [half]: other[half] })
}

async function hybridWorld() {
  const mac = await hybrid()
  const linux = await hybrid()
  const genesis = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key: record(mac, "mac"), at: 1 }, mac)
  const add = await signKeyEntry({ env, account, seq: 1, prev: await keyEntryHash(genesis), op: "add", key: record(linux, "linux"), at: 2 }, mac, linux)
  const read = await readKeyList([genesis, add], { env, account })
  assert.ok(read.ok, read.why)
  return { mac, linux, genesis, add, live: read.live }
}

describe("hybrid signatures", () => {
  test("a browser's WebCrypto key pair signs for the native verifier without exporting a private key", async t => {
    const exported = t.mock.method(crypto.subtle, "exportKey")
    const generated = t.mock.method(crypto.subtle, "generateKey")
    const browser = await newBrowserSigner()
    assert.ok(browser.mldsa)
    assert.equal(generated.mock.callCount(), 2)
    for (const call of generated.mock.calls) assert.equal(call.arguments[1], false)
    for (const call of exported.mock.calls) assert.equal(call.arguments[1].type, "public")
    const value = { scope: "fixture" }
    const sig = await seal(browser, "reader-offer", value)
    assert.ok(await sealed(browser, sig, "reader-offer", value))
    assert.equal(await sealed(browser, sig, "reader-answer", value), false)
  })

  test("a hybrid key signs both halves of the same bytes, and verifies only with both", async () => {
    const key = await hybrid()
    assert.equal(key.id, await keyIdOf(key.spki, key.mldsa.spki))
    assert.notEqual(key.id, await keyIdOf(key.spki), "the same P-256 half without its ML-DSA one is another key")
    const value = { kind: "grant", v: 2, hello: "world" }
    const sig = await seal(key, "grant", value)
    assert.deepEqual(HybridSigSchema.parse(sig), sig)
    assert.equal(fromBase64Url(sig.mldsa).length, 3_309)
    assert.equal(await sealed(key, sig, "grant", value), true)
    // Both halves are of the hybrid bytes; the ML-DSA half under the hybrid context.
    const bytes = hybridBytes("grant", value)
    assert.equal(await verifyMlDsa(key.mldsa.spki, sig.mldsa, bytes), true)
    assert.equal(await sealed(key, sig, "grant", { ...value, hello: "there" }), false)
    assert.equal(await sealed(key, sig, "revoke", value), false, "an object's kind is signed")
  })

  test("tampering either half alone is refused", async () => {
    const key = await hybrid()
    const value = { kind: "grant", v: 2, n: 1 }
    const sig = await seal(key, "grant", value)
    assert.equal(await sealed(key, (await otherHalf(key, "p256"))(sig), "grant", value), false, "a P-256 half of other bytes")
    assert.equal(await sealed(key, (await otherHalf(key, "mldsa"))(sig), "grant", value), false, "an ML-DSA half of other bytes")
    const flip = (text) => text.slice(0, 10) + (text[10] === "A" ? "B" : "A") + text.slice(11)
    assert.equal(await sealed(key, { ...sig, p256: flip(sig.p256) }, "grant", value), false)
    assert.equal(await sealed(key, { ...sig, mldsa: flip(sig.mldsa) }, "grant", value), false)
    // Another key's ML-DSA half beside this key's P-256 half.
    const stranger = await hybrid()
    assert.equal(await sealed(key, { ...sig, mldsa: (await seal(stranger, "grant", value)).mldsa }, "grant", value), false)
  })

  test("a downgrade is refused: a hybrid key's object signed P-256 alone, or its key without its ML-DSA half", async () => {
    const key = await hybrid()
    const value = { kind: "grant", v: 2, n: 1 }
    const sig = await seal(key, "grant", value)
    // The P-256 half alone, as a P-256 key's signature.
    assert.equal(await sealed(key, sig.p256, "grant", value), false)
    const p256Only = await softwareSigner(await newKeyPair())
    assert.equal(await sealed(key, await seal({ ...key, sign: key.sign, mldsa: undefined }, "grant", value), "grant", value), false)
    assert.equal(await sealed(key, await seal(p256Only, "grant", value), "grant", value), false)
    // Neither half verifies in a P-256 context: the hybrid bytes start `mako-device-trust/2`.
    assert.equal(await sealed({ spki: key.spki }, sig.p256, "grant", value), false)
    assert.equal(await verifyMlDsa(key.mldsa.spki, sig.mldsa, signedBytes("grant", value)), false)
    // ...nor the ML-DSA half without the hybrid context.
    const node = await import("node:crypto")
    const bare = node.verify(null, hybridBytes("grant", value), node.createPublicKey({ key: Buffer.from(fromBase64Url(key.mldsa.spki)), format: "der", type: "spki" }), Buffer.from(fromBase64Url(sig.mldsa)))
    assert.equal(bare, false)
    assert.equal(ML_DSA_CONTEXT, "mako-device-trust/2 ecdsa-p256+ml-dsa-65")
  })

  test("a list entry, grant, revocation and pairing of a hybrid key are v2, and a v1 one may carry no hybrid part", async () => {
    const w = await hybridWorld()
    assert.equal(w.genesis.v, 2)
    assert.deepEqual(KeyEntrySchema.parse(w.add), w.add)
    const grant = await signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: { kind: "thread", thread: "t", label: "l" }, caps: ["run"], at: now, expires: now + HOUR }, w.mac)
    assert.equal(grant.v, 2)
    assert.deepEqual(GrantSchema.parse(grant), grant)
    assert.equal(await grantSigned(grant, { env, account, device: "mac", key: w.live.get(w.mac.id) }), true)
    // Dropping the ML-DSA half of a hybrid key's grant: refused by the schema as v2, and by the key as v1.
    assert.equal(GrantSchema.safeParse({ ...grant, sig: grant.sig.p256 }).success, false)
    const asV1 = { ...grant, v: 1, sig: grant.sig.p256 }
    assert.equal(GrantSchema.safeParse(asV1).success, true)
    assert.equal(await grantSigned(asV1, { env, account, device: "mac", key: w.live.get(w.mac.id) }), false)
    // The key without its ML-DSA half isn't the list's key.
    assert.equal(await grantSigned(grant, { env, account, device: "mac", key: { id: w.mac.id, spki: w.mac.spki } }), false)
    assert.equal(KeyEntrySchema.safeParse({ ...w.add, v: 1 }).success, false, "a v1 entry carries no hybrid part")
    const revoke = await signRevoke({ id: crypto.randomUUID(), env, account, device: "mac", grant: grant.id, at: now }, w.linux)
    assert.deepEqual(RevokeSchema.parse(revoke), revoke)
    assert.equal(await revokeSigned(revoke, { env, account, live: w.live }), true)
    assert.equal(await revokeSigned({ ...revoke, v: 1, sig: revoke.sig.p256 }, { env, account, live: w.live }), false)
    const start = { id: crypto.randomUUID(), key: record(w.linux, "linux"), proof: await possessionProof(env, account, record(w.linux, "linux"), w.linux), commit: "A".repeat(43) }
    assert.deepEqual(PairingStartSchema.parse(start), start)
    assert.equal(await possessionProven(env, account, start.key, start.proof), true)
    assert.equal(await possessionProven(env, account, start.key, start.proof.p256), false)
    assert.equal(DeviceTrustSchema.safeParse({ keys: [w.genesis, w.add], grants: [grant], revokes: [revoke], pairings: [], revision: 3 }).success, true)
  })

  test("a list whose hybrid key's ML-DSA half was dropped, or whose entry's signature was, doesn't verify", async () => {
    const w = await hybridWorld()
    const { mldsa: _dropped, ...bare } = w.add.key
    assert.match((await readKeyList([w.genesis, { ...w.add, key: bare }], { env, account })).why, /ID isn't its own/)
    assert.match((await readKeyList([w.genesis, { ...w.add, key: { ...bare, id: await keyIdOf(bare.spki) } }], { env, account })).why, /doesn't verify/)
    assert.match((await readKeyList([w.genesis, { ...w.add, sig: w.add.sig.p256 }], { env, account })).why, /doesn't verify/)
    assert.match((await readKeyList([w.genesis, { ...w.add, proof: w.add.proof.p256 }], { env, account })).why, /holder didn't sign/)
    assert.match((await readKeyList([w.genesis, { ...w.add, proof: (await otherHalf(w.linux, "mldsa"))(w.add.proof) }], { env, account })).why, /holder didn't sign/)
  })
})

describe("objects signed before hybrid signatures", () => {
  test("still verify: the list, a grant, a revocation, a pairing's proof, a cloud's and a device's call", async () => {
    const list = await readKeyList(v1.keys, { env: v1.env, account: v1.account })
    assert.ok(list.ok, list.why)
    for (const entry of v1.keys) assert.deepEqual(KeyEntrySchema.parse(entry), entry)
    const [mac, linux] = v1.keys.map((entry) => entry.key)
    assert.equal(await grantSigned(GrantSchema.parse(v1.grant), { env: v1.env, account: v1.account, device: "mac", key: mac }), true)
    assert.equal(await revokeSigned(RevokeSchema.parse(v1.revoke), { env: v1.env, account: v1.account, live: list.live }), true)
    assert.equal(await possessionProven(v1.env, v1.account, v1.pairing.key, v1.pairing.proof), true)
    const context = { env: v1.env, account: v1.account, device: "mac", own: mac, platform: [{ spki: v1.platform }], live: list.live, revoked: () => false, nonces: new MemoryNonceBook(() => v1.now), now: v1.now }
    const cloud = await verifyDeviceCall(DeviceCallAuthSchema.parse(v1.auth), context, { action: "exec", digest: v1.digest, needs: "run" })
    assert.equal(cloud.ok, true, cloud.why)
    const device = await verifyDeviceCall(DeviceCallAuthSchema.parse(v1.deviceAuth), context, { action: "exec", digest: v1.digest, needs: "run", thread: "t-linux" })
    assert.equal(device.ok, false)
    assert.equal(device.refusal, "scope-mismatch", "checked through to its grant, which is another Thread's")
    assert.equal(linux.device, "linux")
    // A v1 object is what this build makes too, byte for byte, when every key in it is P-256.
    const { kind: _kind, v: _v, sig: _sig, key: _key, ...body } = v1.grant
    const again = await signGrant(body, await p256())
    assert.equal(again.v, 1)
    assert.equal(HybridSigSchema.safeParse(again.sig).success, false)
  })

  test("a mixed list: old keys beside upgraded ones, each signing its own way", async () => {
    const mac = await p256()
    const linux = await p256()
    const genesis = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key: record(mac, "mac"), at: 1 }, mac)
    const add = await signKeyEntry({ env, account, seq: 1, prev: await keyEntryHash(genesis), op: "add", key: record(linux, "linux"), at: 2 }, mac, linux)
    assert.equal(genesis.v, 1)
    assert.equal(add.v, 1)
    // Linux moves to a hybrid key: its old key signs the rotation, both halves of its new one prove it.
    const linux2 = await hybrid()
    const rotate = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(add), op: "rotate", key: record(linux2, "linux"), at: 3 }, linux, linux2)
    assert.equal(rotate.v, 2)
    assert.equal(HybridSigSchema.safeParse(rotate.sig).success, false, "signed by the old P-256 key alone")
    assert.equal(HybridSigSchema.safeParse(rotate.proof).success, true, "proven by both halves of the new one")
    // A third device joins, signed in by the Mac's old key: a P-256 key may vouch for a hybrid one.
    const phone = await hybrid()
    const join = await signKeyEntry({ env, account, seq: 3, prev: await keyEntryHash(rotate), op: "add", key: record(phone, "phone"), at: 4 }, mac, phone)
    const list = [genesis, add, rotate, join]
    const read = await readKeyList(list, { env, account })
    assert.ok(read.ok, read.why)
    assert.deepEqual([...read.live.keys()].sort(), [mac.id, linux2.id, phone.id].sort())
    assert.equal(read.ever.has(linux.id), true)
    assert.equal(DeviceTrustSchema.safeParse({ keys: list, grants: [], revokes: [], pairings: [], revision: 4 }).success, true)
    // Once rotated, the old key signs nothing the list takes; the new one signs both halves or nothing.
    const byOld = await signKeyEntry({ env, account, seq: 4, prev: read.head, op: "remove", key: record(phone, "phone"), at: 5 }, linux)
    assert.match((await readKeyList([...list, byOld], { env, account })).why, /rotated out/)
    const byNew = await signKeyEntry({ env, account, seq: 4, prev: read.head, op: "remove", key: record(phone, "phone"), at: 5 }, linux2)
    assert.ok((await readKeyList([...list, byNew], { env, account })).ok)
    assert.match((await readKeyList([...list, { ...byNew, sig: byNew.sig.p256 }], { env, account })).why, /doesn't verify/)
    // A hybrid key never vouches for a key without an ML-DSA half: not by `add`, not by rotating back.
    const plain = await p256()
    const addPlain = await signKeyEntry({ env, account, seq: 4, prev: read.head, op: "add", key: record(plain, "tablet"), at: 5 }, linux2, plain)
    assert.match((await readKeyList([...list, addPlain], { env, account })).why, /vouching for one without/)
    const back = await signKeyEntry({ env, account, seq: 4, prev: read.head, op: "rotate", key: record(plain, "linux"), at: 5 }, linux2, plain)
    assert.match((await readKeyList([...list, back], { env, account })).why, /vouching for one without/)
    // Grants by each: the Mac's v1, the Linux box's v2, each checked against its own key on the list.
    const scope = { kind: "thread", thread: "t", label: "l" }
    const macGrant = await signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope, caps: ["run"], at: now, expires: now + HOUR }, mac)
    const linuxGrant = await signGrant({ id: crypto.randomUUID(), env, account, device: "linux", scope, caps: ["run"], at: now, expires: now + HOUR }, linux2)
    assert.equal(macGrant.v, 1)
    assert.equal(linuxGrant.v, 2)
    assert.equal(await grantSigned(macGrant, { env, account, device: "mac", key: read.live.get(mac.id) }), true)
    assert.equal(await grantSigned(linuxGrant, { env, account, device: "linux", key: read.live.get(linux2.id) }), true)
    // The Linux box's grants from before its rotation were its old key's: they no longer check against its key.
    const oldGrant = await signGrant({ id: crypto.randomUUID(), env, account, device: "linux", scope, caps: ["run"], at: now, expires: now + HOUR }, linux)
    assert.equal(await grantSigned(oldGrant, { env, account, device: "linux", key: read.live.get(linux2.id) }), false)
  })
})

describe("runners and calls, hybrid", () => {
  async function cloud({ pins, issuer, runner }) {
    const w = await hybridWorld()
    const grant = await signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: { kind: "thread", thread: "t-cloud", label: "Fix it" }, caps: ["run"], at: now - HOUR, expires: now + THREAD_GRANT_MOST_MS - HOUR }, w.mac)
    const cert = await signRunnerCert({ env, account, issuer: { kind: "platform", key: issuer.id }, runner: runner.spki, ...(runner.mldsa && { runnerMldsa: runner.mldsa.spki }), thread: "t-cloud", machine: "m-1", at: now - 60_000, expires: now - 60_000 + RUNNER_CERT_MOST_MS }, issuer)
    const digest = await callDigest({ command: "ls" })
    const req = (over = {}) => ({ device: "mac", thread: "t-cloud", action: "exec", digest, nonce: newNonce(), at: now, ...over })
    const context = (over = {}) => ({ env, account, device: "mac", own: w.live.get(w.mac.id), platform: pins.map((key) => ({ spki: key.spki, ...(key.mldsa && { mldsa: { spki: key.mldsa.spki } }) })), live: w.live, revoked: () => false, nonces: new MemoryNonceBook(() => now), now, ...over })
    const facts = { action: "exec", digest, needs: "run" }
    return { ...w, grant, cert, req, context, facts, runner }
  }

  test("a hybrid platform key's certificate on a hybrid runner, against a hybrid pin", async () => {
    const platform = await hybrid()
    const s = await cloud({ pins: [platform], issuer: platform, runner: await newRunnerSigner() })
    assert.equal(s.cert.v, 2)
    assert.deepEqual(RunnerCertSchema.parse(s.cert), s.cert)
    const auth = await signDeviceCall({ cert: s.cert, grant: s.grant, req: s.req() }, s.runner)
    assert.equal(auth.v, 2)
    assert.deepEqual(DeviceCallAuthSchema.parse(auth), auth)
    const verdict = await verifyDeviceCall(auth, s.context(), s.facts)
    assert.equal(verdict.ok, true, verdict.why)
    // The request's P-256 half alone, by the hybrid runner: refused.
    const thin = { ...auth, sig: auth.sig.p256 }
    assert.equal((await verifyDeviceCall(thin, s.context(), s.facts)).refusal, "request-signature-invalid")
    // Either half of the certificate tampered: refused.
    for (const half of ["p256", "mldsa"]) {
      const cert = { ...s.cert, sig: (await otherHalf(platform, half))(s.cert.sig) }
      assert.equal((await verifyDeviceCall(await signDeviceCall({ cert, grant: s.grant, req: s.req() }, s.runner), s.context(), s.facts)).refusal, "runner-cert-invalid", half)
    }
  })

  test("a cloud with an ML-DSA pin refuses a P-256 certificate, even from its own pinned P-256 key", async () => {
    const old = await p256()
    const platform = await hybrid()
    const runner = await newRunnerSigner(false)
    const s = await cloud({ pins: [old, platform], issuer: old, runner })
    assert.equal(s.cert.v, 1)
    const auth = await signDeviceCall({ cert: s.cert, grant: s.grant, req: s.req() }, runner)
    const refused = await verifyDeviceCall(auth, s.context(), s.facts)
    assert.equal(refused.refusal, "runner-cert-invalid")
    assert.match(refused.why, /hybrid platform key/)
    // The same certificate, where only the P-256 key is pinned (a build before the cloud's hybrid key): taken.
    assert.equal((await verifyDeviceCall(await signDeviceCall({ cert: s.cert, grant: s.grant, req: s.req() }, runner), s.context({ platform: [{ spki: old.spki }] }), s.facts)).ok, true)
  })

  test("a hybrid issuer certifies only hybrid runners, and a hand-made certificate saying otherwise is refused", async () => {
    const platform = await hybrid()
    const runner = await newRunnerSigner(false)
    await assert.rejects(signRunnerCert({ env, account, issuer: { kind: "platform", key: platform.id }, runner: runner.spki, thread: "t", at: now, expires: now + HOUR }, platform), /hybrid runner/)
    const s = await cloud({ pins: [platform], issuer: platform, runner: await newRunnerSigner() })
    const { runnerMldsa: _gone, sig: _sig, ...rest } = s.cert
    const unsigned = { ...rest, runner: runner.spki }
    const forged = { ...unsigned, sig: await seal(platform, "runner", unsigned) }
    const verdict = await verifyDeviceCall(await signDeviceCall({ cert: forged, grant: s.grant, req: s.req() }, runner), s.context(), s.facts)
    assert.equal(verdict.refusal, "runner-cert-invalid")
    assert.match(verdict.why, /without an ML-DSA half/)
  })

  test("a hybrid device's own runner, for its Threads", async () => {
    const s = await cloud({ pins: [], issuer: await hybrid(), runner: await newRunnerSigner() })
    const cert = await signRunnerCert({ env, account, issuer: { kind: "device", key: s.linux.id, device: "linux" }, runner: s.runner.spki, runnerMldsa: s.runner.mldsa.spki, at: now, expires: now + HOUR }, s.linux)
    const grant = await signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: { kind: "thread", thread: "j-9", label: "l" }, caps: ["run"], at: now, expires: now + HOUR }, s.mac)
    const ok = await verifyDeviceCall(await signDeviceCall({ cert, grant, req: s.req({ thread: "j-9" }) }, s.runner), s.context(), { ...s.facts, thread: "j-9" })
    assert.equal(ok.ok, true, ok.why)
    // Its certificate signed by its P-256 half alone, as a v1 one: refused, its key being hybrid on the list.
    const { runnerMldsa: _gone, ...plain } = cert
    const thin = { ...plain, v: 1, runner: (await newRunnerSigner(false)).spki }
    thin.sig = await s.linux.sign(signedBytes("runner", thin))
    assert.equal((await verifyDeviceCall(await signDeviceCall({ cert: thin, grant, req: s.req({ thread: "j-9" }) }, s.runner), s.context(), { ...s.facts, thread: "j-9" })).refusal, "runner-cert-invalid")
  })

  test("a call carries a hybrid auth under `hybrid`, a P-256 one under `auth`, and the device checks the hybrid one", async () => {
    const platform = await hybrid()
    const s = await cloud({ pins: [platform], issuer: platform, runner: await newRunnerSigner() })
    const hybridAuth = await signDeviceCall({ cert: s.cert, grant: s.grant, req: s.req() }, s.runner)
    const old = await p256()
    const legacyCert = await signRunnerCert({ env, account, issuer: { kind: "platform", key: old.id }, runner: s.runner.spki, thread: "t-cloud", machine: "m-1", at: now, expires: now + HOUR }, old)
    const legacyAuth = await signDeviceCall({ cert: legacyCert, req: s.req() }, { ...s.runner, mldsa: undefined })
    assert.equal(legacyAuth.v, 1)
    assert.deepEqual(RunnerCertAnswerSchema.parse({ cert: s.cert, legacy: legacyCert }), { cert: s.cert, legacy: legacyCert })
    assert.equal(RunnerCertAnswerSchema.safeParse({ cert: s.cert, legacy: s.cert }).success, false)
    const carried = carry(legacyAuth, hybridAuth)
    const pins = [{ spki: platform.spki, mldsa: { spki: platform.mldsa.spki } }]
    assert.deepEqual(Object.keys(carried).sort(), ["auth", "hybrid"])
    assert.equal(carriedAuth(carried, pins), hybridAuth)
    assert.equal(carriedAuth({ auth: legacyAuth }, pins), legacyAuth)
    assert.equal(CarriedAuthSchema.safeParse(carried).success, true)
    assert.equal(CarriedAuthSchema.safeParse({ auth: hybridAuth }).success, false, "never a hybrid auth where older builds read")
    assert.equal(DeviceControlCallSchema.safeParse({ device: "mac", caller: { thread: "j", label: "l", tier: "full", ...carried }, command: { action: "exec" } }).success, true)
    // Strip `hybrid` and what's left is P-256, which a device pinning a hybrid key refuses.
    assert.equal((await verifyDeviceCall(carriedAuth({ auth: legacyAuth }, pins), s.context({ platform: [{ spki: old.spki }, { spki: platform.spki, mldsa: { spki: platform.mldsa.spki } }] }), s.facts)).refusal, "runner-cert-invalid")
  })

  test("mixed trust: a device pinning P-256 alone takes the cloud's P-256 certificate beside a hybrid one; one pinning a hybrid key takes only the hybrid one", async () => {
    const old = await p256()
    const platform = await hybrid()
    const p256Pins = [{ spki: old.spki }]
    const hybridPins = [{ spki: old.spki }, { spki: platform.spki, mldsa: { spki: platform.mldsa.spki } }]
    // The device's key and grant are hybrid; its build pins the cloud's P-256 key alone (as production does today), or its hybrid one too.
    const s = await cloud({ pins: [old], issuer: platform, runner: await newRunnerSigner() })
    const legacyCert = await signRunnerCert({ env, account, issuer: { kind: "platform", key: old.id }, runner: s.runner.spki, thread: "t-cloud", machine: "m-1", at: now - 60_000, expires: now - 60_000 + RUNNER_CERT_MOST_MS }, old)
    const p256Runner = { ...s.runner, mldsa: undefined }
    // With a hybrid grant, the P-256 auth carries no grant (it stays v1); the device takes the grant from the hybrid one.
    const carried = carry(await signDeviceCall({ cert: legacyCert, req: s.req() }, p256Runner), await signDeviceCall({ cert: s.cert, grant: s.grant, req: s.req() }, s.runner))
    assert.equal(carried.auth.v, 1)
    const onOld = await verifyDeviceCall(carriedAuth(carried, p256Pins), s.context(), s.facts)
    assert.equal(onOld.ok, true, onOld.why)
    assert.equal(onOld.grant?.id, s.grant.id, "the hybrid auth's grant serves beside the P-256 certificate")
    const onNew = await verifyDeviceCall(carriedAuth(carried, hybridPins), s.context({ platform: hybridPins }), s.facts)
    assert.equal(onNew.ok, true, onNew.why)
    assert.equal(onNew.cert.v, 2, "the hybrid certificate, where a hybrid key is pinned")
    // Downgrade protection stays: with a hybrid pin, the P-256 auth alone is refused, and never chosen beside a hybrid one.
    assert.equal((await verifyDeviceCall(carriedAuth({ auth: carried.auth }, hybridPins), s.context({ platform: hybridPins }), s.facts)).refusal, "runner-cert-invalid")
    const broken = { ...carried.hybrid, sig: { ...carried.hybrid.sig, mldsa: carried.hybrid.cert.sig.mldsa } }
    assert.equal(carriedAuth({ auth: carried.auth, hybrid: broken }, hybridPins), broken)
    assert.equal((await verifyDeviceCall(carriedAuth({ auth: carried.auth, hybrid: broken }, hybridPins), s.context({ platform: hybridPins }), s.facts)).refusal, "request-signature-invalid")
    // A grant the P-256 auth carries itself is the one checked.
    const v1Grant = await signGrant({ id: crypto.randomUUID(), env, account, device: "mac", scope: { kind: "thread", thread: "t-cloud", label: "Fix it" }, caps: ["run"], at: now - HOUR, expires: now + HOUR }, await p256())
    assert.equal(carriedAuth(carry(await signDeviceCall({ cert: legacyCert, grant: v1Grant, req: s.req() }, p256Runner), carried.hybrid), p256Pins).grant.id, v1Grant.id)
    // One carried: that one, whatever is pinned.
    assert.equal(carriedAuth({ hybrid: carried.hybrid }, p256Pins), carried.hybrid)
    assert.equal(carriedAuth({ auth: carried.auth }, p256Pins), carried.auth)
    assert.equal(carriedAuth({}, p256Pins), undefined)
  })

  test("a device's own runner is checked against the person's list, whatever platform keys are pinned", async () => {
    const s = await cloud({ pins: [], issuer: await hybrid(), runner: await newRunnerSigner() })
    const cert = await signRunnerCert({ env, account, issuer: { kind: "device", key: s.linux.id, device: "linux" }, runner: s.runner.spki, runnerMldsa: s.runner.mldsa.spki, at: now, expires: now + HOUR }, s.linux)
    const hybridAuth = await signDeviceCall({ cert, req: s.req({ thread: "j-9" }) }, s.runner)
    const p256Key = await p256()
    const p256Runner = await newRunnerSigner(false)
    const p256Cert = await signRunnerCert({ env, account, issuer: { kind: "device", key: p256Key.id, device: "linux" }, runner: p256Runner.spki, at: now, expires: now + HOUR }, p256Key)
    const p256Auth = await signDeviceCall({ cert: p256Cert, req: s.req({ thread: "j-9" }) }, p256Runner)
    assert.equal(carriedAuth({ auth: p256Auth, hybrid: hybridAuth }, []), hybridAuth)
  })
})

describe("keys rotated out", () => {
  test("a revocation a key signed before it was rotated out still verifies; one it signs after doesn't, nor any list entry", async () => {
    const mac = await p256()
    const linux = await hybrid()
    const genesis = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key: record(mac, "mac"), at: 1 }, mac)
    const add = await signKeyEntry({ env, account, seq: 1, prev: await keyEntryHash(genesis), op: "add", key: record(linux, "linux"), at: 2 }, mac, linux)
    const grant = crypto.randomUUID()
    // The Mac revokes one of the Linux box's grants with its P-256 key, then moves to a hybrid key.
    const before = await signRevoke({ id: crypto.randomUUID(), env, account, device: "linux", grant, at: now }, mac)
    const mac2 = await hybrid()
    const rotate = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(add), op: "rotate", key: record(mac2, "mac"), at: now + 1_000 }, mac, mac2)
    const read = await readKeyList([genesis, add, rotate], { env, account })
    assert.ok(read.ok, read.why)
    assert.equal(read.live.has(mac.id), false)
    assert.equal(read.retired.get(mac.id)?.at, now + 1_000, "retired as of its rotation")
    assert.equal(read.retired.get(mac.id)?.key.id, mac.id)
    // A device that was offline through both reads the revocation as made: its signer was the Mac's key then.
    assert.equal(await revokeSigned(before, { env, account, live: read.live, retired: read.retired }), true)
    // Signed after the rotation, by the key rotated out: refused.
    const after = await signRevoke({ id: crypto.randomUUID(), env, account, device: "linux", grant, at: now + 2_000 }, mac)
    assert.equal(await revokeSigned(after, { env, account, live: read.live, retired: read.retired }), false)
    // Without what was retired, only live keys count (an older caller's view).
    assert.equal(await revokeSigned(before, { env, account, live: read.live }), false)
    // A key rotated out never signs a list entry again.
    const third = await hybrid()
    const byRetired = await signKeyEntry({ env, account, seq: 3, prev: read.head, op: "add", key: record(third, "phone"), at: now }, mac, third)
    assert.match((await readKeyList([genesis, add, rotate, byRetired], { env, account })).why, /rotated out/)
    // A key removed is not retired: what it signed goes with it.
    const remove = await signKeyEntry({ env, account, seq: 3, prev: read.head, op: "remove", key: record(linux, "linux"), at: now + 3_000 }, mac2)
    const removed = await readKeyList([genesis, add, rotate, remove], { env, account })
    assert.ok(removed.ok, removed.why)
    assert.equal(removed.retired.has(linux.id), false)
  })
})

describe("ML-DSA-65 in each runtime", () => {
  /** Runs `work` as a runtime without Node's `node:crypto`: a non-Node WebCrypto runtime. */
  async function asWebCrypto(work) {
    const own = process.getBuiltinModule
    process.getBuiltinModule = undefined
    try {
      return await work()
    } finally {
      process.getBuiltinModule = own
    }
  }

  test("Node's node:crypto and WebCrypto make, sign and verify the same format, each the other's", async () => {
    const pkcs8 = await newMlDsaPkcs8()
    const viaNode = await mlDsaHalf(pkcs8)
    const viaWeb = await asWebCrypto(() => mlDsaHalf(pkcs8))
    assert.equal(viaWeb.spki, viaNode.spki)
    const bytes = new TextEncoder().encode("the same bytes")
    const context = new TextEncoder().encode(ML_DSA_CONTEXT)
    const nodeSig = await viaNode.sign(bytes, context)
    const webSig = await asWebCrypto(() => viaWeb.sign(bytes, context))
    assert.equal(await asWebCrypto(() => verifyMlDsa(viaNode.spki, nodeSig, bytes)), true)
    assert.equal(await verifyMlDsa(viaWeb.spki, webSig, bytes), true)
    const webPkcs8 = await asWebCrypto(() => newMlDsaPkcs8())
    assert.equal((await mlDsaHalf(webPkcs8)).spki, (await asWebCrypto(() => mlDsaHalf(webPkcs8))).spki)
    // A raw public key, as CryptoKit gives it, is the SPKI's tail.
    const raw = toBase64Url(fromBase64Url(viaNode.spki).slice(22))
    assert.equal(mlDsaSpkiOfRaw(raw), viaNode.spki)
    assert.equal(await verifyMlDsa("AAAA", nodeSig, bytes), false)
    assert.equal(await verifyMlDsa(viaNode.spki, "AAAA", bytes), false)
  })
})

describe("sizes", () => {
  test("every hybrid object a device posts fits the account's limit, and a call's auth fits its envelopes", async (t) => {
    const w = await hybridWorld()
    const long = "N".repeat(200)
    const fresh = await hybrid()
    const rotate = await signKeyEntry({ env, account, seq: 2, prev: await keyEntryHash(w.add), op: "rotate", key: { ...record(fresh, "linux", long), device: "d".repeat(200) }, at: now }, w.linux, fresh)
    const grant = await signGrant({ id: crypto.randomUUID(), env, account, device: "d".repeat(200), scope: { kind: "apex", apex: "a".repeat(200), label: long }, caps: ["run", "files", "ports", "computer", "sign-ins"], at: now, expires: now + HOUR, renews: crypto.randomUUID() }, w.mac)
    const revoke = await signRevoke({ id: crypto.randomUUID(), env, account, device: "d".repeat(200), grant: grant.id, at: now }, w.mac)
    const start = { id: crypto.randomUUID(), key: rotate.key, proof: rotate.proof, commit: "A".repeat(43) }
    const runner = await newRunnerSigner()
    const cert = await signRunnerCert({ env, account, issuer: { kind: "platform", key: w.mac.id }, runner: runner.spki, runnerMldsa: runner.mldsa.spki, thread: "t".repeat(200), apex: "a".repeat(200), machine: "m".repeat(200), at: now, expires: now + HOUR }, w.mac)
    const auth = await signDeviceCall({ cert, grant, req: { device: "d".repeat(200), thread: "t".repeat(200), apex: "a".repeat(200), action: "x".repeat(64), digest: "A".repeat(43), nonce: newNonce(), at: now } }, runner)
    const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength
    const sizes = { rotate: bytes(rotate), grant: bytes(grant), revoke: bytes(revoke), pairing: bytes(start), cert: bytes(cert), auth: bytes(auth) }
    t.diagnostic(`hybrid sizes (bytes of JSON, longest fields): ${JSON.stringify(sizes)}`)
    for (const [what, size] of Object.entries(sizes).filter(([what]) => what !== "auth" && what !== "cert")) assert.ok(size <= DEVICE_TRUST_OBJECT_BYTES, `${what}: ${size}`)
    // An Apex's relayed call is at most 64 KiB, its message's text 4,000 characters (up to 16,000 bytes) beside it.
    assert.ok(sizes.auth + 16_000 + 1_024 < APEX_FIN_CALL_BYTES, `auth ${sizes.auth}`)
  })
})

describe("pairing, hybrid", () => {
  test("the six digits cover both keys' ML-DSA halves", async () => {
    const parts = { newSpki: "a".repeat(91), trustedSpki: "b".repeat(91), newNonce: "n".repeat(43), trustedNonce: "m".repeat(43) }
    const plain = await pairingCode(parts)
    const withPq = await pairingCode({ ...parts, newMldsa: "c".repeat(2632), trustedMldsa: "d".repeat(2632) })
    assert.notEqual(withPq, plain)
    assert.notEqual(await pairingCode({ ...parts, newMldsa: "c".repeat(2632), trustedMldsa: "e".repeat(2632) }), withPq)
    assert.equal(await pairingCode({ ...parts, newMldsa: undefined, trustedMldsa: undefined }), plain)
  })
})

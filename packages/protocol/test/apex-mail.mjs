import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { createFakeGateway } from "../dist/fake-gateway.js"
import { Payload } from "../dist/payload.js"
import { decodeRuntimeFrame, encodeRuntimeFrame } from "../dist/wire.js"
import { APEX_MAIL_LINK_VERSION, LINK_VERSION, SUPPORTED_VERSIONS } from "../dist/version.js"
import {
  APEX_MAIL_ASKS_PER_CHAIN, APEX_MAIL_CAPABILITY, APEX_MAIL_HELD, APEX_MAIL_HOPS, APEX_MAIL_KEPT_MS, APEX_MAIL_OP, APEX_MAIL_PAIR_PER_DAY, APEX_MAIL_PAIR_PER_HOUR, APEX_MAIL_PATH, APEX_MAIL_SENDER_PER_HOUR,
  ApexMailAnswerSchema, ApexMailDeliverySchema, ApexMailSchema,
  admitApexMail, apexMailAckWord, apexMailAddressee, apexMailChainAfter, apexMailDisposal, apexMailIdOf, apexMailRefusalText, apexMailSessionOf, apexMailShare, machineMailPath, takesApexMail,
} from "../dist/apex-mail.js"

const ACCOUNT = "99999999-9999-4999-8999-999999999999"
const mobile = { session: "11111111-1111-4111-8111-111111111111", thread: "21111111-1111-4111-8111-111111111111", name: "Mobile" }
const backend = { session: "12222222-2222-4222-8222-222222222222", thread: "22222222-2222-4222-8222-222222222222", name: "Backend" }
const web = { session: "13333333-3333-4333-8333-333333333333", thread: "23333333-3333-4333-8333-333333333333", name: "Web" }
const macA = "55555555-5555-4555-8555-555555555555"
const macB = "66666666-6666-4666-8666-666666666666"
const HOUR = 60 * 60_000
const NOW = 1_800_000_000_000

/** A message from `from` to `to`, as a host posts it. */
const mailOf = (key, from = mobile, to = backend, more = {}) => {
  const id = apexMailIdOf(from.session, key)
  return { id, account: ACCOUNT, from, to: { session: to.session, name: to.name }, kind: "ask", chain: { root: id, hop: 0, path: [] }, text: `Question ${key}?`, ...more }
}
const box = (more = {}) => ({ own: [], others: 0, head: 0, pair: [], sender: [], chainAsks: 0, ...more })
const settle = () => new Promise((resolve) => setImmediate(resolve))

describe("Apex mail: the envelope", () => {
  test("the link version, paths, op and capability", () => {
    assert.equal(APEX_MAIL_LINK_VERSION, 35)
    assert.ok(LINK_VERSION >= 35)
    assert.ok(SUPPORTED_VERSIONS.max >= 35)
    assert.equal(APEX_MAIL_PATH, "/v1/apex/mail")
    assert.equal(machineMailPath("m-0123456789abcdef"), "/v1/machines/m-0123456789abcdef/mail")
    assert.equal(APEX_MAIL_OP, "host.apex-mail")
    assert.equal(takesApexMail([APEX_MAIL_CAPABILITY]), true)
    assert.equal(takesApexMail([{ capability: "apex-mail", version: "2" }]), false)
    assert.equal(decodeRuntimeFrame(encodeRuntimeFrame({ type: "advertise", capabilities: [APEX_MAIL_CAPABILITY], slots: { used: 0, of: 1 }, at: 1 })).capabilities[0].capability, "apex-mail")
  })

  test("a message is under its sender's Session, carries its account and maybe a team, and is refused otherwise", () => {
    const mail = mailOf("one")
    assert.deepEqual(ApexMailSchema.parse(mail), mail)
    assert.equal(apexMailSessionOf(mail.id), mobile.session)
    assert.equal(ApexMailSchema.safeParse({ ...mail, team: "platform" }).success, true, "the team seam reads")
    assert.equal(ApexMailSchema.safeParse({ ...mail, id: apexMailIdOf(backend.session, "one") }).success, false, "under another Session's ID")
    assert.equal(ApexMailSchema.safeParse({ ...mail, to: { session: mobile.session } }).success, false, "to itself")
    assert.equal(ApexMailSchema.safeParse({ ...mail, kind: "answer" }).success, false, "an answer answers something")
    assert.equal(ApexMailSchema.safeParse({ ...mail, kind: "answer", re: apexMailIdOf(backend.session, "q") }).success, true)
    assert.equal(ApexMailSchema.safeParse({ ...mail, deliver: "steer" }).success, false, "steer says why")
    assert.equal(ApexMailSchema.safeParse({ ...mail, deliver: "steer", why: "Your branch is about to break main" }).success, true)
    assert.equal(ApexMailSchema.safeParse({ ...mail, text: "x".repeat(4_001) }).success, false, "at most 4,000 characters")
    assert.equal(ApexMailSchema.safeParse({ ...mail, account: undefined }).success, true, "a machine's host knows no account: the account stamps it")
    assert.equal(ApexMailDeliverySchema.safeParse({ mail, seq: 1, at: NOW, place: { kind: "device", device: macA } }).success, false, "a delivery carries it")
    assert.equal(ApexMailSchema.safeParse({ ...mail, extra: 1 }).success, false, "nothing else")
    const delivery = { mail, account: ACCOUNT, seq: 1, at: NOW, place: { kind: "device", device: macA } }
    assert.deepEqual(ApexMailDeliverySchema.parse(delivery), delivery)
    assert.equal(apexMailAddressee(delivery), backend.session)
    assert.equal(apexMailAddressee({ ...delivery, returned: { why: "undelivered", at: NOW } }), mobile.session, "a returned message goes to its sender")
    assert.equal(ApexMailAnswerSchema.safeParse({ admitted: true, seq: 1, owner: { online: false, since: NOW - HOUR, place: "device" } }).success, true)
  })

  test("a chain carries its root, one hop more for an ask or a handoff, and the path with the sender added", () => {
    const first = mailOf("one", mobile, backend, { kind: "handoff" })
    assert.deepEqual(apexMailChainAfter(first.id, "handoff"), { root: first.id, hop: 0, path: [] })
    const handed = apexMailChainAfter(apexMailIdOf(backend.session, "two"), "handoff", first)
    assert.deepEqual(handed, { root: first.id, hop: 1, path: [mobile.session] })
    const answered = apexMailChainAfter(apexMailIdOf(backend.session, "three"), "answer", first)
    assert.equal(answered.hop, 0, "an answer passes nothing on")
  })
})

describe("Apex mail: what the account admits", () => {
  test("a repeat answers the number it got, even past every limit; another under its ID is a conflict", () => {
    const mail = mailOf("one")
    const held = box({ own: [{ id: mail.id, seq: 4, mail }], pair: [NOW - 1, NOW - 2, NOW - 3], sender: Array(APEX_MAIL_SENDER_PER_HOUR).fill(NOW - 1) })
    assert.deepEqual(admitApexMail(held, mail, NOW), { admitted: true, seq: 4, does: "nothing" })
    assert.deepEqual(admitApexMail(held, { ...mail, text: "Another?" }, NOW), { admitted: false, reason: "conflict" })
    assert.deepEqual(admitApexMail(box({ last: { id: mail.id, seq: 9 } }), mail, NOW), { admitted: true, seq: 9, does: "nothing" }, "the last one taken, too")
    assert.deepEqual(admitApexMail(box({ head: 9 }), mail, NOW), { admitted: true, seq: 10, does: "hold" })
  })

  test("a task passes through at most three Apexes, never back to one it came from, with at most three asks a pair a chain", () => {
    const at = (hop, path, kind = "handoff") => mailOf(`h${hop}`, web, backend, { kind, chain: { root: apexMailIdOf(mobile.session, "root"), hop, path } })
    assert.equal(admitApexMail(box(), at(2, [mobile.session, web.session]), NOW).admitted, true)
    assert.deepEqual(admitApexMail(box(), at(APEX_MAIL_HOPS, [mobile.session]), NOW), { admitted: false, reason: "loop" })
    assert.equal(admitApexMail(box(), at(APEX_MAIL_HOPS, [mobile.session], "fyi"), NOW).admitted, true, "an fyi isn't the task passed on")
    assert.deepEqual(admitApexMail(box(), at(1, [backend.session]), NOW), { admitted: false, reason: "handback" })
    assert.equal(admitApexMail(box(), at(1, [backend.session], "ask"), NOW).admitted, true, "asking back is no handback")
    assert.deepEqual(admitApexMail(box({ chainAsks: APEX_MAIL_ASKS_PER_CHAIN }), mailOf("four"), NOW), { admitted: false, reason: "asks" })
  })

  test("a pair's hour and day, and a sender's hour, each say when the next may go; answers aren't counted by the pair", () => {
    const hour = [NOW - 50 * 60_000, NOW - 20 * 60_000, NOW - 60_000]
    assert.equal(hour.length, APEX_MAIL_PAIR_PER_HOUR)
    assert.deepEqual(admitApexMail(box({ pair: hour }), mailOf("one"), NOW), { admitted: false, reason: "rate", retryAt: NOW - 50 * 60_000 + HOUR })
    const answer = mailOf("a", mobile, backend, { kind: "answer", re: apexMailIdOf(backend.session, "q") })
    assert.equal(admitApexMail(box({ pair: hour }), answer, NOW).admitted, true)
    const day = Array.from({ length: APEX_MAIL_PAIR_PER_DAY }, (_, index) => NOW - (2 + index) * HOUR)
    assert.deepEqual(admitApexMail(box({ pair: day }), mailOf("one"), NOW), { admitted: false, reason: "rate", retryAt: day.at(-1) + 24 * HOUR })
    const sender = Array.from({ length: APEX_MAIL_SENDER_PER_HOUR }, (_, index) => NOW - (index + 1) * 60_000)
    assert.deepEqual(admitApexMail(box({ sender }), answer, NOW), { admitted: false, reason: "rate", retryAt: sender.at(-1) + HOUR })
    assert.match(apexMailRefusalText("rate"), /3 messages an hour/)
  })

  test("a sender holds its fair share of a recipient's room, and always one", () => {
    assert.equal(apexMailShare(1), APEX_MAIL_HELD)
    assert.equal(apexMailShare(1_000), 1)
    const own = Array.from({ length: apexMailShare(4) }, (_, index) => ({ id: `m:${mobile.session}:${index}`, seq: index + 1, mail: mailOf(String(index)) }))
    assert.deepEqual(admitApexMail(box({ own, others: 3 }), mailOf("more"), NOW), { admitted: false, reason: "full" })
    assert.equal(admitApexMail(box({ others: 999 }), mailOf("first"), NOW).admitted, true)
  })

  test("what becomes of a delivery: heard goes, archived goes back, anything else waits seven days and then goes back, once", () => {
    assert.equal(apexMailDisposal({ heard: true }, 0, false), "delete")
    assert.equal(apexMailDisposal({ heard: true, deduped: true }, 0, false), "delete")
    assert.equal(apexMailDisposal({ refused: "stale-owner", why: "moved" }, 0, false), "delete")
    assert.equal(apexMailDisposal({ refused: "archived", why: "archived" }, 0, false), "return")
    assert.equal(apexMailDisposal({ refused: "archived", why: "archived" }, 0, true), "delete")
    assert.equal(apexMailDisposal(undefined, APEX_MAIL_KEPT_MS - 1, false), "keep")
    assert.equal(apexMailDisposal({ refused: "unknown-recipient", why: "?" }, APEX_MAIL_KEPT_MS, false), "return")
    assert.equal(apexMailDisposal(undefined, APEX_MAIL_KEPT_MS, true), "delete", "a returned message isn't returned twice")
    assert.equal(apexMailAckWord({ heard: true, deduped: true }), "deduped")
  })
})

describe("Apex mail through the fake gateway", () => {
  /** A device's runtime owning `sessions`, taking mail when `takes`. */
  async function device(gateway, id, sessions, { takes = true } = {}) {
    const link = await gateway.connectRuntime()
    link.send({ type: "enroll", runtimeId: `d-${id}`, versions: SUPPORTED_VERSIONS, build: "apex-mail", threads: [] })
    assert.equal((await link.next(1_000)).type, "enrolled")
    link.send({ type: "sessions", report: { owned: sessions.map((each) => ({ session: each.session, generation: 1 })), listed: [], gone: [] } })
    if (takes) link.send({ type: "advertise", capabilities: [APEX_MAIL_CAPABILITY], slots: { used: 0, of: 1 }, at: 1 })
    await settle()
    return {
      link,
      async delivered() {
        const frame = await link.next(1_000)
        assert.equal(frame.type, "operation")
        assert.equal(frame.operation.op, APEX_MAIL_OP)
        const [argument] = frame.operation.input.decode().args
        return { operation: frame.operation, delivery: ApexMailDeliverySchema.parse(argument.value) }
      },
      answer(operation, value) {
        link.send({ type: "reply", reply: { v: 1, id: operation.id, ok: true, value: Payload.of(value) } })
      },
      async quiet() {
        await settle()
        return link.next(20).then(() => false, () => true)
      },
    }
  }
  const post = (gateway, sender, mail) => gateway.postApexMail(sender, JSON.stringify(mail))

  test("held while the recipient's Mac is off, delivered in order when it's back, once each, and the sender says so", async () => {
    let now = NOW
    const gateway = createFakeGateway({ account: ACCOUNT, now: () => new Date(now) })
    await device(gateway, macA, [mobile])
    const first = await post(gateway, { kind: "device", device: macA }, mailOf("one"))
    assert.deepEqual(first, { admitted: true, seq: 1, owner: { online: false, place: "device" } }, "held: nobody owns Backend yet")
    assert.deepEqual(await post(gateway, { kind: "device", device: macA }, mailOf("one")), first, "the same again is the same message")
    assert.equal((await post(gateway, { kind: "device", device: macA }, mailOf("two", mobile, backend, { kind: "fyi" }))).admitted, true)
    assert.equal(gateway.heldMail(backend.session).length, 2)
    const studio = await device(gateway, macB, [backend])
    const one = await studio.delivered()
    assert.equal(one.delivery.mail.id, apexMailIdOf(mobile.session, "one"))
    assert.deepEqual(one.delivery.place, { kind: "device", device: macA }, "stamped with where it was posted from")
    assert.equal(one.delivery.account, ACCOUNT, "and its account")
    assert.equal(await studio.quiet(), true, "one at a time")
    studio.answer(one.operation, { heard: true })
    const two = await studio.delivered()
    assert.equal(two.delivery.seq, 2, "in the order admitted")
    studio.answer(two.operation, { heard: true, deduped: true })
    await settle()
    assert.equal(gateway.heldMail(backend.session).length, 0)
    now += 1
  })

  test("the sender must own the Session it writes from; another account, a team and an archived recipient are refused", async () => {
    const gateway = createFakeGateway({ account: ACCOUNT })
    await device(gateway, macA, [mobile])
    await device(gateway, macB, [backend])
    assert.deepEqual(await post(gateway, { kind: "device", device: macB }, mailOf("one")), { admitted: false, reason: "forbidden" }, "Mobile isn't macB's")
    assert.deepEqual(await post(gateway, { kind: "device", device: macA }, { ...mailOf("one"), account: "88888888-8888-4888-8888-888888888888" }), { admitted: false, reason: "forbidden" })
    assert.deepEqual(await post(gateway, { kind: "device", device: macA }, { ...mailOf("one"), team: "platform" }), { admitted: false, reason: "team" })
    assert.deepEqual(await gateway.postApexMail({ kind: "device", device: macA }, "not json"), { admitted: false, reason: "invalid" })
    gateway.archiveTree(backend.session)
    assert.deepEqual(await post(gateway, { kind: "device", device: macA }, mailOf("one")), { admitted: false, reason: "gone" })
  })

  test("the fourth to one Apex in an hour is refused with when it frees; mail nobody takes goes back to its sender after seven days", async () => {
    let now = NOW
    const gateway = createFakeGateway({ account: ACCOUNT, now: () => new Date(now) })
    const mac = await device(gateway, macA, [mobile])
    for (const key of ["a", "b", "c"]) assert.equal((await post(gateway, { kind: "device", device: macA }, mailOf(key, mobile, backend, { kind: "fyi" }))).admitted, true)
    assert.deepEqual(await post(gateway, { kind: "device", device: macA }, mailOf("d")), { admitted: false, reason: "rate", retryAt: NOW + HOUR })
    now += APEX_MAIL_KEPT_MS
    assert.equal(gateway.sweepApexMail(), 3)
    const back = await mac.delivered()
    assert.equal(back.delivery.returned.why, "undelivered")
    assert.equal(back.delivery.mail.to.session, backend.session)
    mac.answer(back.operation, { heard: true })
  })
})

describe("An Apex in the cloud: its peers, its Fins on devices, and the account's land lease (link 37)", async () => {
  const { APEX_CLOUD_CONTROL_LINK_VERSION } = await import("../dist/version.js")
  const { APEX_FIN_CALL_OP, AccountApexesAnswerSchema, ApexFinCallAnswerSchema, apexFinCallReply, apexFinCallScoped, machineApexesPath, machineFinCallPath, machineTreeEdgesPath } = await import("../dist/apex-cloud.js")
  const { LAND_HOLD_MS, LAND_LEASE_PATH, decideLandLease, landLeaseKey, machineLandLeasePath } = await import("../dist/land-lease.js")
  const fin = "31111111-1111-4111-8111-111111111111"
  const sibling = "32222222-2222-4222-8222-222222222222"
  const record = (child, device = macB, apex = mobile) => ({ op: `start:${apex.session}:${child.slice(0, 4)}`, apex: { thread: apex.thread, session: apex.session }, child, place: { kind: "device", device } })
  const callOf = (more = {}) => ({ device: macB, child: fin, channel: "mako:agents-send", caller: { kind: "apex", thread: mobile.thread, session: mobile.session, device: "", access: "auto" }, input: { to: fin, text: "Rebase on main.", clientKey: "k" }, ...more })

  test("the version, the paths and the op", () => {
    assert.equal(APEX_CLOUD_CONTROL_LINK_VERSION, 37)
    assert.ok(LINK_VERSION >= 37)
    assert.equal(machineApexesPath("m-0123456789abcdef"), "/v1/machines/m-0123456789abcdef/apexes")
    assert.equal(machineFinCallPath("m-0123456789abcdef"), "/v1/machines/m-0123456789abcdef/fins")
    assert.equal(machineTreeEdgesPath("m-0123456789abcdef"), "/v1/machines/m-0123456789abcdef/tree/edges")
    assert.equal(machineLandLeasePath("m-0123456789abcdef"), "/v1/machines/m-0123456789abcdef/land")
    assert.equal(LAND_LEASE_PATH, "/v1/land/lease")
    assert.equal(APEX_FIN_CALL_OP, "host.apex-fin-call")
    assert.equal(AccountApexesAnswerSchema.safeParse({ apexes: [{ session: backend.session, thread: backend.thread, name: "Backend", place: { kind: "device", device: macB, name: "Studio" }, quietSince: 1 }] }).success, true)
  })

  test("a call reaches only a Fin its Apex has on record, on that device, and names no other", () => {
    const records = [record(fin)]
    assert.equal(apexFinCallScoped(callOf(), records), true)
    assert.equal(apexFinCallScoped(callOf({ channel: "mako:agents-list", input: {} }), records), true, "a list names no Fin")
    assert.equal(apexFinCallScoped(callOf({ child: sibling, input: { to: sibling } }), records), false, "a Fin with no record")
    assert.equal(apexFinCallScoped(callOf({ input: { to: sibling } }), records), false, "its input names another Fin")
    assert.equal(apexFinCallScoped(callOf({ device: macA }), records), false, "the Fin on another device")
    assert.equal(apexFinCallScoped(callOf({ caller: { kind: "apex", thread: backend.thread, session: mobile.session } }), records), false, "another Apex's Thread")
    assert.equal(apexFinCallScoped(callOf(), [record(fin, macB, backend)]), false, "another Apex's record")
  })

  test("the Fin's host's reply, as the account answers it", () => {
    assert.deepEqual(apexFinCallReply({ v: 1, id: "x", ok: true, value: Payload.of({ delivery: "queued" }) }), { ok: true, value: { delivery: "queued" } })
    const failed = (type, outcome) => ({ v: 1, id: "x", ok: false, problem: { type: `urn:mako:problem:${type}`, title: "t", detail: "d", correlationId: "c", outcome } })
    assert.equal(apexFinCallReply(failed("owner-unavailable", "not-applied")).reason, "offline")
    assert.equal(apexFinCallReply(failed("not-found", "not-applied")).reason, "unsupported")
    assert.equal(apexFinCallReply(failed("owner-unavailable", "unknown")).reason, "lost")
    assert.equal(apexFinCallReply(failed("restarting", "unknown")).reason, "lost")
    assert.deepEqual(apexFinCallReply(failed("failed", "unknown")), { ok: false, reason: "failed", why: "d" }, "a host's own thrown error is its answer, not a lost call")
    assert.equal(apexFinCallReply(undefined).reason, "lost")
    assert.equal(ApexFinCallAnswerSchema.safeParse(apexFinCallReply(failed("failed", "not-applied"))).success, true)
  })

  test("the fake gateway relays a cloud Apex's call to its Fin's device as its own, and refuses the rest", async () => {
    const gateway = createFakeGateway({ account: ACCOUNT })
    const cloud = await gateway.connectRuntime()
    cloud.send({ type: "enroll", runtimeId: "m-0000000000000001", versions: SUPPORTED_VERSIONS, build: "apex-cloud", threads: [] })
    assert.equal((await cloud.next(1_000)).type, "enrolled")
    cloud.send({ type: "sessions", report: { owned: [{ session: mobile.session, generation: 2 }], listed: [], gone: [] } })
    const studio = await gateway.connectRuntime()
    studio.send({ type: "enroll", runtimeId: `d-${macB}`, versions: SUPPORTED_VERSIONS, build: "apex-cloud", threads: [] })
    assert.equal((await studio.next(1_000)).type, "enrolled")
    await settle()
    gateway.treeEdge(record(fin))
    const poster = { thread: "t-00000000000000c1", runtimeId: "m-0000000000000001" }
    const relayed = gateway.relayFinCall(poster, JSON.stringify(callOf()))
    const frame = await studio.next(1_000)
    assert.equal(frame.operation.op, APEX_FIN_CALL_OP)
    assert.deepEqual(frame.operation.actor, { kind: "runtime", runtimeId: `gateway:${mobile.thread}` })
    const [argument] = frame.operation.input.decode().args
    assert.equal(argument.value.caller.device, poster.thread, "the account says where the caller is")
    studio.send({ type: "reply", reply: { v: 1, id: frame.operation.id, ok: true, value: Payload.of({ delivery: "queued" }) } })
    assert.deepEqual(await relayed, { ok: true, value: { delivery: "queued" } })
    assert.deepEqual(await gateway.relayFinCall(poster, JSON.stringify(callOf({ child: sibling, input: { to: sibling } }))), { ok: false, reason: "forbidden" })
    assert.deepEqual(await gateway.relayFinCall({ ...poster, runtimeId: "m-0000000000000002" }, JSON.stringify(callOf())), { ok: false, reason: "forbidden" }, "a machine that doesn't own the caller's Session")
    // Its own records: the machine that owns the Session ends them, and no other.
    const end = JSON.stringify({ ask: "end", op: record(fin).op, why: "stopped" })
    assert.deepEqual(await gateway.askTreeEdgeAs("m-0000000000000002", end), { ok: false, reason: "forbidden" })
    assert.deepEqual(await gateway.askTreeEdgeAs(poster.runtimeId, end), { ok: true })
    assert.equal(gateway.treeEdges().length, 0, "nothing was held under it")
    studio.close()
    cloud.close()
    await gateway.close()
  })

  test("one lander at a time on a base, across the account; a hold not taken again in time is taken back", () => {
    const key = landLeaseKey("Acme/App", "main")
    assert.equal(key, "acme/app#main")
    const backendTakes = { ask: "take", key, holder: { id: "backend", label: "Backend", pull: 431 } }
    const mobileTakes = { ask: "take", key, holder: { id: "mobile", label: "Mobile", pull: 88 } }
    let kept
    const ask = (body, now) => {
      const decided = decideLandLease(kept, body, now)
      kept = decided.kept
      return decided.answer
    }
    assert.deepEqual(ask(backendTakes, 1_000), { held: true, since: 1_000, until: 1_000 + LAND_HOLD_MS })
    assert.deepEqual(ask(mobileTakes, 2_000), { held: false, by: { id: "backend", label: "Backend", pull: 431, since: 1_000 } })
    assert.deepEqual(ask(backendTakes, 3_000), { held: true, since: 1_000, until: 3_000 + LAND_HOLD_MS }, "taken again, it's renewed")
    const commit = "a".repeat(40)
    assert.deepEqual(ask({ ask: "release", key, id: "backend", landed: { label: "Backend", pull: 431, commit } }, 4_000), { released: true })
    assert.deepEqual(ask(mobileTakes, 5_000), { held: true, since: 5_000, until: 5_000 + LAND_HOLD_MS, landed: { id: "backend", label: "Backend", pull: 431, commit, at: 4_000 } }, "the next lander reads the last land")
    assert.deepEqual(ask({ ask: "release", key, id: "backend" }, 5_500), { released: true })
    assert.equal(kept.holder.id, "mobile", "another's release changes nothing")
    assert.equal(ask(backendTakes, 5_000 + LAND_HOLD_MS + 1).held, true, "past its hold, it's taken back")
    assert.equal(ask(mobileTakes, 5_000 + LAND_HOLD_MS + 2).held, false, "and its holder hears so on its next take")
  })
})

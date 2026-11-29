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
    assert.equal(LINK_VERSION, 35)
    assert.equal(SUPPORTED_VERSIONS.max, 35)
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

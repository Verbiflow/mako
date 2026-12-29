import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"
import type { ListedContinue } from "@mako/protocol/continues"
import { OwnerAskSchema, type OwnerAnswer, type OwnerAsk, type QuietSession } from "@mako/protocol/handoff"
import type { ThreadMoveOutcome } from "@mako/host/contracts/cloud-threads"
import { AwayNotes, GOING_LAPSES_MS } from "@mako/host/conversations/away-notes"
import { ownerHold } from "@mako/host/conversations/owner-check"
import { CloudHandOffs } from "@mako/host/conversations/cloud-handoffs"
import { testScratch } from "./lib/test-scratch.mjs"

/*
 * The Sessions a going-away's note named that the account took (`AwayNotes`): they wait for the account's word with no
 * timer, kept on disk through a restart; an account that can't answer leaves them waiting; `departed` joins the
 * continue that took one and `yours` lets it go on here; a gateway with no `owner` lets them all go; and the person's
 * "run it here anyway" is the one way past by hand. The owner check holds a conversation of a held Session.
 */

const sessions = { a: randomUUID(), b: randomUUID(), c: randomUUID() }

function notes(answer: () => Promise<OwnerAnswer | "unserved">, file = join(testScratch("mako-away-"), "away.json"), joins: () => Promise<ThreadMoveOutcome> = async () => ({ kind: "moved", cloudThread: "t-cloud" })) {
  const joined: Array<{ session: string; listed: ListedContinue }> = []
  const asked: OwnerAsk[] = []
  let released = 0
  const away = new AwayNotes({
    file,
    owner: () => async (ask) => {
      asked.push(OwnerAskSchema.parse(ask))
      return answer()
    },
    deviceId: async () => "8f1c1a52-6c2e-4d8e-9d1e-1b2b3c4d5e6f",
    join: async (session, listed) => {
      joined.push({ session, listed })
      return joins()
    },
    released: () => void (released += 1),
  })
  return { away, joined, asked, file, released: () => released }
}

/** A join under way says where its Session is, and what waits on that has run. */
const joined = () => new Promise((resolve) => setTimeout(resolve, 20))

test("a note that says where the machine opens its Sessions holds them by what the account is asked", async () => {
  const opens: QuietSession[] = [{ session: sessions.a, generation: 3, folder: "/home/mako/repos/acme/api/src" }, { session: sessions.b, generation: 1 }]
  for (const held of ["noted", "hold"] as const) {
    const n = notes(async () => ({ sessions: [
      { session: sessions.a, answer: "departed", generation: 4, cloudThread: "t-cloud", op: randomUUID(), phase: "continued" },
      { session: sessions.b, answer: "yours", generation: 1 },
    ] }))
    if (held === "noted") await n.away.noted(randomUUID(), opens)
    else n.away.hold(opens)
    await n.away.ask()
    await joined()
    assert.deepEqual(n.asked, [{ sessions: [{ session: sessions.a, generation: 3 }, { session: sessions.b, generation: 1 }] }], held)
    assert.deepEqual(n.joined.map((each) => each.session), [sessions.a], `${held}: the continued one is joined`)
    assert.deepEqual(n.away.held(), [], `${held}: and both are let go`)
  }
})

test("held with no timer, through a restart, while the account can't answer", async () => {
  let reachable = false
  const n = notes(async () => {
    if (!reachable) throw new Error("offline")
    return { sessions: [{ session: sessions.a, answer: "yours", generation: 3 }] }
  })
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 3 }])
  assert.ok(n.away.holds(sessions.a) !== undefined)
  assert.equal(n.away.holds(sessions.b), undefined)
  await n.away.ask()
  assert.ok(n.away.holds(sessions.a) !== undefined, "offline: still held, never given up")
  assert.equal(n.released(), 0)
  // A Mac that shut down and starts again holds it from its first moment.
  const again = new AwayNotes({ file: n.file, owner: () => undefined, deviceId: async () => undefined, join: async () => ({ kind: "moved", cloudThread: "t-cloud" }), released: () => {} })
  assert.ok(again.holds(sessions.a) !== undefined, "read back from disk")
  reachable = true
  await n.away.ask()
  assert.equal(n.away.holds(sessions.a), undefined, "yours: let go")
  assert.equal(n.released(), 1)
  assert.deepEqual(n.asked.at(-1), { sessions: [{ session: sessions.a, generation: 3 }] }, "asked at the generation it held")
})

test("departed joins the continue that took it; yours goes on here", async () => {
  const op = randomUUID()
  const n = notes(async () => ({
    sessions: [
      { session: sessions.a, answer: "departed", generation: 4, cloudThread: "t-cloud", op, phase: "continued" },
      { session: sessions.b, answer: "yours", generation: 2 },
    ],
  }))
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 3 }, { session: sessions.b, generation: 2 }])
  await n.away.ask()
  assert.deepEqual(n.joined.map((each) => ({ session: each.session, op: each.listed.op, cloudThread: each.listed.cloudThread, phase: each.listed.phase })), [{ session: sessions.a, op, cloudThread: "t-cloud", phase: "continued" }])
  await joined()
  assert.equal(n.away.any(), false)
  assert.equal(n.released(), 2, "told once for the one that's here, and once the other is joined")
})

test("a Session the cloud took waits until its join says where it is, and is asked about again", async () => {
  const outcomes: Array<() => Promise<ThreadMoveOutcome>> = [
    async () => { throw new Error("the Thread's disk is away") },
    async () => ({ kind: "unsettled", reason: "the account can't be reached" }),
    async () => ({ kind: "moved", cloudThread: "t-cloud" }),
  ]
  const n = notes(async () => ({ sessions: [{ session: sessions.a, answer: "departed", generation: 4, cloudThread: "t-cloud", op: randomUUID(), phase: "continued" }] }), undefined, () => outcomes.shift()!())
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 3 }])
  for (const what of ["it failed", "it isn't settled"]) {
    const released = n.released()
    await n.away.ask()
    await joined()
    assert.ok(n.away.holds(sessions.a) !== undefined, `${what}: held, so nothing of it runs here beside the cloud`)
    assert.equal(n.released(), released + 1, `${what}: nothing more is let go`)
    assert.ok(new AwayNotes({ file: n.file, owner: () => undefined, deviceId: async () => undefined, join: outcomes[0]!, released: () => {} }).holds(sessions.a) !== undefined, `${what}: through a restart too`)
  }
  await n.away.ask()
  await joined()
  assert.equal(n.away.holds(sessions.a), undefined, "joined: let go")
  assert.equal(n.joined.length, 3)
})

/** The continue of a Session as the account's list says it. */
const listing = (): ListedContinue => ({ op: randomUUID(), phase: "continued", from: randomUUID(), by: randomUUID(), cloudThread: "t-cloud", at: new Date().toISOString() })

test("a Session the list says was continued is held before its join starts, and until the join settles", async () => {
  let settled = false
  let held: number | undefined
  const n = notes(async () => "unserved", undefined, async () => {
    held = n.away.holds(sessions.a)
    return settled ? { kind: "moved", cloudThread: "t-cloud" } : { kind: "unsettled", reason: "the cloud didn't answer" }
  })
  const listed = listing()
  n.away.continued(sessions.a, 3, listed)
  assert.ok(held !== undefined, "held as the join starts")
  n.away.continued(sessions.a, 3, listed)
  assert.equal(n.joined.length, 1, "listed again while it's joined, nothing more starts")
  await joined()
  assert.ok(n.away.holds(sessions.a) !== undefined, "the join didn't settle: it waits")
  // Kept on disk, as one a note named is.
  const again = new AwayNotes({ file: n.file, owner: () => undefined, deviceId: async () => undefined, join: async () => ({ kind: "moved", cloudThread: "t-cloud" }), released: () => {} })
  assert.ok(again.holds(sessions.a) !== undefined)
  // This Mac goes away again, naming another Session: the first still waits.
  await n.away.noted(randomUUID(), [{ session: sessions.b, generation: 1 }])
  assert.deepEqual(n.away.held().sort(), [sessions.a, sessions.b].sort())
  // An account that can't say whose a Session is took no note, but its list said this one was continued.
  await n.away.ask()
  await joined()
  assert.deepEqual([n.away.held(), n.joined.length], [[sessions.a], 2], "it's joined again, not let go")
  settled = true
  await n.away.ask()
  await joined()
  assert.deepEqual([n.away.held(), n.joined.length], [[], 3])
})

test("an answer asked before the list said a Session was continued doesn't let it go", async () => {
  let answer: (word: OwnerAnswer) => void = () => {}
  const n = notes(() => new Promise((resolve) => { answer = resolve }), undefined, async () => ({ kind: "unsettled", reason: "the cloud didn't answer" }))
  n.away.hold([{ session: sessions.a, generation: 3 }])
  const asking = n.away.ask()
  n.away.continued(sessions.a, 3, listing())
  answer({ sessions: [{ session: sessions.a, answer: "yours", generation: 3 }] })
  await asking
  assert.ok(n.away.holds(sessions.a) !== undefined)
})

test("a Session the person runs here anyway isn't held again by the same continue, but is by the next", async () => {
  const n = notes(async () => "unserved", undefined, async () => ({ kind: "unsettled", reason: "the cloud didn't answer" }))
  const listed = listing()
  n.away.continued(sessions.a, 3, listed)
  await joined()
  assert.equal(await n.away.runHere("all"), 1)
  n.away.continued(sessions.a, 3, listed)
  await joined()
  assert.equal(n.away.holds(sessions.a), undefined, "the person said so")
  n.away.continued(sessions.a, 3, listing())
  assert.ok(n.away.holds(sessions.a) !== undefined)
})

test("a gateway with no owner answer took no note either: all let go", async () => {
  const n = notes(async () => "unserved")
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 1 }])
  await n.away.ask()
  assert.equal(n.away.any(), false)
  assert.equal(n.joined.length, 0)
})

test("the person runs a Thread here anyway: only its Sessions let go, once", async () => {
  const n = notes(async () => { throw new Error("offline") })
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 1 }, { session: sessions.b, generation: 1 }])
  assert.equal(await n.away.runHere([sessions.a, sessions.c]), 1)
  assert.equal(n.away.holds(sessions.a), undefined)
  assert.ok(n.away.holds(sessions.b) !== undefined)
  assert.equal(await n.away.runHere([sessions.a]), 0, "a repeat lets go of none")
  assert.equal(n.released(), 1)
})

test("going away, nothing asks the account until this Mac is back: it would say the Sessions are this Mac's and end its quiet", async () => {
  const n = notes(async () => ({ sessions: [{ session: sessions.a, answer: "yours", generation: 1 }] }))
  n.away.going()
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 1 }])
  await n.away.ask()
  assert.equal(n.asked.length, 0, "the job's ask, before the note went or while the Mac is off: nothing asked")
  assert.ok(n.away.holds(sessions.a) !== undefined, "and nothing let go")
  n.away.back("wake")
  await n.away.ask()
  assert.equal(n.asked.length, 1, "back: asked")
  assert.equal(n.away.holds(sessions.a), undefined, "yours: let go")
  // A host that starts is back: what it reads from disk is asked at once.
  const m = notes(async () => { throw new Error("offline") })
  m.away.going()
  await m.away.noted(randomUUID(), [{ session: sessions.b, generation: 1 }])
  const again = new AwayNotes({ file: m.file, owner: () => async () => "unserved", deviceId: async () => undefined, join: async () => ({ kind: "moved", cloudThread: "t-cloud" }), released: () => {} })
  await again.ask()
  assert.equal(again.any(), false, "a new host asks, and a gateway with no owner answer lets it go")
})

test("the account's link checked again while the note is out isn't this Mac back; once it's answered, it is", async () => {
  const n = notes(async () => ({ sessions: [{ session: sessions.a, answer: "yours", generation: 1 }] }))
  n.away.going()
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 1 }])
  n.away.back("link")
  await n.away.ask()
  assert.equal(n.asked.length, 0, "the link was up as the Mac began to go: still going, nothing asked")
  n.away.answered()
  n.away.back("link")
  await n.away.ask()
  assert.equal(n.asked.length, 1, "the note answered, the link checked again: back, asked")
})

test("a going-away that didn't happen lapses two minutes after its note settled, never while the note is still out", async () => {
  let now = 1_000_000
  const asked: OwnerAsk[] = []
  const away = new AwayNotes({
    file: join(testScratch("mako-away-"), "away.json"),
    owner: () => async (ask) => {
      asked.push(OwnerAskSchema.parse(ask))
      return { sessions: [{ session: sessions.c, answer: "yours", generation: 1 }] }
    },
    deviceId: async () => undefined,
    join: async () => ({ kind: "moved", cloudThread: "t-cloud" }),
    released: () => {},
    now: () => now,
  })
  away.going()
  await away.noted(randomUUID(), [{ session: sessions.c, generation: 1 }])
  // A sleep has no deadline: its flush and note may take minutes on a slow network. Unanswered, it never lapses.
  now += 3 * 60_000
  assert.equal(away.lapse(), false, "three minutes with the note still out: no lapse")
  await away.ask()
  assert.equal(asked.length, 0, "and nothing asked: the account hasn't heard the note, and would say the Sessions are this Mac's")
  away.answered()
  now += GOING_LAPSES_MS - 1_000
  assert.equal(away.lapse(), false, "answered, then a going-away under way (a shutdown's hold) isn't over yet")
  await away.ask()
  assert.equal(asked.length, 0)
  now += 2_000
  assert.equal(away.lapse(), true, "two minutes after its note settled, still running: the quit, shutdown or sleep didn't happen")
  await away.ask()
  assert.equal(asked.length, 1, "asked again")
  assert.equal(away.holds(sessions.c), undefined, "yours: let go")
  assert.equal(away.lapse(), false, "nothing going: nothing lapses")
})

test("a going-away cut short after parking (its flush throws) still settles: two minutes on it lapses and asks", async () => {
  let now = 1_000_000
  const asked: OwnerAsk[] = []
  const folder = testScratch("mako-away-")
  const away = new AwayNotes({
    file: join(folder, "away.json"),
    owner: () => async (ask) => {
      asked.push(OwnerAskSchema.parse(ask))
      return { sessions: [{ session: sessions.a, answer: "yours", generation: 1 }] }
    },
    deviceId: async () => undefined,
    join: async () => ({ kind: "moved", cloudThread: "t-cloud" }),
    released: () => {},
    now: () => now,
  })
  const handOffs = new CloudHandOffs({
    file: join(folder, "handoff.json"),
    working: () => [{ conversationId: "c-1", thread: "t-1", harness: "codex" }],
    moves: {
      move: async () => ({ kind: "moved", cloudThread: "" }),
      refusal: async () => undefined,
      leaving: () => false,
      settled: async () => 0,
      goAway: async () => ({ thread: "t-1", sessions: [{ session: sessions.a, generation: 1 }], parked: [{ conversation: randomUUID(), request: randomUUID(), continuation: randomUUID(), stopped: [] }] }),
    },
    unavailable: async () => undefined,
    goingAway: {
      flush: async () => { throw new Error("the disk is full") },
      checkpoint: async () => undefined,
      sessionFolders: async () => undefined,
      quiet: async () => "unserved",
      accepted: (note, held) => away.noted(note, held),
      going: () => away.going(),
      answered: () => away.answered(),
    },
    changed: () => {},
  })
  await assert.rejects(handOffs.handOff(randomUUID(), "sleep"), /the disk is full/, "the going-away says why it stopped")
  assert.ok(away.holds(sessions.a) !== undefined, "the Session was held as it was parked")
  await away.ask()
  assert.equal(asked.length, 0, "still going: nothing asked at once")
  now += GOING_LAPSES_MS - 1_000
  assert.equal(away.lapse(), false)
  now += 2_000
  assert.equal(away.lapse(), true, "it settled as it stopped, so two minutes on it lapses: never stuck until a wake or restart")
  await away.ask()
  assert.equal(asked.length, 1, "and asks")
  assert.equal(away.holds(sessions.a), undefined, "yours: let go")
})

test("the owner check holds a conversation of a held Session, and nothing else", async () => {
  const n = notes(async () => { throw new Error("offline") })
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 1 }])
  const hold = ownerHold({ account: () => ({ ownerCheck: () => undefined }), moves: () => undefined, session: (conversation) => (conversation === "held" ? sessions.a : sessions.b), away: (session) => n.away.holds(session) })
  assert.ok(hold("held", Date.now(), true) !== undefined, "held")
  assert.equal(hold("free", Date.now(), true), undefined, "another Session runs")
})

test("a Session the account didn't take from a note goes on here, unless something else holds it", async () => {
  const d = randomUUID()
  const listed: ListedContinue = { op: randomUUID(), phase: "continued", from: "8f1c1a52-6c2e-4d8e-9d1e-1b2b3c4d5e6f", by: "8f1c1a52-6c2e-4d8e-9d1e-1b2b3c4d5e6f", cloudThread: "t-cloud", at: new Date().toISOString() }
  const n = notes(async () => { throw new Error("offline") }, undefined, async () => ({ kind: "unsettled", reason: "offline" }))
  await n.away.noted(randomUUID(), [{ session: sessions.a, generation: 1 }])
  // The next going-away: held as its note goes, then said again with what the account took of it.
  const note = randomUUID()
  await n.away.noted(note, [sessions.a, sessions.b, sessions.c, d].map((session) => ({ session, generation: 2 })))
  assert.deepEqual(new Set(n.away.held()), new Set([sessions.a, sessions.b, sessions.c, d]), "all wait while the note is out")
  n.away.continued(sessions.c, 2, listed)
  await n.away.noted(note, [{ session: d, generation: 2 }])
  assert.equal(n.away.holds(sessions.b), undefined, "not taken: it goes on here")
  assert.deepEqual(new Set(n.away.held()), new Set([d, sessions.a, sessions.c]), "the one taken, the earlier note's and the listed one still wait")
  // A note of which nothing was taken: only what it held goes.
  const none = randomUUID()
  await n.away.noted(none, [{ session: sessions.b, generation: 3 }])
  await n.away.noted(none, [])
  assert.deepEqual(new Set(n.away.held()), new Set([d, sessions.a, sessions.c]), "an untaken note lets go of its own alone")
})

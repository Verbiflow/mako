import assert from "node:assert/strict"
import { mock } from "node:test"
import { LINK_VERSION } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { ListedFinSchema, type ReportedSession, type SessionsReport } from "@mako/protocol/thread-listing"
import { ACTIVITY_REPORT_MS, FINS_COALESCE_MS, ownedSessions, REPORT_COST_TIMES, REPORT_FREE_MS, SessionPublisher, SWEEP_MS, type ConversationShown, type SessionLink } from "@mako/host/conversations/session-report"
import { SYNC_WINDOW_MS, syncTier } from "@mako/host/conversations/sync-window"
import { Foreground } from "@mako/host/base/foreground"

/** Actual publisher, controlled time and in-memory links; no installed host, account or network. */
const gateway = createFakeGateway()
const link = await gateway.connectRuntime()
const replacement = await gateway.connectRuntime()
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 100_000 })
const row = (i: number): ReportedSession => ({ session: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, thread: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, conversation: `c-${i}`, harness: "fixture", state: "idle", createdAt: "2026-11-01T00:00:00.000Z", activityAt: "2026-11-01T00:00:00.000Z", generation: 1 })
const tick = (ms: number) => {
  if (!ms) { mock.timers.tick(0); return }
  for (let i = 0; i < ms; i += 100) mock.timers.tick(Math.min(100, ms - i))
}
const publishers: SessionPublisher[] = []
/** What a fixture's publisher is given besides its rows: a clock its reads move, and what a list shows. */
type Extra = { behind?: (row: ReportedSession) => boolean | undefined; enrollment?: () => string | undefined; select?: () => ReportedSession[]; now?: () => number; reading?: () => void; shown?: () => ConversationShown | undefined; shownInputs?: () => readonly unknown[] }
function fixture(size = 1, foreground?: Foreground, extra: Extra = {}) {
  let rows: ReportedSession[] | undefined = Array.from({ length: size }, (_, i) => row(i))
  let calls = 0, reads = 0, partial = 0
  let fault: "refuse" | "send" | "read" | undefined
  const sent: SessionsReport[] = []
  const current: SessionLink = { link, served: { version: extra.behind ? LINK_VERSION : 28, live: () => true, ephemeral: () => true, sessions: (report) => {
    if (fault === "send") throw new Error("fixture send failed")
    if (fault === "refuse") return false
    sent.push(report); return true
  } } }
  let serving: SessionLink | undefined = current
  const publisher = new SessionPublisher({
    foreground, behind: extra.behind, enrollment: extra.enrollment,
    rows: () => { reads++; if (fault === "read") throw new Error("fixture rows failed"); return extra.select?.() ?? rows },
    rowsOf: (keys) => { partial++; extra.reading?.(); return rows && { rows: rows.filter((each) => keys.has(each.conversation)), threads: new Set<string>() } },
    reportNow: () => { calls++; publisher.report(serving) },
    ...extra.now && { now: extra.now },
    ...extra.shown && { shown: extra.shown },
    ...extra.shownInputs && { shownInputs: extra.shownInputs },
  })
  publishers.push(publisher)
  return { publisher, current, sent, setRows: (next: typeof rows) => { rows = next }, setFault: (next: typeof fault) => { fault = next }, serve: (next: typeof serving) => { serving = next; publisher.report(next) }, stats: () => ({ calls, reads, partial }) }
}
// SAFETY: a driver batch filled only as far as the publisher reads; no runtime is launched.
const batch = () => ({ type: "live-batch", batch: { id: "c-0", revision: 2, updates: [] } }) as never
try {
  const idle = fixture(2_000)
  idle.publisher.linked(idle.current); tick(0)
  tick(600_000)
  assert.deepEqual(idle.stats(), { calls: 3, reads: 3, partial: 0 }, "only initial and five-minute reconciles wake an unchanged publisher")
  assert.equal(idle.sent.length, 10, "the same initial 2,000 rows go once; unchanged reconciles send no frames")
  const candidate = { seconds: 600, rows: 2_000, reportCalls: idle.stats().calls, wholeReads: idle.stats().reads, frames: idle.sent.length }
  idle.publisher.close()

  // Naming a Thread leaves the native Session untouched. The other computer still gets a change.
  const names = fixture()
  const native = { ...row(0), title: "Native label" }
  names.setRows([{ ...native, threadTitle: "First prompt prefix" }])
  names.publisher.linked(names.current); tick(0)
  assert.equal(names.sent[0]?.listed[0]?.threadTitle, "First prompt prefix")
  names.setRows([{ ...native, threadTitle: "Payment retry policy" }])
  names.publisher.own({ type: "thread-titles", titles: [{ thread: native.thread, title: "Payment retry policy", source: "user" }] })
  tick(0)
  assert.deepEqual(names.sent[1]?.listed.map((each) => [each.title, each.threadTitle]), [["Native label", "Payment retry policy"]])
  names.setRows([native])
  names.publisher.own({ type: "thread-titles", titles: [{ thread: native.thread, title: null }] })
  tick(0)
  assert.equal(names.sent[2]?.listed[0]?.threadTitle, "Native label")
  names.publisher.close()

  const paced = fixture()
  paced.publisher.linked(paced.current); tick(0)
  tick(100); paced.setRows([{ ...row(0), state: "working" }]); paced.publisher.changed()
  tick(899)
  assert.equal(paced.sent.length, 1)
  tick(1)
  assert.equal(paced.sent[1]?.listed[0]?.state, "working", "a 200 ms early look that was paced waits on its own remaining deadline, without a tick")
  paced.setRows([{ ...row(0), state: "idle" }]); paced.publisher.conversationMoved("c-0"); tick(0)
  assert.equal(paced.sent.at(-1)?.listed[0]?.state, "idle", "an urgent visible state bypasses normal pacing")
  paced.publisher.close()

  const streaming = fixture()
  streaming.publisher.linked(streaming.current); tick(0)
  for (let second = 1; second <= 60; second++) {
    streaming.setRows([{ ...row(0), activityAt: new Date(Date.parse(row(0).activityAt) + second * 1_000).toISOString() }])
    streaming.publisher.own(batch()); tick(1_000)
  }
  assert.deepEqual(streaming.stats(), { calls: 61, reads: 1, partial: 60 })
  assert.equal(streaming.sent.length, 2, "activity alone still goes at minute granularity while a batch reworks only its row")
  streaming.publisher.close()

  // The final edit can be the last batch for hours. A new viewer link must not have to refresh every saved page.
  const tail = fixture()
  const started = Date.now()
  const at = (offset: number) => new Date(started + offset).toISOString()
  tail.setRows([{ ...row(0), activityAt: at(0) }, row(1)])
  tail.publisher.linked(tail.current); tick(0)
  for (const elapsed of [1_000, 2_000]) {
    tick(1_000)
    tail.setRows([{ ...row(0), activityAt: at(elapsed) }, row(1)])
    tail.publisher.own(batch())
  }
  tick(ACTIVITY_REPORT_MS - 2_001)
  assert.equal(tail.sent.length, 1, "the last activity alone still waits a minute")
  tick(1)
  assert.deepEqual(tail.sent[1]?.listed.map(each => each.activityAt), [at(2_000)], "the final edit goes without another batch")
  assert.equal(tail.sent[1]?.owned, undefined)
  const flushed = tail.stats()
  assert.deepEqual(flushed, { calls: 4, reads: 1, partial: 2 }, "the deadline reuses the report without another catalog or journal read")
  tick(ACTIVITY_REPORT_MS * 2)
  assert.deepEqual(tail.stats(), flushed, "a quiet publisher does not keep waking")
  tail.publisher.close()

  for (const outcome of ["settle", "withdraw", "refuse"] as const) {
    const busy = fixture()
    const first = { ...row(0), state: "working" as const, activityAt: new Date().toISOString() }
    busy.setRows([first])
    busy.publisher.linked(busy.current); tick(0)
    tick(1_000)
    const latest = { ...first, activityAt: new Date().toISOString() }
    busy.setRows([latest])
    busy.publisher.own(batch()); tick(1_000)
    assert.equal(busy.sent.length, 1)
    if (outcome === "refuse") {
      busy.setFault("refuse"); tick(ACTIVITY_REPORT_MS - 2_000)
      assert.equal(busy.sent.length, 1)
      busy.setFault(undefined); tick(1_000)
      assert.ok(busy.sent[1]?.owned, "a refused final update retries on the existing recovery deadline")
      assert.equal(busy.sent[1]?.listed[0]?.activityAt, latest.activityAt)
    } else {
      busy.setRows(outcome === "settle" ? [{ ...latest, state: "idle" }] : [])
      busy.publisher.conversationMoved("c-0"); tick(0)
      if (outcome === "settle") assert.equal(busy.sent[1]?.listed[0]?.state, "idle")
      else assert.equal(busy.sent[1]?.gone[0]?.session, first.session)
      const done = busy.stats()
      tick(ACTIVITY_REPORT_MS)
      assert.deepEqual(busy.stats(), done, "settlement or withdrawal cancels the held update")
    }
    busy.publisher.close()
  }

  // A reporting socket can accept a frame even when the account misses it. Only a known stale journal
  // needs attention. No new inventory, no old frame and no unbounded work during a sustained outage.
  for (const outcome of ["lost", "applied", "unknown", "revoked", "moved", "changed", "enrollment"] as const) {
    let behind: boolean | undefined = true
    let enrollment = "first"
    const delivery = fixture(2_000, undefined, { behind: () => behind, enrollment: () => enrollment })
    delivery.publisher.linked(delivery.current); tick(0)
    const latest = { ...row(0), displayRevision: 2, state: "working" as const }
    delivery.setRows([latest])
    delivery.publisher.conversationMoved(latest.conversation); tick(0)
    const sent = delivery.sent.length
    const checked = delivery.stats()
    if (outcome === "applied") behind = false
    if (outcome === "unknown") behind = undefined
    if (outcome === "revoked") delivery.setRows([])
    if (outcome === "moved") delivery.setRows([{ ...latest, generation: 2 }])
    if (outcome === "changed") delivery.setRows([{ ...latest, displayRevision: 3 }])
    if (outcome === "enrollment") { enrollment = "other"; delivery.setRows([]) }
    tick(4_999)
    assert.equal(delivery.sent.length, sent)
    tick(1)
    if (outcome === "lost") {
      assert.deepEqual(delivery.sent.at(-1)?.listed.map(row => row.displayRevision), [2])
      assert.equal(delivery.sent.at(-1)?.owned, undefined)
      assert.deepEqual(delivery.sent.at(-1)?.gone, [])
      assert.equal(delivery.sent.length, sent + 1)
      tick(14_999)
      assert.equal(delivery.sent.length, sent + 1)
      tick(1)
      assert.equal(delivery.sent.length, sent + 2)
      tick(45_000)
      assert.equal(delivery.sent.length, sent + 3)
      assert.equal(delivery.stats().partial, checked.partial + 3)
    } else {
      delivery.setRows([latest])
      tick(60_000)
      if (outcome === "enrollment") assert.deepEqual(delivery.sent.at(-1)?.owned, [])
      else assert.equal(delivery.sent.length, sent, outcome)
      if (outcome === "applied" || outcome === "unknown") assert.equal(delivery.stats().partial, checked.partial)
    }
    if (outcome !== "enrollment") assert.equal(delivery.stats().reads, 1, "no inventory scan for a missing echo")
    const stopped = delivery.stats()
    tick(120_000)
    assert.deepEqual(delivery.stats(), stopped)
    delivery.publisher.close()
  }

  const leaving = fixture(1, undefined, { enrollment: () => "owner", behind: () => true })
  leaving.setRows([{ ...row(0), state: "moving", displayRevision: 2 }])
  leaving.publisher.linked(leaving.current); tick(0); tick(90_000)
  assert.equal(leaving.sent.length, 1, "a Session already leaving cannot be reasserted before its move details arrive")
  leaving.publisher.close()

  const burst = fixture(201, undefined, { enrollment: () => "owner", behind: () => true })
  burst.setRows(Array.from({ length: 201 }, (_, i) => ({ ...row(i), displayRevision: 1 })))
  burst.publisher.linked(burst.current); tick(0)
  tick(5_000); tick(1_000)
  assert.deepEqual(burst.sent.map(report => report.listed.length), [200, 1, 200, 1])
  assert.equal(burst.stats().reads, 1)
  burst.serve(undefined)
  const cut = burst.stats()
  tick(90_000)
  assert.deepEqual(burst.stats(), cut, "a lost link cancels even a queued repair")
  burst.publisher.close()

  const loading = fixture()
  loading.setRows(undefined); loading.publisher.linked(loading.current); tick(0); tick(1_000)
  assert.equal(loading.stats().reads, 2)
  assert.equal(loading.sent.length, 0)
  loading.setRows([row(0)]); tick(1_000)
  assert.ok(loading.sent[0]?.owned, "a catalog not ready at enrolment is retried until it can report")
  loading.publisher.close()

  const failed = fixture()
  failed.setFault("refuse"); failed.publisher.linked(failed.current); tick(0); tick(1_000)
  assert.equal(failed.stats().calls, 2, "refused reports retry without a new event")
  failed.setFault("send"); tick(1_000)
  failed.setFault("read"); tick(1_000)
  failed.setFault(undefined); tick(1_000)
  assert.equal(failed.stats().calls, 5)
  assert.ok(failed.sent[0]?.owned, "a send/read exception recovers with a full report")
  failed.publisher.close()

  const reconnect = fixture()
  reconnect.publisher.linked(reconnect.current); tick(0)
  reconnect.publisher.changed(); reconnect.publisher.own(batch())
  reconnect.serve(undefined)
  const disconnected = reconnect.stats()
  tick(SWEEP_MS * 2)
  assert.deepEqual(reconnect.stats(), disconnected, "disconnect cancels the deadline and makes already queued early reports inert")
  const fresh = { ...reconnect.current, link: replacement }
  reconnect.publisher.linked(fresh); reconnect.serve(fresh)
  assert.ok(reconnect.sent.at(-1)?.owned, "the replacement link hears everything again")
  reconnect.publisher.changed(); reconnect.publisher.own(batch()); reconnect.publisher.conversationMoved("c-0")
  reconnect.publisher.close()
  const closed = reconnect.stats()
  tick(SWEEP_MS * 2)
  assert.deepEqual(reconnect.stats(), closed, "close cancels deadlines and guards every queued early report before stores are released")
  reconnect.publisher.linked(fresh); tick(0)
  assert.deepEqual(reconnect.stats(), closed, "a closed publisher cannot be rearmed")

  const older = fixture()
  const unsupported = { ...older.current, served: { ...older.current.served, version: 4 } }
  older.publisher.linked(unsupported); tick(SWEEP_MS)
  assert.equal(older.stats().calls, 0, "an unsupported link owns no report deadline")

  const foreground = new Foreground()
  const held = fixture(1, foreground)
  held.publisher.linked(held.current); tick(0)
  const release = foreground.hold("fixture start", SWEEP_MS * 4)
  tick(SWEEP_MS)
  assert.equal(held.stats().calls, 1, "a quiet reconcile waits behind foreground work without a polling timer")
  held.setRows([{ ...row(0), state: "working" }]); held.publisher.conversationMoved("c-0"); tick(0)
  assert.equal(held.sent.at(-1)?.listed[0]?.state, "working", "a visible state still goes immediately during foreground work")
  release(); await Promise.resolve()
  assert.equal(held.stats().calls, 2, "the old quiet waiter was retired by the urgent report")
  const releaseAgain = foreground.hold("fixture next start", SWEEP_MS * 4)
  tick(SWEEP_MS)
  held.publisher.close(); releaseAgain(); await Promise.resolve()
  assert.equal(held.stats().calls, 2, "a pending foreground waiter cannot touch stores after close")

  // A report's cost is what its reads move the clock by: the timers stay the mocked ones, and the clock runs ahead of them.
  let ahead = 0, took = 0
  const clock = () => Date.now() + ahead
  const costly = fixture(1, undefined, { now: clock, reading: () => { ahead += took } })
  costly.publisher.linked(costly.current); tick(0)
  const move = () => { costly.publisher.conversationMoved("c-0"); tick(0) }
  took = 400
  move()
  assert.equal(costly.stats().partial, 1, "a change a list shows goes at once on a host at rest")
  move()
  // The clock already stands 400 ms past the report's start: the rest ends that much sooner by the timers.
  tick((REPORT_COST_TIMES - 1) * took - 100)
  assert.equal(costly.stats().partial, 1, "the next report, an urgent one too, waits out five times what the last one took")
  tick(100)
  assert.equal(costly.stats().partial, 2, "and goes as that rest ends, with no new event")
  tick((REPORT_COST_TIMES - 1) * took)
  took = 40
  move()
  assert.equal(costly.stats().partial, 3)
  move()
  tick(100)
  assert.equal(costly.stats().partial, 3, "a report a tenth the cost earns a tenth the rest")
  tick(100)
  assert.equal(costly.stats().partial, 4, "so the spacing follows the measured cost, not a fixed count a second")
  tick((REPORT_COST_TIMES - 1) * took)
  took = REPORT_FREE_MS - 1
  move()
  move()
  assert.equal(costly.stats().partial, 6, "a quick report earns no rest: a quiet host's changes go on the next turn as before")
  // A change no list shows, come during a rest, isn't stranded either: it goes on the rest's own deadline.
  tick(1_000)
  took = 400
  move()
  took = 0
  costly.publisher.own(batch())
  tick((REPORT_COST_TIMES - 1) * 400 - 100)
  assert.equal(costly.stats().partial, 7, "a batch during a rest waits it out")
  tick(100)
  assert.equal(costly.stats().partial, 8, "and its row is worked out as the rest ends, though nothing else happened")
  costly.publisher.close()

  // An Apex's Fins are written out to compare only when the list of them is another one.
  let wrote = 0
  const fin = ListedFinSchema.parse({ thread: "00000000-0000-4000-8000-0000000000f1", name: "worker", harness: "fixture", state: { kind: "idle" }, startedAt: "2026-11-01T00:00:00.000Z" })
  const finsNamed = (name: string) => {
    const fins = [{ ...fin, name }]
    return Object.assign(fins, { toJSON: () => { wrote++; return [...fins] } })
  }
  let fins = finsNamed("worker")
  const apex = fixture(1, undefined, { shown: () => ({ state: "working", fins }) })
  apex.publisher.linked(apex.current); tick(0)
  apex.publisher.own(batch())
  assert.equal(wrote, 1, "its first batch writes its Fins out once")
  for (let batches = 0; batches < 50; batches++) apex.publisher.own(batch())
  assert.equal(wrote, 1, "a batch with the same list of Fins writes nothing out")
  fins = finsNamed("worker")
  apex.publisher.own(batch()); apex.publisher.own(batch())
  assert.equal(wrote, 2, "another list is written out once to compare, and saying the same it's the one held from then")
  tick(2_000)
  const before = apex.stats().calls
  fins = finsNamed("renamed")
  apex.publisher.own(batch())
  tick(FINS_COALESCE_MS); tick(0)
  assert.deepEqual([wrote, apex.stats().calls], [3, before + 1], "a Fin that did change is still reported, within the coalescing wait")
  apex.publisher.close()

  // A conversation streaming whose state, requests and Fins stand as they were is read once per FINS_COALESCE_MS, not
  // per batch; one of those moving is read at once.
  let readings = 0
  let inputs: readonly unknown[] = [{ requests: [] }, "working"]
  const textOnly = fixture(1, undefined, { shown: () => { readings++; return { state: "working", fins: [] } }, shownInputs: () => inputs })
  textOnly.publisher.linked(textOnly.current); tick(0)
  textOnly.publisher.own(batch())
  assert.equal(readings, 1, "its first batch is read")
  for (let batches = 0; batches < 50; batches++) textOnly.publisher.own(batch())
  assert.equal(readings, 1, "a batch that moved only its text waits")
  tick(FINS_COALESCE_MS); tick(0)
  assert.equal(readings, 2, "the batches that waited are read once")
  inputs = [{ requests: [{ id: "asked" }] }, "working"]
  textOnly.publisher.own(batch())
  assert.equal(readings, 3, "a request moving is read at once")
  inputs = [inputs[0], "idle"]
  textOnly.publisher.own(batch())
  assert.equal(readings, 4, "its state moving is read at once")
  textOnly.publisher.own(batch())
  textOnly.publisher.close()
  tick(FINS_COALESCE_MS); tick(0)
  assert.equal(readings, 4, "a closed report reads nothing after")

  // A conversation opened, and a project's checkout read again: their rows alone are made, never the whole list.
  const rows = Array.from({ length: 3 }, (_, i) => ({ ...row(i), project: { folder: i === 2 ? "/work/b" : "/work/a" } }))
  const scoped = fixture(0)
  scoped.setRows(rows.slice(0, 2))
  scoped.publisher.linked(scoped.current); tick(0)
  tick(2_000)
  const whole = scoped.stats().reads
  scoped.setRows(rows)
  scoped.publisher.conversationMoved("c-2"); tick(0); tick(1_000)
  assert.equal(scoped.stats().reads, whole, "a new conversation's row is made alone")
  assert.ok(scoped.sent.some((report) => report.listed.some((each) => each.conversation === "c-2")), "and goes on the list")
  const partial = scoped.stats().partial
  scoped.setRows(rows.map((each) => each.project.folder === "/work/a" ? { ...each, state: "working" } : each))
  scoped.publisher.projectsMoved(["/work/a"]); tick(1_000)
  assert.equal(scoped.stats().reads, whole, "a project's checkout read again makes its rows alone")
  assert.equal(scoped.stats().partial, partial + 1)
  assert.ok(scoped.sent.at(-1)?.listed.every((each) => each.state === "working" && each.project?.folder === "/work/a"), "and says them")
  scoped.publisher.projectsMoved(["/work/none"]); tick(1_000)
  assert.equal(scoped.stats().partial, partial + 1, "a project no row is beside makes nothing")
  scoped.publisher.close()

  // One list for every reader (cloud checkpoints, the Apex a Thread belongs to) and the report: made once between
  // changes, a change to one Thread works that Thread out again alone, and the report sends what a reader made.
  const shared = fixture(3)
  shared.publisher.linked(shared.current); tick(0)
  const made = shared.stats()
  assert.equal(made.reads, 1)
  assert.equal(shared.publisher.inventory(), shared.publisher.listed(), "a reader gets the list the report made")
  shared.publisher.inventory()
  assert.deepEqual(shared.stats(), made, "readers between changes make nothing")
  shared.setRows([row(0), { ...row(1), state: "working" }, row(2)])
  shared.publisher.conversationMoved("c-1")
  const read = shared.publisher.inventory()
  assert.deepEqual(read?.map((each) => each.state), ["idle", "working", "idle"], "a reader after a change to one Thread reads it changed")
  assert.deepEqual(shared.stats(), { ...made, partial: made.partial + 1 }, "worked out again for that Thread alone")
  assert.equal(shared.publisher.inventory(), read, "and once")
  tick(0)
  assert.deepEqual(shared.sent.at(-1)?.listed.map((each) => [each.conversation, each.state]), [["c-1", "working"]], "the report sends it")
  assert.deepEqual(shared.stats(), { ...made, calls: made.calls + 1, partial: made.partial + 1 }, "without working it out again")
  shared.setRows([row(0), { ...row(1), state: "working" }, { ...row(2), state: "working" }])
  shared.publisher.changed()
  assert.equal(shared.publisher.inventory()?.[2]?.state, "working", "a change to the whole list is made whole for the reader")
  assert.equal(shared.stats().reads, made.reads + 1)
  tick(1_000)
  assert.deepEqual(shared.sent.at(-1)?.listed.map((each) => [each.conversation, each.state]), [["c-2", "working"]])
  assert.equal(shared.stats().reads, made.reads + 1, "and the report doesn't make it again")
  shared.publisher.close()

  // Fall back in Los Angeles. The boundary is elapsed milliseconds on the owner's clock.
  const start = Date.parse("2026-10-31T19:30:00-07:00")
  assert.equal(start + SYNC_WINDOW_MS, Date.parse("2026-11-07T18:30:00-08:00"))
  let wall = start + SYNC_WINDOW_MS - 1
  const cohort = Array.from({ length: 2_000 }, (_, i) => {
    const { thread, session, harness } = row(i)
    return { threadId: thread, sessionId: session, harness, path: `/fixture/${i}`, nativeId: String(i), updatedAt: new Date(start).toISOString() }
  })
  const rolling = fixture(0, undefined, { now: () => wall, select: () => ownedSessions({
    now: () => wall, summaries: () => [], native: () => cohort, activity: () => undefined, work: () => [],
    hidden: () => new Set(), lastMoved: () => undefined, waitingOn: () => undefined,
    placement: () => undefined, titles: () => new Map(), executions: () => new Map(),
  }) })
  rolling.publisher.linked(rolling.current); tick(0)
  wall++; tick(1)
  assert.equal(syncTier(start, false, wall), "week")
  assert.equal(rolling.sent.length, 10)
  wall++; tick(1)
  assert.equal(syncTier(start, false, wall), undefined)
  assert.equal(rolling.sent.at(-1)?.gone.length, 2_000, "one withdrawal at 168 hours + 1 ms, with no edit")
  assert.equal(rolling.sent.length, 11)
  assert.deepEqual(rolling.publisher.listed(), [])
  rolling.publisher.close()

  console.log(JSON.stringify({ candidate, proof: "actual publisher with controlled clock and in-memory link, not measured host CPU/latency" }))
  console.log("session report deadlines: initial/unready, idle reconcile, paced/urgent/streaming changes, refusal/throw recovery, disconnect/reconnect, close, cost pacing and unchanged Fins pass")
} finally {
  for (const publisher of publishers) publisher.close()
  mock.timers.reset()
}

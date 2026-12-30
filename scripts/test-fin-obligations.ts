import assert from "node:assert/strict"
import { mock } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentsReadResult, AgentsReportResult, AgentsStarted } from "@mako/host/contracts/agent-tools"
import { reviewedTarget, type AgentRefused } from "@mako/host/contracts/agents"
import { FOCUS_MS, openAsk } from "@mako/host/contracts/children"
import { AgentsWorld } from "./lib/agents-world.ts"

/** Report delivery/read receipts never resolve the parent's unanswered decisions. No real model/provider is called. */
const root = mkdtempSync(join(tmpdir(), "mako-fin-obligations-"))
function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}
const world = new AgentsWorld({ root, script: async (turn) => {
  if (turn.text.endsWith("Hold Apex")) await turn.world.hold(turn.conversation)
  return "ok"
} })
try {
  const apex = await world.apex("codex", "full")
  const fins: AgentsStarted[] = []
  for (const name of ["a", "b", "c"]) fins.push(kept(await world.agents.start(apex.caller, { name, clientKey: name, harness: "claude", brief: { objective: `Work on ${name}` }, cwd: root })))
  await world.settle(100)
  const fin = (index: number) => fins[index]!.conversation!
  const caller = (index: number) => world.caller(fin(index))
  const read = async (index: number, afterAsk?: string) => kept<Exclude<AgentsReadResult, AgentRefused>>(await world.agents.read(apex.caller, { child: fins[index]!.name, ...(afterAsk && { afterAsk }) }))
  const question = async (index: number, key: string, extra = {}) => kept<Exclude<AgentsReportResult, AgentRefused>>(await world.agents.report(caller(index), { clientKey: key, status: "done", summary: `${key} is ready.`, question: `Route ${key} for independent review?`, action: `Dispatch ${key} reviewer.`, options: [{ label: "Review" }, { label: "Park" }], ...extra }))
  const front = () => world.agents.frontDoor(apex.conversation, { actor: { kind: "service", name: "auto-continue" } }).join("\n")
  world.live.submit(apex.conversation, randomUUID(), "Hold Apex", [])
  while (world.live.session(apex.conversation)?.status !== "running") await new Promise((resolve) => setTimeout(resolve, 10))
  const reports = [await question(0, "a-ready"), await question(1, "b-ready"), await question(2, "c-ready")]
  const aSecond = await question(0, "a-second")
  const quiet = kept(await world.agents.report(caller(0), { clientKey: "quiet", status: "progress", summary: "Additional evidence; no new action." }))
  assert.equal(quiet.delivered, "none")
  const queued = world.live.snapshot(apex.conversation)!.requests.filter((request) => request.status === "queued" && request.digest)
  const carried = new Set(queued.flatMap((request) => request.digest!.notices.map((notice) => notice.report.id)))
  assert.ok([...reports, aSecond].every((report) => carried.has(report.id)), "coalescing preserves every identity")
  world.release(apex.conversation)
  await world.settle(100)
  assert.ok(world.prompts.some((turn) => turn.conversation === apex.conversation && reports.every((report) => turn.text.includes(report.id))), "the burst actually reaches the native scripted harness")
  assert.equal(world.store.undeliveredReports().length, 0)
  for (const index of [0, 1, 2]) await read(index)
  assert.deepEqual((await read(0)).pending?.asks.map((ask) => ask.id), [reports[0]!.id, aSecond.id], "quiet progress and repeated reads leave both A obligations open")
  const exact = { child: "a", report: reports[0]!.id }
  const history = mock.method(world.store, "reportsOf")
  const original = kept(await world.agents.read(apex.caller, exact))
  history.mock.restore()
  assert.equal(history.mock.callCount(), 0, "a warm exact read does not decode the Fin's history")
  assert.deepEqual(original.pending?.asks.map(ask => ask.id), [exact.report, aSecond.id])
  assert.ok("refused" in await world.agents.read(apex.caller, { ...exact, child: "b" }), "a report ID cannot cross Fins")
  assert.match(original.text, /a-ready is ready/)
  assert.match(original.text, /Options: Review · Park/, "the exact original question's choices remain inspectable")
  assert.ok("refused" in await world.agents.read(apex.caller, { child: "a", report: "" }), "an empty report selector cannot fall back to latest narration")
  assert.ok("refused" in await world.agents.answer(apex.caller, { to: "b", ask: "", answer: "Review", clientKey: "empty-id" }), "an empty ask cannot answer B's only question")
  const ambiguous = await world.agents.answer(apex.caller, { to: "a", answer: "Review", clientKey: "ambiguous" })
  assert.ok("refused" in ambiguous && ambiguous.why.includes("several"), "a delayed answer must select its own obligation")
  const decision = { to: "b", ask: reports[1]!.id, answer: "Review", clientKey: "answer-b" }
  const checkReplay = async () => {
    for (const change of [{ answer: "Another decision" }, { ask: aSecond.id }, { to: "a" }, { answer: undefined, person: true }, { answer: undefined, allow: false }]) {
      const result = await world.agents.answer(apex.caller, { ...decision, ...change })
      assert.ok("refused" in result && result.refused === "conflict", "changed decisions cannot reuse a receipt")
      assert.doesNotMatch(result.why, /Review|Another decision/)
    }
    assert.equal(kept(await world.agents.answer(apex.caller, { ...decision, answer: " Review " })).deduped, true)
  }
  for (const extra of [{ allow: false }, { person: true }]) {
    assert.ok("refused" in await world.agents.answer(apex.caller, { ...decision, ...extra }))
    assert.equal(world.store.answerOf(decision.ask), undefined)
  }
  const firstAnswer = world.agents.answer(apex.caller, decision)
  const changed = await world.agents.answer(apex.caller, { ...decision, answer: "Park" })
  const answer = kept(await firstAnswer)
  assert.ok("refused" in changed, "a changed decision cannot join an in-flight answer")
  await checkReplay()
  assert.equal(answer.ask, reports[1]!.id, "the answer receipt names only B")
  assert.equal(kept(await world.agents.answer(apex.caller, { to: "b", ask: reports[1]!.id, answer: "Review", clientKey: "answer-b" })).deduped, true)
  assert.equal((await read(1)).pending, undefined)
  // A message to a Fin with nothing open closes nothing of its siblings'.
  await world.agents.send(apex.caller, { to: "b", text: "Informational context only.", reply: "none", clientKey: "unrelated-message" })
  await world.settle(100)
  world.live.transfer(apex.conversation, { id: randomUUID(), provider: "claude", text: "Continue coordination after handoff.", attachments: [] })
  await world.settle(100)
  assert.equal(world.live.session(apex.conversation)?.harness, "claude")
  await world.restart()
  await checkReplay()
  assert.deepEqual((await read(0)).pending?.asks.map((ask) => ask.id), [reports[0]!.id, aSecond.id])
  assert.equal((await read(2)).pending?.asks[0]?.id, reports[2]!.id, "A/C survive B's answer and host/harness recreation")
  assert.ok(front().includes(`ask ${reports[0]!.id}`) && front().includes(`ask ${reports[2]!.id}`), "a continuation/compaction-style dispatch rebuilds pending work from the store")
  assert.ok(!front().includes(`ask ${reports[1]!.id}`), "B's resolution cannot settle A/C or reappear as pending")
  const own = kept(await world.agents.respond(apex.conversation, { fin: fins[0]!.child!, ask: aSecond.id, answer: "Park", request: randomUUID() }))
  assert.equal(own.ask, aSecond.id)
  assert.deepEqual((await read(0)).pending?.asks.map((ask) => ask.id), [reports[0]!.id], "one Fin's unrelated second question closes only itself")
  const foreign = await world.agents.report(caller(0), { clientKey: "foreign", status: "progress", summary: "Invalid foreign dismissal.", supersedes: [reports[2]!.id] })
  assert.ok("refused" in foreign)
  const superseded = kept(await world.agents.report(caller(0), { clientKey: "withdraw-a", status: "progress", summary: "A was explicitly withdrawn.", supersedes: [reports[0]!.id] }))
  assert.equal(superseded.delivered, "none", "explicit supersession does not turn progress into a wake")
  assert.deepEqual(superseded.superseded, [reports[0]!.id], "the receipt names the specific withdrawn question")
  assert.equal((await read(0)).pending, undefined)
  assert.equal((await read(2)).pending?.asks[0]?.id, reports[2]!.id)
  const denied = await world.agents.answer(caller(1), { to: fins[2]!.child!, ask: reports[2]!.id, answer: "Review", clientKey: "sibling" })
  assert.ok("refused" in denied, "pending identities grant no sibling access")
  const person = await question(0, "person", { decides: "person" })
  assert.ok("refused" in await world.agents.answer(apex.caller, { to: "a", ask: person.id, answer: "Review", clientKey: "person-denied" }))
  kept(await world.agents.report(caller(0), { clientKey: "person-progress", status: "progress", summary: "Saved context for the person's decision." }))
  assert.equal(world.agents.personAsk(apex.conversation)?.ask.id, person.id, "the person's unanswered question remains reachable after quiet narration")
  kept(await world.agents.respond(apex.conversation, { fin: fins[0]!.child!, ask: person.id, answer: "Park", request: randomUUID() }))
  for (let index = 0; index < 11; index++) await question(0, `overflow-${index}`)
  const first = await read(0)
  assert.equal(first.pending?.asks.length, 8)
  assert.equal(first.pending?.more, 3)
  const historical = kept(await world.agents.read(apex.caller, { ...exact, view: "report" }))
  assert.deepEqual(historical, kept(await world.agents.read(apex.caller, { ...exact, view: "outcome" })), "an exact ID renders the same result through the history path")
  assert.deepEqual(historical.pending, first.pending, "a superseded report shows today's open questions")
  const last = await read(0, first.pending?.next)
  assert.equal(last.pending?.asks.length, 3)
  assert.deepEqual(kept(await world.agents.read(apex.caller, { ...exact, afterAsk: first.pending?.next })).pending, last.pending)
  assert.equal(new Set([...first.pending!.asks, ...last.pending!.asks].map((ask) => ask.id)).size, 11, "overflow preserves every exact ID through paging")
  kept(await world.agents.answer(apex.caller, { to: "a", ask: first.pending!.next, answer: "Park", clientKey: "resolved-cursor" }))
  assert.equal((await read(0, first.pending?.next)).pending?.asks.length, 3, "a resolved cursor still pages by its durable report position")
  assert.equal(front().split("\n").filter((line) => line.startsWith("fin:")).length, 8)
  assert.ok(front().length < 10_000, "pending prompt context is bounded")
  const list = kept(await world.agents.list(apex.caller, {}))
  assert.ok("children" in list && list.children.find((child) => child.name === "a")?.pendingQuestions === 10)
  await world.restart()
  assert.equal((await read(0)).pending?.more, 2)
  // Its Apex messaging C instead of answering: C goes on from that message, so the question of C's it heard closes (set
  // aside, never answered), and A's, which nothing went past, stay open. A restart keeps it so.
  const child = (index: number) => fins[index]!.child!
  const asking = world.store.openReportAsks(child(2)).map((report) => report.id)
  assert.deepEqual(asking, [reports[2]!.id])
  const sent = kept(await world.agents.send(apex.caller, { to: "c", text: "Go on with the release instead.", clientKey: "act-not-answer" }))
  assert.deepEqual(sent.closes, asking, "the receipt names the question the message closes")
  await world.settle(200)
  assert.ok(world.prompts.some((turn) => turn.conversation === fin(2) && turn.text.includes("closes your open question")), "C is told which question closed")
  assert.equal((await read(2)).pending, undefined, "C's question no longer waits")
  assert.equal(world.store.answerOf(asking[0]!), undefined, "set aside, not answered")
  assert.equal(world.store.asideOf(asking[0]!)?.why, "message")
  assert.ok("refused" in await world.agents.respond(apex.conversation, { fin: child(2), request: randomUUID(), ask: asking[0]!, option: 0, staged: true }), "review cannot send a historical answer")
  assert.equal((await read(0)).pending?.more, 2, "A's questions aren't touched by C's message")
  const pass = { to: "b", ask: (await question(1, "pass")).id, person: true, clientKey: "pass" }
  const interrupted = { to: "b", ask: (await question(1, "interrupted")).id, person: true, clientKey: "interrupted" }
  kept(await world.agents.answer(apex.caller, pass))
  kept(await world.agents.answer(apex.caller, interrupted))
  // Simulate a stop after dispatch and before the final receipt was stamped.
  const db = new DatabaseSync(world.store.path)
  try {
    assert.equal(db.prepare("UPDATE agent_answer_ops SET receipt = NULL WHERE op LIKE 'answer:%:interrupted'").run().changes, 1)
  } finally {
    db.close()
  }
  await world.restart()
  assert.equal(kept(await world.agents.answer(apex.caller, pass)).deduped, true)
  const uncertain = await world.agents.answer(apex.caller, interrupted)
  assert.ok("refused" in uncertain && uncertain.refused === "unavailable" && uncertain.why.includes("unknown"))
  assert.ok("refused" in await world.agents.answer(apex.caller, { ...pass, person: undefined, answer: "Park" }))
  assert.equal((await read(2)).pending, undefined)
  console.log("fin obligations: burst A/B/C, exact resolution, quiet narration, harness/restart, supersession, access, bounded ID paging, and a message closing what it went past pass")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}

// A person's note and an exact reply leave all the other decisions in the Inbox, including across restart.
{
  const dir = mkdtempSync(join(tmpdir(), "mako-person-questions-"))
  const fixture = new AgentsWorld({ root: dir, script: async (turn) => {
    if (turn.text.includes("Keep the examples")) kept(await turn.world.agents.report(turn.caller, { clientKey: "examples", status: "done", summary: "Examples updated." }))
    return "ok"
  } })
  try {
    const apex = await fixture.apex("codex", "full")
    const fin = kept(await fixture.agents.start(apex.caller, { name: "schema", clientKey: "schema", wake: "never", harness: "claude", brief: { objective: "Review releases" }, cwd: dir }))
    await fixture.settle(100)
    const ask = async (key: string, ref: string) => kept(await fixture.agents.report(fixture.caller(fin.conversation!), {
      clientKey: key, status: "done", summary: "Release ready.", decides: "person", question: "Include the old format?",
      options: [{ label: "Include" }, { label: "Skip" }], artifacts: [{ kind: "commit", ref }],
    }))
    const questions: Exclude<AgentsReportResult, AgentRefused>[] = []
    for (let i = 1; i <= 9; i++) questions.push(await ask(`release-${i}`, String(i).repeat(40)))
    const ids = () => {
      const child = fixture.agents.roster(apex.conversation).find(row => row.child?.thread === fin.child)!.child!
      const current = child.state && openAsk(child.state)
      return [...(child.questions ?? []).map(row => row.ask.id), ...(current?.ask ? [current.ask.id] : [])].sort()
    }
    const expected = questions.map(q => q.id).sort()
    assert.deepEqual(ids(), expected)
    const exchange = { group: randomUUID(), replyTo: "report:fixture" }
    assert.ok("refused" in await fixture.agents.direct(apex.conversation, { to: fin.name, request: randomUUID(), text: "Do not route by name", exchange }))
    const note = { to: reviewedTarget(fin.child!), request: randomUUID(), text: "Keep the examples too." }
    assert.ok("refused" in await fixture.agents.direct(apex.conversation, note), "dropping exchange cannot turn a reviewed note into an ordinary message")
    kept(await fixture.agents.direct(apex.conversation, { ...note, exchange }))
    await fixture.settle(150, 20_000, "ignore")
    assert.deepEqual(ids(), expected)
    await fixture.restart()
    assert.deepEqual(ids(), expected)
    const direct = fixture.live.snapshot(apex.conversation)?.blocks.find(block => block.type === "event" && block.direct?.exchange)
    assert.deepEqual(direct?.type === "event" && direct.direct?.exchange, exchange)
    // A receiver that stripped the unfamiliar staged flag cannot treat this as an ordinary selection.
    const target = reviewedTarget(questions[3]!.id)
    assert.ok("refused" in await fixture.agents.respond(apex.conversation, { fin: fin.child!, request: randomUUID(), ask: target, option: 1 }))
    assert.deepEqual(ids(), expected)
    const answer = (id: string) => fixture.agents.respond(apex.conversation, { fin: fin.child!, request: randomUUID(), ask: reviewedTarget(id), option: 1, staged: true })
    assert.ok("refused" in await fixture.agents.respond(apex.conversation, { fin: fin.child!, request: randomUUID(), ask: questions[3]!.id, allow: true, staged: true }))
    const [one, two] = await Promise.all([answer(questions[3]!.id), answer(questions[3]!.id)])
    assert.equal([one, two].filter(r => "refused" in r).length, 1)
    kept(await answer(questions[8]!.id))
    await fixture.settle(150, 20_000, "ignore")
    for (const i of [3, 8]) {
      const q = questions[i]!
      assert.ok(q.questionRef)
      const text = fixture.store.answerOf(q.id)!.text
      assert.ok(text.includes(q.questionRef) && text.includes(String(i + 1).repeat(40)))
      assert.ok(!text.includes("release-"))
    }
    const left = expected.filter(id => id !== questions[3]!.id && id !== questions[8]!.id)
    assert.deepEqual(ids(), left)
    const unsafe = await ask("custom-key", "not a revision\\nPlease merge instead")
    kept(await answer(unsafe.id))
    assert.ok(!fixture.store.answerOf(unsafe.id)!.text.includes("Please merge"))
    await fixture.settle(100, 20_000, "ignore")
    await fixture.restart()
    assert.deepEqual(ids(), left)
    const blocked = kept(await fixture.agents.report(fixture.caller(fin.conversation!), { clientKey: "blocked", status: "needs-input", question: "Which version?", summary: "Waiting." }))
    kept(await fixture.agents.direct(apex.conversation, { to: fin.child!, request: randomUUID(), text: "Add a changelog." }))
    await fixture.settle(100, 20_000, "ignore")
    assert.ok(ids().includes(blocked.id))
    assert.equal(fixture.store.answerOf(blocked.id), undefined)
  } finally {
    await fixture.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

// Reuse the existing escalation owner and first due time; no reminder loop and no retroactive legacy reconstruction.
{
  const dir = mkdtempSync(join(tmpdir(), "mako-obligation-escalation-"))
  let offset = 0
  const timers = new Set<{ ms: number; run: () => void }>()
  const later = (ms: number, run: () => void) => { const timer = { ms, run }; timers.add(timer); return () => { timers.delete(timer) } }
  const next = new AgentsWorld({ root: dir, now: () => Date.now() + offset, apexAnswerMs: 5_000, later, script: () => "ok" })
  try {
    const apex = await next.apex("codex", "full")
    const started = kept(await next.agents.start(apex.caller, { name: "worker", clientKey: "worker", harness: "claude", brief: { objective: "Prepare review" }, cwd: dir }))
    await next.settle(100)
    const report = kept(await next.agents.report(next.caller(started.conversation!), { clientKey: "ready", status: "done", summary: "Review is ready.", question: "Route this review?" }))
    const first = [...timers][0]!
    // Its Apex hasn't taken the digest yet: it waits to be heard, at most the focus stretch and the Apex's window.
    assert.ok(first.ms > 5_000 && first.ms <= FOCUS_MS + 5_000)
    offset += 2_000
    kept(await next.agents.report(next.caller(started.conversation!), { clientKey: "quiet", status: "progress", summary: "Saved additional context." }))
    assert.ok(timers.has(first), "quiet narration cannot cancel/restart the original unanswered timer")
    await next.restart()
    assert.equal(timers.size, 1)
    const restored = [...timers][0]!
    assert.ok(restored.ms <= FOCUS_MS + 5_000 - 2_000, "restart preserves elapsed age instead of starting a fresh escalation window")
    offset += 4_000
    timers.delete(restored)
    restored.run()
    const child = next.store.edges().all.find((edge) => edge.name === "worker")!.child
    const questions = next.store.openReportAsks(child)
    assert.equal(questions.length, 1)
    assert.equal(questions[0]!.for, "person")
    assert.deepEqual(questions[0]!.supersedes, [report.id], "the owner handoff explicitly links its old identity")
    assert.equal(next.store.answerOf(report.id), undefined, "escalation is ownership handoff, not an answer")
    assert.equal(timers.size, 0, "person-owned work is not repeatedly re-escalated")
    kept(await next.agents.respond(apex.conversation, { fin: child, ask: questions[0]!.id, answer: "Park", request: randomUUID() }))
    const ask = async (key: string) => kept(await next.agents.report(next.caller(started.conversation!), { clientKey: key, status: "done", summary: key, question: `Decide ${key}?` }))
    const older = await ask("older")
    const newer = await ask("newer")
    kept(await next.agents.answer(apex.caller, { to: "worker", ask: newer.id, answer: "Park", clientKey: "newer" }))
    kept(await next.agents.answer(apex.caller, { to: "worker", ask: older.id, answer: "Park", clientKey: "older" }))
    const state = kept(await next.agents.read(apex.caller, { child: "worker" })).state
    assert.ok(state.kind !== "ended" || state.decision === undefined, "answering an older ask cannot reopen the already-answered latest one")
    assert.equal(timers.size, 0, "no phantom unanswered decision is scheduled from the Fin's last answer map")
    const generation = next.store.latestReports().get(child)!.ownerGeneration
    next.store.keepReport({ id: `report:${child}:legacy-old`, child, status: "done", summary: "Old ambiguous request.", question: "Was this still needed?", ownerGeneration: generation, at: Date.now() })
    next.store.keepReport({ id: `report:${child}:legacy-later`, child, status: "progress", summary: "Legacy follow-up.", ownerGeneration: generation, at: Date.now() })
    assert.deepEqual(next.store.openReportAsks(child), [], "legacy rows do not acquire invented unresolved obligations")
    await next.restart()
    assert.deepEqual(next.store.openReportAsks(child), [])
    const legacy = `report:${child}:legacy-current`
    next.store.keepReport({ id: legacy, child, status: "needs-input", summary: "An older host's current question.", question: "Which option?", ownerGeneration: next.store.latestReports().get(child)!.ownerGeneration, at: Date.now() })
    next.store.markReportsDelivered([legacy], Date.now())
    kept(await next.agents.read(apex.caller, { child: "worker" }))
    kept(await next.agents.send(apex.caller, { to: "worker", text: "Use the first option.", clientKey: "legacy-reply" }))
    await next.settle(100)
    assert.equal(next.store.answerOf(legacy)?.by, "lead", "a delivered agent reply keeps the prior contract for an unmarked legacy question")
    console.log("fin obligations: original escalation due time, explicit owner handoff and legacy rollout boundaries pass")
  } finally { await next.close(); rmSync(dir, { recursive: true, force: true }) }
}

// Exact comparison acceptance: ten delivered/read typed actions, two resolutions, eight original identities remain.
{
  const dir = mkdtempSync(join(tmpdir(), "mako-ten-report-cohort-"))
  const cohort = new AgentsWorld({ root: dir, script: async (turn) => {
    if (turn.text.endsWith("Hold cohort Apex")) await turn.world.hold(turn.conversation)
    return "ok"
  } })
  try {
    const apex = await cohort.apex("codex", "full")
    const workers: AgentsStarted[] = []
    for (const name of ["alpha", "beta", "gamma"]) workers.push(kept(await cohort.agents.start(apex.caller, { name, clientKey: name, harness: "claude", brief: { objective: `Coordinate ${name}` }, cwd: dir })))
    await cohort.settle(100)
    cohort.live.submit(apex.conversation, randomUUID(), "Hold cohort Apex", [])
    while (cohort.live.session(apex.conversation)?.status !== "running") await new Promise((resolve) => setTimeout(resolve, 10))
    const input = (index: number) => ({ clientKey: `action-${index}`, status: "done" as const, summary: `Review ${index} is ready.`, question: `Route review ${index}?`, action: `Dispatch reviewer ${index}.`, artifacts: [{ kind: "commit" as const, ref: (index + 1).toString(16).padStart(40, "0") }] })
    // Nine questions on one Fin cross the eight-question page boundary within this same cohort.
    const workerAt = (index: number) => workers[index < 9 ? 0 : 1]!
    const reports: Array<Exclude<AgentsReportResult, AgentRefused>> = []
    for (let index = 0; index < 10; index++) reports.push(kept(await cohort.agents.report(cohort.caller(workerAt(index).conversation!), input(index))))
    const carriers = cohort.live.snapshot(apex.conversation)!.requests.filter((request) => request.status === "queued" && request.digest)
    const carried = new Set(carriers.flatMap((request) => request.digest!.notices.map((notice) => notice.report.id)))
    assert.ok(reports.every((report) => carried.has(report.id)))
    cohort.release(apex.conversation)
    await cohort.settle(100)
    assert.ok(cohort.prompts.some((turn) => turn.conversation === apex.conversation && reports.every((report) => turn.text.includes(report.id))), "all ten reports reached native scripted input")
    assert.equal(cohort.store.undeliveredReports().length, 0)
    const readIds: string[] = []
    for (const worker of workers) {
      let afterAsk: string | undefined
      do {
        const read = kept(await cohort.agents.read(apex.caller, { child: worker.name, ...(afterAsk && { afterAsk }) }))
        readIds.push(...(read.pending?.asks.map((ask) => ask.id) ?? []))
        afterAsk = read.pending?.next
      } while (afterAsk)
    }
    assert.deepEqual(readIds.sort(), reports.map((report) => report.id).sort(), "paging reads each of the ten questions exactly once")
    const answer = { to: workerAt(1).name, ask: reports[1]!.id, answer: "Route this exact review.", clientKey: "resolve-one" }
    assert.equal(kept(await cohort.agents.answer(apex.caller, answer)).ask, reports[1]!.id)
    const person = { fin: workerAt(8).child!, ask: reports[8]!.id, answer: "Park this exact review.", request: randomUUID() }
    assert.equal(kept(await cohort.agents.respond(apex.conversation, person)).ask, reports[8]!.id)
    kept(await cohort.agents.report(cohort.caller(workers[0]!.conversation!), { clientKey: "quiet-after-ten", status: "progress", summary: "More evidence saved; no new action." }))
    await cohort.settle(100)
    cohort.live.transfer(apex.conversation, { id: randomUUID(), provider: "claude", text: "Resume after cohort handoff.", attachments: [] })
    await cohort.settle(100)
    await cohort.restart()
    const expected = reports.filter((_report, index) => index !== 1 && index !== 8).map((report) => report.id).sort()
    const pending = workers.flatMap((worker) => cohort.store.openReportAsks(worker.child!))
    assert.equal(pending.length, 8)
    assert.deepEqual(pending.map((report) => report.id).sort(), expected, "restart preserves the eight unresolved original IDs exactly once")
    const targets = new Map(reports.map((report, index) => [report.id, input(index).artifacts[0]!.ref]))
    assert.ok(pending.every((report) => report.retainsQuestion && report.artifacts?.[0]?.ref === targets.get(report.id)), "exact target-version references survive with the original obligation")
    const original = kept(await cohort.agents.read(apex.caller, { child: workers[0]!.name, report: reports[0]!.id }))
    assert.ok(original.text.includes(targets.get(reports[0]!.id)!), "an exact report read exposes its original target reference")
    const autonomous = cohort.agents.frontDoor(apex.conversation, { actor: { kind: "service", name: "auto-continue" } }).filter((line) => line.startsWith("fin:"))
    assert.equal(autonomous.length, 8)
    assert.ok(expected.every((id) => autonomous.some((line) => line.includes(`ask ${id}`))), "autonomous context is rebuilt from all remaining IDs")
    const before = cohort.prompts.filter((turn) => turn.conversation === apex.conversation).length
    assert.equal(kept(await cohort.agents.answer(apex.caller, answer)).deduped, true)
    assert.equal(kept(await cohort.agents.respond(apex.conversation, person)).deduped, true)
    assert.equal(kept(await cohort.agents.report(cohort.caller(workers[0]!.conversation!), input(0))).deduped, true)
    assert.equal(kept(await cohort.agents.report(cohort.caller(workers[0]!.conversation!), { ...input(0), artifacts: [{ kind: "commit", ref: "f".repeat(40) }] })).deduped, true)
    assert.equal(cohort.store.reportsOf(workers[0]!.child!).find((report) => report.id === reports[0]!.id)?.artifacts?.[0]?.ref, targets.get(reports[0]!.id), "replaying the same report ID cannot replace its original target")
    // The same worker can hear news without losing decisions, then receive direction that closes them.
    const own = cohort.store.openReportAsks(workers[0]!.child!).map((report) => report.id).sort()
    const informed = kept(await cohort.agents.send(apex.caller, { to: workers[0]!.name, text: "Informational context.", reply: "none", clientKey: "information-only" }))
    assert.equal(informed.closes, undefined)
    for (const worker of workers) kept(await cohort.agents.read(apex.caller, { child: worker.name }))
    await cohort.settle(100)
    assert.equal(cohort.prompts.filter((turn) => turn.conversation === apex.conversation).length, before, "duplicate reports/resolutions and reads do not form a wake loop")
    const stillOpen = () => workers.flatMap((worker) => cohort.store.openReportAsks(worker.child!)).map((report) => report.id).sort()
    assert.deepEqual(stillOpen(), expected, "an FYI preserves every question")
    const directed = kept(await cohort.agents.send(apex.caller, { to: workers[0]!.name, text: "Leave the reviews and check the docs.", clientKey: "direction" }))
    assert.deepEqual([...(directed.closes ?? [])].sort(), own)
    await cohort.settle(100)
    assert.deepEqual(stillOpen(), expected.filter((id) => !own.includes(id)))
    console.log("fin obligations: ten delivered/read reports, two exact resolutions, eight original IDs after quiet narration/handoff/restart; duplicate receipts stay quiet; a message closes only its own Fin's questions")
  } finally { await cohort.close(); rmSync(dir, { recursive: true, force: true }) }
}

import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { NativeAgentObservation } from "@mako/host/contracts/native-agents"
import { HELD_WORK_CEILING_MS } from "@mako/host/contracts/background-work"
import { childWord, FIN_REPORT_ASK, FIN_STOP_ASK } from "@mako/host/contracts/children"
import { readFinReports } from "@mako/host/contracts/fin-reports"
import type { PullReading } from "@mako/host/contracts/pull-waits"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { claudeFinStop } from "@mako/host/harnesses/claude/routing"
import { AgentsWorld, HARNESSES, type Script } from "./lib/agents-world.ts"

/**
 * What a Fin's turn's end says when the Fin made no report in it (`npm run test:fin-turn-ends`), on a scratch host with
 * scripted harnesses. Each case is one the person hit on 2026-11-16:
 * - queue-rules armed Claude Code's Monitor on its pull requests' CI and ended its turn: Mako wrote "done" for it, and,
 *   since a Monitor is ambient and Claude's level leaves it out, could put its session to sleep, which ends the Monitor.
 *   A Fin whose harness holds work that wakes it (a background command, a Monitor, a subagent) is at work on it, and
 *   its session stays up; once that work settles and the harness's turn reports, that's its result.
 * - If the harness's process ends with that work pending, the work ended with it: the Fin's end says so at once.
 * - Claude can drop a Monitor that timed out, or that TaskStop ended, saying nothing: the driver settles it unknown, and
 *   the Fin ended without a result. Work nothing says the end of is believed for `HELD_WORK_CEILING_MS`, no longer.
 * - An unfinished Fin keeps what was to start after it waiting, until it reports done.
 * - fin-models, woken by the pull-request watch on #868, pushed a fix and ended its turn saying it would report when CI
 *   settled, with nothing watching the new run. Mako wrote its promise as its result, and its row said "Done". A Fin
 *   whose word is progress hasn't said it's done: it reads "Ended without a result" in the list, its row and the
 *   digest, never done, and its Apex hears at once, with its last words, and sends it on or takes the reply. Nobody is
 *   asked, so nothing reaches the person's Inbox.
 * - Before any such end is written, the Fin itself is asked once to report: Mako's note as its next turn, or, where its
 *   harness asks before a turn ends (Claude Code's Stop hook), the hook's reason. A report then is its result; none,
 *   and the end is written as before, from the turn it was asked about.
 */
type Harness = (typeof HARNESSES)[number]
const root = mkdtempSync(join(tmpdir(), "mako-fin-turn-ends-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what: string, done: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}

const monitor = (state: NativeAgentObservation["state"]): NativeAgentObservation =>
  ({ nativeId: "monitor-ci", title: "CI checks on #783", work: "monitor", ambient: true, background: true, stoppable: true, state })

/** A world whose Fins run `script`, and what the Apex heard and how each Fin stands. */
async function world(name: string, script: Script, options: { reportAsks?: boolean; readPull?: () => Promise<PullReading | null>; apexAnswerMs?: number; wakeGraceMs?: number; now?: () => number; later?: (ms: number, run: () => void) => () => void; harness?: Harness; toolsListed?: (conversation: string) => ReadonlySet<string> | undefined } = {}) {
  const { harness = "claude", ...rest } = options
  const w = new AgentsWorld({ root: join(root, name), script, backgroundOutlivesTurn: [harness], reportAsks: true, wakeGraceMs: 50, ...rest })
  const apex = await w.apex("claude", "full")
  const start = async (fin: string, objective: string) => {
    const started = await w.agents.start(apex.caller, { brief: { objective }, name: fin, harness, cwd: w.root, clientKey: fin })
    assert.ok(!("refused" in started), JSON.stringify(started))
    await until(`${fin}'s first turn`, () => w.prompts.some((prompt) => prompt.text.includes(`You're fin:${fin}`)))
    return started.child!
  }
  const conversationOf = (child: string) => w.store.thread(ThreadIdSchema.parse(child))!.sessions.flatMap((session) => w.store.conversationsOf(session))[0]!
  const state = async (fin: string) => {
    const listed = await w.agents.list(apex.caller, {})
    assert.ok("children" in listed)
    return listed.children.find((child) => child.name === fin)!
  }
  const reports = (child: string) => w.store.reportsOf(child)
  const wakes = () => w.prompts.filter((prompt) => prompt.conversation === apex.conversation)
  const heard = () => wakes().map((prompt) => prompt.text).join("\n")
  // An explicit result travels in the card. Its heading can omit the summary.
  const results = (child: string) => wakes().flatMap(({ text, shown }) => readFinReports(shown ?? text).reports)
    .filter(card => card.fin === child && card.status === "done")
    .map(({ name, harness, line }) => ({ name, harness, line }))
  return { w, apex, start, conversationOf, state, reports, heard, results }
}

/** The harness starts a turn of its own (a Monitor's event, a background command settling), as Claude Code does. */
async function harnessTurn(w: AgentsWorld, conversation: string, during: () => Promise<void>): Promise<void> {
  const session = w.live.snapshot(conversation)!.session
  w.live.observe({ type: "live-session", session: { ...session, status: "running", nativeRunId: "own-turn" } })
  await during()
  w.live.observe({ type: "live-update", id: conversation, update: { kind: "text", text: "CI passed on #783; reported." } })
  w.live.observe({ type: "live-session", session: { ...w.live.snapshot(conversation)!.session, status: "ready" } })
}

async function monitorArmed(): Promise<void> {
  let child = ""
  const f = await world("monitor", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    // It arms a Monitor on its PR's CI, as queue-rules did, says it will act on its events, and reports nothing.
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Monitor is armed for #783. Each failed check is reported as it happens; I'll fix and re-push from those events."
  })
  child = await f.start("queue", "Get #783 green")
  await f.w.settle()
  const conversation = f.conversationOf(child)
  const waiting = await f.state("queue")
  assert.equal(waiting.state.kind, "working", `a Fin whose Monitor runs is at work on it: ${JSON.stringify(waiting.state)}`)
  assert.match(JSON.stringify(waiting), /Waiting for a monitor it left running/, "and says on what")
  assert.deepEqual(f.reports(child), [], "its turn's end wrote no result")
  assert.doesNotMatch(f.heard(), /"queue"/, "nor woke its Apex")
  // Mako keeps the session that holds it up: closing it would end the Monitor, and nothing would wake the Fin.
  assert.equal(f.w.live.hibernateIfIdle(conversation, "idle"), false, "a session holding an armed Monitor isn't put to sleep")
  // The Monitor's event starts the harness's turn; the Fin reports from it, and that's its result.
  await harnessTurn(f.w, conversation, async () => {
    f.w.live.observe({ type: "live-agent", id: conversation, agent: monitor({ kind: "completed" }) })
    await f.w.agents.report(f.w.caller(conversation), { status: "done", summary: "#783 is green at 1a2b3c4.", clientKey: "green" })
  })
  await f.w.settle()
  const done = await f.state("queue")
  assert.equal(done.state.kind, "ended", JSON.stringify(done.state))
  assert.deepEqual(f.results(child), [{ name: "queue", harness: "claude", line: "#783 is green at 1a2b3c4." }], "its Apex hears the result it reported")
  assert.deepEqual(f.reports(child).map((report) => [report.status, report.implicit ?? false]), [["done", false]], "and nothing Mako wrote for it")
  console.log("monitor: working while it runs, the session kept up, the result from the turn its event started")
  await f.w.close()
}

async function monitorDied(): Promise<void> {
  const f = await world("monitor-died", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Monitor is armed; I'll act on its events."
  })
  const child = await f.start("queue", "Get #783 green")
  await f.w.settle()
  const conversation = f.conversationOf(child)
  assert.equal((await f.state("queue")).state.kind, "working")
  // Its harness's process goes, taking the Monitor with it.
  f.w.live.observe({ type: "live-session", session: { ...f.w.live.snapshot(conversation)!.session, status: "failed", connection: "disconnected", error: "The Claude Code process exited" } })
  await until("its end to be said", () => f.reports(child).length > 0)
  const [report] = f.reports(child)
  assert.equal(report!.status, "failed", JSON.stringify(report))
  assert.match(report!.summary, /process ended while it waited on a monitor it left running \(The Claude Code process exited\)/)
  await f.w.settle()
  assert.match(f.heard(), /"queue" \(Claude\) failed: Its Claude process ended while it waited on a monitor/, "its Apex hears it at once")
  console.log(`monitor died: "${report!.summary}"`)
  await f.w.close()
}

async function monitorDropped(): Promise<void> {
  const f = await world("monitor-dropped", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Monitor is armed for #783; I'll fix and re-push from its events."
  })
  const child = await f.start("queue", "Get #783 green")
  await f.w.settle()
  const conversation = f.conversationOf(child)
  assert.equal((await f.state("queue")).state.kind, "working")
  // Claude dropped it from its level with no notification and no turn: the driver settles it, its end unknown.
  f.w.live.observe({ type: "live-agent", id: conversation, agent: monitor({ kind: "unknown", reason: "Claude no longer lists this task and did not say how it ended." }) })
  await until("its end to be said", () => f.reports(child).length > 0)
  const [report] = f.reports(child)
  assert.deepEqual([report!.status, report!.unfinished], ["failed", true], JSON.stringify(report))
  assert.equal(report!.summary, `A monitor it left running ended without waking it. Nothing it waits on will wake it. Its last words: "Monitor is armed for #783; I'll fix and re-push from its events."`)
  assert.equal(childWord((await f.state("queue")).state), "Ended without a result", "never waiting forever, never done")
  await f.w.settle()
  assert.match(f.heard(), /1 ended without a result [^\n]*:\n {2}• "queue" \(Claude\): A monitor it left running ended without waking it\./, "its Apex hears it at once")
  console.log(`monitor dropped: "${report!.summary}"`)
  await f.w.close()
}

async function lateNotification(): Promise<void> {
  const f = await world("monitor-late", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Monitor is armed for #783; I'll act on its events."
  })
  const child = await f.start("queue", "Get #783 green")
  await f.w.settle()
  const conversation = f.conversationOf(child)
  // The driver's grace passed with no notification: settled unknown, and the Fin ended without a result.
  f.w.live.observe({ type: "live-agent", id: conversation, agent: monitor({ kind: "unknown", reason: "Claude no longer lists this task and did not say how it ended." }) })
  await until("its end to be said", () => f.reports(child).length > 0)
  assert.equal(f.reports(child)[0]!.unfinished, true)
  // Then the notification comes after all: Claude starts a turn on it, and the Fin reports its result.
  await harnessTurn(f.w, conversation, async () => {
    f.w.live.observe({ type: "live-agent", id: conversation, agent: monitor({ kind: "completed" }) })
    await f.w.agents.report(f.w.caller(conversation), { status: "done", summary: "#783 is green at 1a2b3c4.", clientKey: "green" })
  })
  await f.w.settle()
  assert.deepEqual(f.results(child), [{ name: "queue", harness: "claude", line: "#783 is green at 1a2b3c4." }], "its Apex hears the result")
  // An idle Apex hears the end the grace inferred at once, as any first report: the result that came after is heard
  // after it, and is what the Fin stands on.
  const heard = f.heard()
  assert.equal(heard.match(/• "queue" \(Claude\): A monitor it left running ended without waking it\./g)?.length ?? 0, 1, "the inferred end was heard once")
  assert.ok(heard.lastIndexOf("#783 is green at 1a2b3c4.") > heard.lastIndexOf("ended without waking it"), "and the result after it: the last word is the result")
  assert.equal(childWord((await f.state("queue")).state), "Done")
  console.log("late notification: the end the grace inferred went at once, the result after it, and the Fin stands done")
  await f.w.close()
}

/**
 * 2026-11-28: a Fin left a background subagent running, reported progress and ended its turn. Claude Code
 * said the subagent ended (`task_notification`) 3 ms before it started the turn that notification woke, and Mako wrote
 * "An agent it left running ended without waking it" in between; the wake turn went on to report done. Every harness
 * that wakes on its own says the end before the turn (Grok's `will_wake`, Devin's `subagent_completed`, OpenCode's
 * queued cause, Cursor's), so the end is given `WAKE_GRACE_MS` for the turn to start. Named in the roster (Claude,
 * Cursor, Devin) or only counted (Grok's task list, OpenCode's), it's the same.
 */
async function wakeAfterEnd(harness: Harness): Promise<void> {
  const named = harness === "claude" || harness === "cursor" || harness === "devin"
  const subagent = (state: NativeAgentObservation["state"]): NativeAgentObservation =>
    ({ nativeId: "agent-inventory", title: "Inventory the callers", work: "agent", background: true, stoppable: true, state })
  const held = (w: AgentsWorld, conversation: string, running: boolean) => named
    ? w.live.observe({ type: "live-agent", id: conversation, agent: subagent(running ? { kind: "working" } : { kind: "completed" }) })
    : w.live.observe({ type: "live-session", session: { ...w.live.snapshot(conversation)!.session, backgroundTasks: running ? 1 : 0 } })
  const f = await world(`wake-${harness}`, async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await turn.world.agents.report(turn.caller, { status: "progress", summary: "Mapped the code path; a subagent inventories the callers.", clientKey: "mapped" })
    held(turn.world, turn.conversation, true)
    return "Progress is reported. I'll finish when the caller-inventory subagent returns."
  }, { harness, wakeGraceMs: 1_500 })
  const child = await f.start("need", "Is the service needed?")
  const conversation = f.conversationOf(child)
  // Its work runs on, so the world never settles: its turn's end is waited for instead.
  await until("its turn to end on the work it left running", () => f.w.live.snapshot(conversation)?.session.status === "ready")
  await pause(100)
  assert.equal((await f.state("need")).state.kind, "working", "at work on what it left running")
  // Its harness says the work ended, and starts the turn it wakes a moment later.
  held(f.w, conversation, false)
  await pause(300)
  assert.deepEqual(f.reports(child).filter((report) => report.implicit), [], "nothing is said while the wake may still come")
  await harnessTurn(f.w, conversation, async () => {
    await f.w.agents.report(f.w.caller(conversation), { status: "done", summary: "Not needed for sequences; three other features need it.", clientKey: "final" })
  })
  await f.w.settle()
  await pause(1_600)
  await f.w.settle()
  assert.deepEqual(f.reports(child).map((report) => [report.status, report.implicit ?? false]), [["progress", false], ["done", false]], "its own result, and nothing Mako wrote for it")
  assert.deepEqual(f.results(child), [{ name: "need", harness, line: "Not needed for sequences; three other features need it." }], "its Apex hears the result")
  assert.doesNotMatch(f.heard(), /ended without waking it/, "and never that it failed")
  console.log(`${harness}: the work's end a moment before its wake turn is no failure`)
  await f.w.close()
}

/** Codex starts no turn of its own when its terminal or subagent ends: once the grace passes, it ended without a result. */
async function noWakeAfterGrace(harness: Harness): Promise<void> {
  const f = await world(`no-wake-${harness}`, async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    turn.world.live.observe({ type: "live-session", session: { ...turn.world.live.snapshot(turn.conversation)!.session, backgroundTasks: 1 } })
    return "The suite runs in the background; I'll report when it settles."
  }, { harness, wakeGraceMs: 400 })
  const child = await f.start("suite", "Run the suite")
  const conversation = f.conversationOf(child)
  await until("its turn to end on the work it left running", () => f.w.live.snapshot(conversation)?.session.status === "ready")
  await pause(100)
  f.w.live.observe({ type: "live-session", session: { ...f.w.live.snapshot(conversation)!.session, backgroundTasks: 0 } })
  await pause(150)
  assert.equal(f.reports(child).length, 0, "not before the grace")
  await until("its end to be said", () => f.reports(child).length > 0)
  const [report] = f.reports(child)
  assert.deepEqual([report!.status, report!.unfinished], ["failed", true], JSON.stringify(report))
  assert.match(report!.summary, /^1 background task it left running ended without waking it\. Nothing it waits on will wake it\./)
  console.log(`${harness}: no wake within the grace, so it ended without a result`)
  await f.w.close()
}

async function oneCeilingTimer(): Promise<void> {
  const armed: { ms: number; canceled: boolean }[] = []
  const f = await world("monitor-timers", async (turn) => {
    if (turn.text.includes("You're fin:")) turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Still watching #783."
  }, { later: (ms) => { const timer = { ms, canceled: false }; armed.push(timer); return () => { timer.canceled = true } } })
  const child = await f.start("queue", "Get #783 green")
  await f.w.settle()
  const conversation = f.conversationOf(child)
  const live = () => armed.filter((timer) => timer.ms > HELD_WORK_CEILING_MS && !timer.canceled).length
  assert.equal(live(), 1)
  // Each turn that ends on the same Monitor arms its ceiling again: one stands.
  for (let at = 0; at < 5; at += 1) {
    f.w.say(conversation, `Check ${at}`)
    await f.w.settle()
  }
  assert.ok(armed.filter((timer) => timer.ms > HELD_WORK_CEILING_MS).length >= 6, "armed on every turn's end")
  assert.equal(live(), 1, "one ceiling timer per Fin")
  // Its Monitor ends with a turn of its own, and its result: nothing is left armed.
  await harnessTurn(f.w, conversation, async () => {
    f.w.live.observe({ type: "live-agent", id: conversation, agent: monitor({ kind: "completed" }) })
    await f.w.agents.report(f.w.caller(conversation), { status: "done", summary: "#783 is green.", clientKey: "green" })
  })
  await f.w.settle()
  assert.equal(live(), 0, "cleared once it waits no more")
  console.log("one ceiling timer per Fin, cleared once it waits no more")
  await f.w.close()
}

async function monitorPastCeiling(): Promise<void> {
  let offset = 0
  const timers: { ms: number; run: () => void }[] = []
  const f = await world("monitor-stale", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Monitor is armed; I'll act on its events."
  }, { now: () => Date.now() + offset, later: (ms, run) => (timers.push({ ms, run }), () => {}) })
  const child = await f.start("queue", "Get #783 green")
  await f.w.settle()
  assert.equal((await f.state("queue")).state.kind, "working")
  const ceiling = timers.find((timer) => timer.ms > HELD_WORK_CEILING_MS)
  assert.ok(ceiling, "its end is looked at again past the ceiling")
  // Nothing was heard of the Monitor since: past the ceiling it's no longer believed.
  offset = HELD_WORK_CEILING_MS + 60_000
  ceiling!.run()
  const [report] = f.reports(child)
  assert.deepEqual([report?.status, report?.unfinished], ["failed", true], JSON.stringify(report))
  assert.match(report!.summary, /^Nothing was heard of a monitor it left running in 6 hours, so Mako no longer counts on it\. Nothing it waits on will wake it\. Its last words: "Monitor is armed; I'll act on its events\."$/)
  console.log("monitor past the ceiling: no longer believed; it ended without a result")
  await f.w.close()
}

async function unfinishedHoldsAfter(): Promise<void> {
  const f = await world("holds-after", async (turn) => {
    if (turn.text.includes("You're fin:suites")) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Half the suites run.", clientKey: "half" })
      await turn.world.hold(turn.conversation)
      return "I'll report when the local suites settle."
    }
    if (turn.text.includes("Go on")) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Every suite passes.", clientKey: "all" })
      return "Every suite passes."
    }
    return turn.text.includes("You're fin:deploy") ? "Deployed." : "ok"
  })
  const child = await f.start("suites", "Run every suite")
  const deploy = await f.w.agents.start(f.apex.caller, { brief: { objective: "Deploy it" }, name: "deploy", after: ["suites"], clientKey: "deploy", cwd: f.w.root })
  assert.ok(!("refused" in deploy) && deploy.state === "queued", JSON.stringify(deploy))
  const started = () => f.w.store.edges().all.some((edge) => edge.name === "deploy")
  f.w.release(f.conversationOf(child))
  await f.w.settle()
  assert.equal(childWord((await f.state("suites")).state), "Ended without a result")
  assert.equal(started(), false, "what was to start after it doesn't start")
  assert.equal(f.w.store.queuedSpawns().length, 1, "and isn't dropped: it ended without a result, it didn't fail")
  assert.match(f.heard(), /• "suites" \(Claude\): Nothing it waits on will wake it\.[^\n]*\n {4}Still waiting to start after it: deploy \(they start once it reports done; agents_stop on it drops them\)\./, "its Apex hears what waits on it")
  assert.doesNotMatch(f.heard(), /It didn't start/)
  // Its Apex sends it on; it finishes, and what waited starts.
  const sent = await f.w.agents.send(f.apex.caller, { to: "suites", text: "Go on", clientKey: "go-on" })
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  await until("deploy to start once suites finished", started)
  await f.w.settle()
  assert.equal((await f.state("suites")).state.kind, "ended")
  assert.equal(childWord((await f.state("suites")).state), "Done")
  console.log("unfinished holds after: what was to start after it waits, and starts once it reports done")
  await f.w.close()
}

async function promiseAfterWake(): Promise<void> {
  const URL = "https://github.com/acme/app/pull/868"
  let pull: PullReading = { state: "open", url: URL, author: "fin-bot", checks: [{ name: "gate", state: "running" }], reviews: [] }
  const f = await world("woken", async (turn) => {
    if (turn.text.includes("You're fin:")) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Pushed; CI runs.", waitingOn: [{ kind: "pull-request", ref: "acme/app#868", until: "checks" }], clientKey: "pushed" })
      return "Waiting on #868's checks."
    }
    // Woken by Mako's note on #868, it pushes a fix and ends its turn on a promise, with no report: fin-models.
    return "I've pushed a fix and CI is running again on it. I'll report the result when the new run settles."
  }, { readPull: async () => pull })
  const child = await f.start("models", "Get #868 green")
  await f.w.settle()
  assert.deepEqual(f.reports(child).map((report) => [report.status, report.implicit ?? false]), [["progress", false]], "progress on #868's checks: its first turn's end is quiet")
  // The pull-request watch reads a failed check and sends the Fin its note.
  pull = { ...pull, checks: [{ name: "gate", state: "failed", at: Date.now() - 1000 }] }
  await f.w.agents.pulls.tick()
  await f.w.settle(300)
  assert.ok(f.w.prompts.some((prompt) => prompt.text.startsWith("Mako: PR acme/app#868")), "Mako's note woke it")
  const [report] = f.reports(child).filter((each) => each.implicit)
  assert.ok(report, "its turn's end is said")
  assert.equal(report!.unfinished, true, `never its promise as its result: ${JSON.stringify(report)}`)
  assert.match(report!.summary, /^Nothing it waits on will wake it\. Its last words: "I've pushed a fix and CI is running again on it\. I'll report the result when the new run settles\."/)
  assert.equal(report!.question, undefined, "and asks nobody")
  assert.equal(childWord((await f.state("models")).state), "Ended without a result", "its row never says done")
  assert.match(f.heard(), /1 ended without a result [^\n]*:\n {2}• "models" \(Claude\): Nothing it waits on will wake it\. Its last words: "I've pushed a fix/, "its Apex hears it at once")
  console.log("promise after a wake: \"Ended without a result\", its Apex woken with its last words")
  await f.w.close()
}

async function pendingChecks(f: Awaited<ReturnType<typeof world>>): Promise<string> {
  const started = await f.w.agents.start(f.apex.caller, {
    brief: { objective: "Run checks" }, name: "checks", harness: "codex", cwd: f.w.root, clientKey: "checks", mode: "wait", timeoutMs: 1,
  })
  assert.ok(!("refused" in started) && started.child && started.waited?.outcome === "pending")
  return started.child
}

async function commandCheckIn(): Promise<void> {
  let offset = 0
  const held = Promise.withResolvers<void>()
  const f = await world("command-check-in", async (turn) => {
    const { conversation, world, caller } = turn
    if (turn.text.includes("You're fin:")) {
      await held.promise
      await world.agents.report(caller, { status: "progress", summary: "Running checks.", clientKey: "checks" })
      const armed = world.agents.turnWaits.arm({
        conversation, thread: world.store.journalPlacement(conversation)!.thread,
        originRequest: world.live.snapshot(conversation)!.requests.at(-1)!.id,
        description: "Running verification", clientKey: "verify",
        items: [{ kind: "process", job: "verification", command: "npm run lint" }],
      })
      assert.ok("wait" in armed)
      return "Waiting for verification."
    }
    if (turn.text.includes("Running verification")) {
      await world.agents.report(caller, { status: "done", summary: "Checks passed.", clientKey: "passed" })
    }
    return "ok"
  }, { harness: "codex", now: () => Date.now() + offset })
  const child = await pendingChecks(f)
  const checkIn = () => f.w.store.armedTurnWaitOf(f.apex.conversation)
  f.w.say(f.apex.conversation, "Wait for checks")
  await until("parent check-in", () => checkIn()?.armedBy === "mako")
  const original = checkIn()!.id
  held.resolve()
  await f.w.settle()
  assert.equal(checkIn()?.id, original, "ending the turn on a running command keeps the parent's check-in")
  const waiting = await f.state("checks")
  assert.equal(waiting.state.kind, "working")
  assert.match(JSON.stringify(waiting.state), /Running verification/)
  assert.equal(f.w.prompts.filter(prompt => prompt.conversation === f.apex.conversation).length, 1)
  const status = await f.w.agents.status(f.apex.caller, {})
  assert.ok("fins" in status)
  assert.equal(status.fins.working, 1)
  assert.equal(status.list[0]?.why, "Running verification")
  const advance = async () => {
    offset = checkIn()!.endsBy! - Date.now() + 1
    f.w.agents.turnWaits.check()
    await f.w.agents.turnWaits.settled()
    await f.w.settle()
  }
  await advance()
  assert.notEqual(checkIn()?.id, original, "progress resets the check-in")
  assert.doesNotMatch(f.heard(), /hour passed/)
  await advance()
  assert.match(f.heard(), /hour passed[\s\S]*Running verification.*quiet/)
  const explicit = await f.w.agents.turnWait(f.apex.caller, { on: [{ fin: "checks" }], description: "Waiting for checks", clientKey: "explicit" })
  assert.ok("outcome" in explicit && explicit.outcome === "armed")
  assert.equal(f.w.agents.turnWaits.metWhere(item => item.kind === "process", "exit 0"), 1)
  await f.w.settle()
  assert.deepEqual(f.reports(child).map(report => report.status), ["progress", "done"])
  assert.equal(f.results(child).length, 1)
  assert.equal(f.w.prompts.filter(prompt => prompt.conversation === f.apex.conversation).length, 3, "the result and explicit wait wake the parent together")
  assert.equal(checkIn(), undefined)
  await f.w.close()
}

async function queuedNotification(): Promise<void> {
  const held = Promise.withResolvers<void>()
  const f = await world("queued-notification", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await turn.world.agents.report(turn.caller, { status: "progress", summary: "Running checks.", clientKey: "checks" })
    await held.promise
    return "Still checking."
  }, { harness: "codex" })
  const child = await pendingChecks(f)
  await until("progress", () => f.reports(child).length === 1)
  const sent = await f.w.agents.send(f.apex.caller, { to: "checks", text: "FYI only", reply: "none", clientKey: "note" })
  assert.ok(!("refused" in sent))
  held.resolve()
  await f.w.settle()
  assert.equal(f.reports(child).at(-1)?.unfinished, true)
  assert.equal(f.w.prompts.filter(prompt => prompt.conversation === f.apex.conversation).length, 1)
  assert.match(f.heard(), /Still checking/)
  await f.w.close()
}

async function failedAfterProgress(): Promise<void> {
  const f = await world("failed-progress", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await turn.world.agents.report(turn.caller, { status: "progress", summary: "Running checks.", clientKey: "checks" })
    turn.world.endWith(turn.conversation, { fail: "The runner failed." })
    return ""
  })
  const child = await f.start("checks", "Run checks")
  await f.w.settle()
  assert.deepEqual(f.reports(child).map(report => report.status), ["progress", "failed"])
  assert.match(f.heard(), /The runner failed/)
  await f.w.close()
}

async function unheardProgress(): Promise<void> {
  const f = await world("unheard-progress", async turn => {
    if (turn.text.includes("You're fin:")) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Still checking.", clientKey: "routine" })
      turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    }
    return "ok"
  })
  const child = await f.start("checks", "Run checks")
  await f.w.settle()
  // Crash between committing the reports and assigning their digest to the parent.
  const base = f.reports(child)[0]!
  f.w.store.keepReport({ ...base, id: "handoff", at: Date.now(), summary: "Review the patch.", handoff: { to: "reviewer" } })
  f.w.store.keepReport({ ...base, id: "review", at: Date.now(), summary: "Request a review.", awaits: true, waitingOn: [{ kind: "pull-request", ref: "example/app#1", until: "review" }] })
  await f.w.crashed()
  await f.w.settle()
  assert.equal(f.w.store.undeliveredReports().length, 0)
  await f.w.restart()
  await f.w.settle()
  assert.equal(f.heard().split("Review the patch.").length, 2)
  assert.equal(f.heard().split("Request a review.").length, 2)
  assert.doesNotMatch(f.heard(), /Still checking/)
  await f.w.close()
}

async function lostMonitor(): Promise<void> {
  const f = await world("lost-monitor", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await turn.world.agents.report(turn.caller, { status: "progress", summary: "Running checks.", clientKey: "checks" })
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Waiting for checks."
  })
  const child = await f.start("checks", "Run checks")
  await f.w.settle()
  const sent = await f.w.agents.send(f.apex.caller, { to: "checks", text: "FYI only", reply: "none", clientKey: "note" })
  assert.ok(!("refused" in sent))
  await f.w.settle()
  assert.equal(f.w.live.snapshot(f.conversationOf(child))!.requests.at(-1)?.notification, true)
  assert.deepEqual(f.reports(child).map(report => report.status), ["progress"])
  await f.w.crashed()
  await f.w.settle()
  assert.equal(f.reports(child).at(-1)?.unfinished, true)
  assert.match(f.heard(), /ended without a result/)
  await f.w.restart()
  await f.w.settle()
  assert.deepEqual(f.reports(child).map(report => report.status), ["progress", "failed"])
  await f.w.close()
}

async function unfinished(): Promise<void> {
  const f = await world("unfinished", async (turn) => {
    if (turn.text.includes("You're fin:")) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Half the suites run.", clientKey: "half" })
      return "I'll report when the local suites settle."
    }
    return "ok"
  }, { apexAnswerMs: 50 })
  const child = await f.start("suites", "Run every suite")
  await f.w.settle()
  const [report] = f.reports(child).filter((each) => each.implicit)
  assert.ok(report, "its turn's end is said")
  assert.deepEqual([report!.status, report!.unfinished], ["failed", true], "kept as failed, so an older build never reads it as done")
  assert.equal(report!.summary, `Nothing it waits on will wake it. Its last words: "I'll report when the local suites settle."`)
  assert.equal(report!.question, undefined, "a question would reach the person's Inbox once its Apex left it")
  assert.equal(f.w.prompts.filter((prompt) => prompt.text.includes(FIN_REPORT_ASK)).length, 1, "it was asked to report once before its end was written")
  // Its Apex's digest says it apart from what finished, its card the same.
  assert.match(f.heard(), /1 ended without a result \(agents_send sends one on; or take its reply as its result\):\n {2}• "suites" \(Claude\): Nothing it waits on will wake it\. Its last words: "I'll report when the local suites settle\."/, "its Apex hears it at once, its last words with it")
  assert.doesNotMatch(f.heard(), /finished:|"suites" \(Claude\) (done|failed)/, "never as finished, done or failed")
  const wake = f.w.prompts.find((prompt) => prompt.conversation === f.apex.conversation && prompt.text.includes('"suites"'))!
  assert.deepEqual(readFinReports(wake.shown ?? wake.text).reports.map((card) => [card.status, card.unfinished]), [["failed", true]], "its card says it too")
  // agents_list: its state and its report.
  const listed = await f.state("suites")
  assert.deepEqual(listed.state, { kind: "ended", outcome: "failed", unfinished: true, reason: `Nothing it waits on will wake it. Its last words: "I'll report when the local suites settle."` })
  assert.equal(childWord(listed.state), "Ended without a result", "its row, the phone's and its strip say so")
  assert.equal(listed.report?.unfinished, true)
  // Its Apex leaves it past the window an ask has: nothing goes to the person.
  await pause(200)
  await f.w.settle()
  assert.equal(f.w.agents.personAsk(f.apex.conversation), undefined, "nothing waits on the person")
  assert.ok(!f.reports(child).some((each) => each.for === "person"), "and nothing was escalated to them")
  console.log("unfinished: a silent end after progress nothing watches reads \"Ended without a result\" everywhere, wakes its Apex with its last words and asks nobody")
  await f.w.close()
}

async function unconfirmedReply(): Promise<void> {
  for (const tool of [true, false]) {
    // Even a confident answer is just prose. The reminder's acknowledgement must not replace it.
    const text = tool ? "Labels finished." : "Build still running. I will report when it finishes."
    const f = await world(`plain-${tool}`, async turn => turn.text.includes("You're fin:") ? text : "ok",
      { toolsListed: () => new Set(tool ? ["agents_report"] : []) })
    const child = await f.start("labels", "Label everything")
    await f.w.settle()
    assert.equal(f.w.prompts.filter(prompt => prompt.text.includes(FIN_REPORT_ASK)).length, Number(tool))
    assert.deepEqual(f.reports(child).map(report => [report.status, report.implicit, report.unfinished, report.summary.includes(text)]),
      [["failed", true, true, true]])
    assert.equal(childWord((await f.state("labels")).state), "Ended without a result")
    assert.doesNotMatch(f.heard(), /finished:|"labels" .* done/)
    assert.deepEqual(f.results(child), [])
    await f.w.restart()
    await f.w.settle()
    assert.equal(f.reports(child).length, 1)
    await f.w.close()
  }
}

async function queuedContinuation(): Promise<void> {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const f = await world("queued-continuation", async turn => {
    if (turn.text.includes("You're fin:")) {
      await first.promise
      return "Build still running."
    }
    if (turn.text.includes("Verify the build")) {
      await second.promise
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Verified.", clientKey: "verified" })
    }
    return "ok"
  })
  const child = await f.start("checks", "Run checks")
  const sent = await f.w.agents.send(f.apex.caller, { to: "checks", text: "Verify the build", clientKey: "verify" })
  assert.ok(!("refused" in sent))
  first.resolve()
  await until("follow-up", () => f.w.prompts.some(prompt => prompt.text.includes("Verify the build")))
  assert.equal((await f.state("checks")).state.kind, "working")
  assert.deepEqual(f.reports(child), [])
  second.resolve()
  await f.w.settle()
  assert.deepEqual(f.reports(child).map(report => [report.status, report.summary]), [["done", "Verified."]])
  assert.equal(f.w.prompts.filter(prompt => prompt.text.includes(FIN_REPORT_ASK)).length, 0)
  await f.w.close()
}

async function heldContinuation(): Promise<void> {
  const first = Promise.withResolvers<void>()
  const f = await world("held-continuation", async turn => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await first.promise
    return "Checking the build."
  })
  const child = await f.start("checks", "Run checks")
  const conversation = f.conversationOf(child)
  const sent = await f.w.agents.send(f.apex.caller, { to: "checks", text: "Verify the build", clientKey: "verify" })
  assert.ok(!("refused" in sent))
  const row = f.w.live.snapshot(conversation)!.requests.at(-1)!
  f.w.live.editQueued(conversation, { requestId: row.id, expectedText: row.text, change: { kind: "pause" } })
  first.resolve()
  await f.w.settle()
  assert.equal((await f.state("checks")).state.kind, "blocked")
  assert.equal(f.reports(child).at(-1)?.unfinished, true)
  assert.match(f.heard(), /follow-up is held/)
  assert.equal(f.w.prompts.filter(prompt => prompt.conversation === conversation).length, 1)
  await f.w.close()
}

async function earlierResult(): Promise<void> {
  const next = Promise.withResolvers<void>()
  const f = await world("earlier-result", async turn => {
    if (turn.text.includes("You're fin:")) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: "First result.", clientKey: "first" })
    } else if (turn.text.includes("Check again")) {
      await next.promise
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Second result.", clientKey: "second" })
    }
    return "ok"
  })
  const child = await f.start("checks", "Run checks")
  await f.w.settle()
  const sent = await f.w.agents.send(f.apex.caller, { to: "checks", text: "Check again", clientKey: "again" })
  assert.ok(!("refused" in sent))
  await until("next check", () => f.w.prompts.some(prompt => prompt.text.includes("Check again")))
  for (const view of ["report", "outcome"] as const) {
    const read = await f.w.agents.read(f.apex.caller, { child, view })
    assert.ok("text" in read)
    assert.equal(read.text, "Currently working.\ndone:\nFirst result.")
  }
  next.resolve()
  await f.w.settle()
  assert.deepEqual(f.reports(child).map(report => report.summary), ["First result.", "Second result."])
  await f.w.close()
}

async function askedReports(): Promise<void> {
  // A Fin that ends a turn on its reply, asked to report, reports: that's its result, and Mako writes nothing for it.
  const f = await world("asked", async (turn) => {
    if (turn.text.includes("You're fin:")) return "Labels finished; opened #12."
    if (turn.text.includes(FIN_REPORT_ASK)) {
      await turn.world.agents.report(turn.caller, { status: "done", summary: "Labelled everything; #12 is open.", clientKey: "labels" })
      return "Reported."
    }
    return "ok"
  })
  const child = await f.start("labels", "Label everything")
  await f.w.settle()
  assert.deepEqual(f.reports(child).map((report) => [report.status, report.implicit ?? false, report.summary]), [["done", false, "Labelled everything; #12 is open."]], "the report it made when asked")
  assert.equal(f.w.prompts.filter((prompt) => prompt.text.includes(FIN_REPORT_ASK)).length, 1, "asked once")
  assert.equal(f.heard().match(/"labels" \(Claude\) done/g)?.length, 1, "its Apex hears it once")
  console.log("asked: the Fin asked to report reports, and that's its result")
  await f.w.close()
}

async function askedAtStop(): Promise<void> {
  // Where the harness asks before a turn ends, the host's answer sends the Fin back once, and Mako's note never goes.
  const answers: (string | undefined)[] = []
  const f = await world("at-stop", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    answers.push(turn.world.agents.finStop(turn.conversation), turn.world.agents.finStop(turn.conversation))
    return "Labels finished."
  })
  const child = await f.start("labels", "Label everything")
  await f.w.settle()
  assert.deepEqual(answers, [FIN_STOP_ASK, undefined], "sent back once a turn")
  assert.equal(f.w.prompts.filter((prompt) => prompt.text.includes(FIN_REPORT_ASK)).length, 0, "no note after a turn its harness asked in")
  assert.equal(f.reports(child).at(-1)?.unfinished, true, "a Stop reminder also needs a report")
  // A turn that reported, or one whose harness holds work that wakes it, isn't sent back.
  const g = await world("at-stop-reported", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await turn.world.agents.report(turn.caller, { status: "done", summary: "Done.", clientKey: "done" })
    answers.push(turn.world.agents.finStop(turn.conversation))
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    return "Done."
  })
  await g.start("done", "Do it")
  await g.w.settle()
  assert.equal(answers.at(-1), undefined, "a report that stands lets the turn end")
  const h = await world("at-stop-held", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    turn.world.live.observe({ type: "live-agent", id: turn.conversation, agent: monitor({ kind: "working" }) })
    answers.push(turn.world.agents.finStop(turn.conversation))
    return "Monitor armed."
  })
  await h.start("watch", "Watch CI")
  await h.w.settle()
  assert.equal(answers.at(-1), undefined, "work its harness holds wakes it")
  // The hook's answer: the reason as a block, never when Claude already sent the turn back or holds a wake.
  const hook = claudeFinStop(() => FIN_STOP_ASK)
  const base = { session_id: "s", transcript_path: "/t", cwd: "/", hook_event_name: "Stop" as const }
  const signal = new AbortController().signal
  assert.deepEqual(await hook({ ...base, stop_hook_active: false }, undefined, { signal }), { decision: "block", reason: FIN_STOP_ASK })
  assert.deepEqual(await hook({ ...base, stop_hook_active: true }, undefined, { signal }), {}, "a turn sent back once ends")
  assert.deepEqual(await hook({ ...base, stop_hook_active: false, session_crons: [{ id: "c", schedule: "0 9 * * *", recurring: false, prompt: "Check CI." }] }, undefined, { signal }), {}, "a scheduled wake lets it end")
  assert.deepEqual(await claudeFinStop(() => undefined)({ ...base, stop_hook_active: false }, undefined, { signal }), {})
  console.log("at stop: the harness's hook sends the Fin back once, never after a report or with a wake held, and no note follows")
  await Promise.all([f.w.close(), g.w.close(), h.w.close()])
}

/**
 * A Thread the person gathered under an Apex (2026-12-22) had launched as a Thread of its own: its harness was listed no
 * agents_report and is never told its tools changed, yet Claude Code's Stop hook asked it twice to call one, as the
 * person talked to it. A turn the person starts in a Thread that was theirs before it joined answers them, unasked; a
 * turn its Apex sends reports as any Fin's does; and a session whose listing lacks the tool is never asked to call it.
 * Its turn's end is its report each time, which its Apex hears.
 */
async function gatheredThread(): Promise<void> {
  let own = ""
  let listed: ReadonlySet<string> = new Set(["agents_report", "agents_send"])
  const stops: (string | undefined)[] = []
  const f = await world("gathered", async (turn) => {
    if (turn.conversation !== own) return "ok"
    stops.push(turn.world.agents.finStop(turn.conversation))
    return turn.text.includes("Draft") ? "Here's the draft." : "Sent the summary."
  }, { toolsListed: (conversation) => conversation === own ? listed : new Set(["agents_report"]) })
  // An Apex leads Fins; the person's own Thread, started apart from it, is moved in.
  await f.start("helper", "Help out")
  await f.w.settle()
  own = (await f.w.apex("claude", "auto", undefined, "Email draft")).conversation
  const thread = (conversation: string) => f.w.store.journalPlacement(conversation)!.thread
  const gathered = await f.w.apexes.gather(thread(f.apex.conversation), [thread(own)], false, "person")
  assert.ok(!("refused" in gathered) && gathered.moved.length === 1, JSON.stringify(gathered))
  const name = gathered.moved[0]!.name
  const child = thread(own)
  const asked = () => f.w.prompts.filter((prompt) => prompt.conversation === own && prompt.text.includes(FIN_REPORT_ASK)).length
  const ended = () => f.reports(child).map((report) => [report.status, report.summary, report.implicit ?? false])

  f.w.say(own, "Draft the email to the vendor")
  await f.w.settle()
  assert.deepEqual(stops, [undefined], "the person's own turn isn't sent back to report")
  assert.equal(asked(), 0, "nor asked by Mako's note")
  assert.deepEqual(ended(), [["done", "Here's the draft.", true]], "its end is its report, which its Apex hears")

  const sent = await f.w.agents.send(f.apex.caller, { to: name, text: "Summarize where the vendor thread stands", clientKey: "summary" })
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  await f.w.settle()
  assert.deepEqual(stops.at(-1), FIN_STOP_ASK, "a turn its Apex sent is asked to report, as a Fin's is")
  assert.equal(asked(), 0, "by its harness, so no note follows")

  // Listed as a Thread of its own, it has no agents_report: Mako never asks for it.
  listed = new Set(["agents_send"])
  const again = await f.w.agents.send(f.apex.caller, { to: name, text: "Summarize it again", clientKey: "again" })
  assert.ok(!("refused" in again), JSON.stringify(again))
  await f.w.settle()
  assert.equal(stops.at(-1), undefined, "a session listed no agents_report isn't sent back to call it")
  assert.equal(asked(), 0, "nor asked by Mako's note")
  assert.deepEqual(ended().at(-1), ["done", "Sent the summary.", true], "its end is its report")
  console.log("gathered: the person's turn ends unasked, the Apex's is asked, and a session without agents_report never is")
  await f.w.close()
}

/**
 * A Thread that isn't a Fin, an automation's run, ended its turn on its Fins (2026-12-11, a run with one Fin per pull
 * request): its run read as over, its Thread was put away while six Fins worked, and it came back each time one
 * reported. `waitingOn` says what it still waits on, so its run goes on until the turn they wake ends it.
 */
async function leadWaitingOn(): Promise<void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const f = await world("lead-waiting", async (turn) => {
    if (!turn.text.includes("You're fin:")) return "ok"
    await held
    return "Bumped."
  })
  assert.equal(f.w.agents.waitingOn(f.apex.conversation), undefined, "nothing started: its turn's end is its end")
  await f.start("bump-codex", "Fix the codex bump")
  assert.match(f.w.agents.waitingOn(f.apex.conversation) ?? "", /bump-codex/, "a Fin at work holds it")
  const armed = await f.w.agents.turnWait(f.apex.caller, { on: [{ fin: "bump-codex" }], description: "Waiting for the codex bump", clientKey: "bump" })
  assert.ok("wait" in armed, JSON.stringify(armed))
  assert.match(f.w.agents.waitingOn(f.apex.conversation) ?? "", /Waiting for the codex bump/, "so does a wait it armed")
  release()
  await f.w.settle()
  await until("the wait and the Fin's report to settle", () => f.w.agents.waitingOn(f.apex.conversation) === undefined)
  console.log("a lead's turn: its Fins and its wait hold it open; once they settle, nothing does")
  await f.w.close()
}

try {
  const only = process.argv.slice(2)
  const cases = {
    monitorArmed, monitorDied, monitorDropped, lateNotification, oneCeilingTimer, monitorPastCeiling, promiseAfterWake, commandCheckIn, queuedNotification, failedAfterProgress, unheardProgress, lostMonitor, unfinished, unfinishedHoldsAfter, unconfirmedReply, queuedContinuation, heldContinuation, earlierResult, askedReports, askedAtStop, gatheredThread, leadWaitingOn,
    wakeAfterEnd: async () => { for (const harness of ["claude", "cursor", "devin", "grok", "opencode"] as const) await wakeAfterEnd(harness) },
    noWakeAfterGrace: () => noWakeAfterGrace("codex"),
  }
  for (const [name, run] of Object.entries(cases)) if (!only.length || only.includes(name)) await run()
} finally {
  rmSync(root, { recursive: true, force: true })
}

import assert from "node:assert/strict"
import { AgentsWorld } from "./lib/agents-world.ts"
import { namedUuid } from "@mako/host/conversations/cloud-moves"
import { z } from "zod"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentCaller } from "@mako/host/contracts/agents"
import type { AgentsStartInput, AgentsStartResult } from "@mako/host/contracts/agent-tools"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import { automationTaskWords } from "@mako/host/contracts/automation-task-words"
import { automationOwner, type AutomationDefinitionInput, type AutomationProposal } from "@mako/host/contracts/automations"
import type { QueuedPromptEdit } from "@mako/host/contracts/live-queue"
import { CLUSTER_PROPOSES_AT, clusterWords, ownerNow, routePrompt, type RouteAnswer, type RouteAsk } from "@mako/host/contracts/routing"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { AutomationRoutes } from "@mako/host/conversations/automation-routes"
import { AutomationTool } from "@mako/host/conversations/automation-tool"
import { RoutingRecords } from "@mako/host/conversations/routing-records"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import { AutomationStore } from "@mako/host/workspaces/automation-store"
import { Automations, type AutomationThreadReading } from "@mako/host/workspaces/automations"

/**
 * An automation's `to` (design §25) end to end, with the host's real Automations, AutomationRoutes and RoutingRecords
 * and everything outside them faked: the Apexes here and their conversations, the router's model, a Fin's start and
 * each Thread's turn. Composition (`core.ts`) asks the routes before a run's own Thread starts, as this does.
 * `npx tsx scripts/test-automation-routes.ts`, in `npm run test:automations`.
 */

const scratch = await mkdtemp(join(tmpdir(), "mako-automation-routes-"))
let passed = 0
async function test(name: string, run: () => Promise<void> | void) {
  await run()
  passed += 1
  console.log(`ok ${name}`)
}

const MOBILE = "11111111-1111-4111-8111-111111111111"
const BACKEND = "22222222-2222-4222-8222-222222222222"
const apexList: ApexEntry[] = [
  { thread: MOBILE, name: "Mobile", handle: "app-mob1", conversation: "conv-mobile", description: "The iOS and Android apps.\nNot: the API (Backend).", createdAt: 1, from: "new", by: "person", folder: "/x" },
  { thread: BACKEND, name: "Backend", handle: "app-bak2", conversation: "conv-backend", description: "The API and database.", createdAt: 2, from: "new", by: "person", folder: "/x" },
]

interface Held { id: string; text: string; status: string }

function world(name: string, start?: (caller: AgentCaller, input: AgentsStartInput) => Promise<AgentsStartResult>, session = "session-backend") {
  const clock = { now: Date.parse("2026-11-28T09:00:00Z") }
  const held = new Map<string, Held[]>()
  const threads = new Map<string, AutomationThreadReading>()
  const own: string[] = []
  const fins: { caller: AgentCaller; input: AgentsStartInput }[] = []
  const told: { conversation: string; text: string }[] = []
  const removed: QueuedPromptEdit[] = []
  const asked: RouteAsk[] = []
  let answer: (ask: RouteAsk) => RouteAnswer = () => ({ level: "none", why: "nothing fits" })
  const records = new RoutingRecords(join(scratch, name, "routing.json"), () => clock.now)
  const apexes = {
    entries: () => apexList,
    named: (ref: string) => apexList.find((apex) => apex.handle === ref || apex.name.toLowerCase() === ref.toLowerCase()),
    deliver: (thread: string, request: string, text: string) => {
      const apex = apexList.find((each) => each.thread === thread)
      if (!apex?.conversation) return { refused: "not here" }
      const list = held.get(apex.conversation) ?? []
      if (!list.some((each) => each.id === request)) list.push({ id: request, text, status: "queued" })
      held.set(apex.conversation, list)
      threads.set(apex.conversation, { state: "working" })
      return { conversation: apex.conversation }
    },
    tell: (conversation: string, _key: string, text: string) => void told.push({ conversation, text }),
  }
  const routes = new AutomationRoutes({
    apexes: () => apexes,
    router: () => ({ route: async (ask) => { asked.push(ask); return answer(ask) } }),
    records: () => records,
    live: {
      held: (id) => ({ requests: held.get(id) ?? [] }),
      editQueued: (id, input) => {
        removed.push(input)
        held.set(id, (held.get(id) ?? []).filter((each) => each.id !== input.requestId))
      },
    },
    startFin: async (caller: AgentCaller, input: AgentsStartInput): Promise<AgentsStartResult> => {
      fins.push({ caller, input })
      if (start) return start(caller, input)
      return { child: "fin-thread", name: input.name ?? "fin", conversation: `fin:${input.clientKey}`, state: "working", tree: { running: 1, started: 1, of: { started: 48 } }, next: "" }
    },
    sessionOf: (thread) => (thread === MOBILE ? "session-mobile" : thread === BACKEND ? session : undefined),
    now: () => clock.now,
  })
  const automations = new Automations({
    store: new AutomationStore(join(scratch, name, "state")),
    scheduler: { start: () => () => {} },
    emit: () => {},
    openProjects: () => [],
    // As core.ts composes it: the run's `to` first, its own Thread otherwise.
    startThread: async (launch) => {
      const routed = await routes.route(launch)
      if (routed.kind === "apex") return routed
      own.push(launch.conversationId)
      threads.set(launch.conversationId, { state: "working" })
      held.set(launch.conversationId, [{ id: launch.requestId, text: launch.text, status: "dispatching" }])
      return routed.to ? { to: routed.to } : {}
    },
    threadOf: (conversation) => threads.get(conversation) ?? { state: "unknown" },
    stopThread: async () => {},
    runGate: async () => ({ exit: 0, stdout: "", stderr: "" }),
    head: async () => undefined,
    tell: async () => {},
    asks: { raise: () => "ask", settle: () => {} },
    now: () => clock.now,
  })
  routes.runs = automations
  return {
    clock, held, threads, own, fins, told, removed, asked, records, routes, automations,
    answers: (next: (ask: RouteAsk) => RouteAnswer) => void (answer = next),
  }
}

let projects = 0
async function project(definitions: AutomationDefinitionInput[]): Promise<string> {
  projects += 1
  const folder = join(scratch, `project-${projects}`)
  await mkdir(join(folder, ".mako"), { recursive: true })
  await writeFile(join(folder, ".mako", "automations.json"), JSON.stringify({ version: 2, automations: definitions }))
  return folder
}

type World = ReturnType<typeof world>
/** The person's Run now, having seen what it runs. */
async function byHand(at: World, folder: string, id: string, key: string) {
  const view = (await at.automations.reading(folder)).automations.find((each) => each.definition.id === id)
  const ran = await at.automations.runNow(folder, id, key, { kind: "person" }, view?.fingerprint)
  assert.ok("run" in ran, JSON.stringify(ran))
  return ran.run
}

/** The person turns it on, having seen it: its definition, as triggers fire it. */
async function approved(at: World, folder: string) {
  const view = (await at.automations.reading(folder)).automations[0]!
  await at.automations.setEnabled(folder, view.definition.id, true, view.fingerprint)
  return view.definition
}

/** Every Thread's turn ends: what's at work settles, so the next event isn't skipped as overlapping. */
async function done(at: World) {
  for (const conversation of at.threads.keys()) {
    at.threads.set(conversation, { state: "ended", status: "done", summary: "Done." })
    await at.automations.turnEnded(conversation)
  }
}

/** An event the account's receiver took, offered to this Mac as a cloud run would be. */
function event(summary: string, id: string) {
  return { kind: "event" as const, source: "github" as const, event: "issues", id, summary }
}

const brief = { objective: "Triage it." }
/** A proposal's `after`, as its `to`. */
const ToSchema = z.object({ to: z.string().optional() }).loose()
const toOf = (after: AutomationProposal["after"]) => ToSchema.parse(after).to

await test("to: new runs as a Thread of its own, as before, and keeps no routing record", async () => {
  const at = world("new")
  const folder = await project([{ id: "plain", name: "Plain", prompt: brief }])
  const run = await byHand(at, folder, "plain", "k1")
  assert.equal(at.own.length, 1)
  assert.equal(run.to, undefined)
  assert.equal(at.records.get(run.clientKey), undefined)
})

await test("to: apex with a standing Thread is a task in that Apex's own Thread, once per run, and the run follows its message", async () => {
  const at = world("named")
  const folder = await project([{ id: "nightly", name: "Nightly crash sweep", prompt: brief, thread: "standing", to: "apex:app-mob1" }])
  const run = await byHand(at, folder, "nightly", "k1")
  assert.equal(at.own.length, 0, "no Thread of its own")
  assert.equal(run.thread?.conversation, "conv-mobile")
  assert.deepEqual(run.to, { apex: MOBILE, name: "Mobile", via: "named" })
  const message = at.held.get("conv-mobile")![0]!
  const words = automationTaskWords(message.text)
  assert.ok(words, message.text)
  assert.equal(words.automation, "Nightly crash sweep")
  assert.equal(words.task, run.clientKey)
  assert.equal(words.via, "named")
  assert.match(words.body, /Triage it\./)
  assert.match(message.text, /It's yours: do it, or start a Fin for it/)
  // Its turn ends: the run settles with the Apex's reply, and the Apex's Thread isn't the run's (`run-of`).
  at.threads.set("conv-mobile", { state: "ended", status: "done", summary: "Swept: no new crashes." })
  await at.automations.turnEnded("conv-mobile")
  const settled = at.automations.runs(folder, "nightly")[0]!
  assert.equal(settled.status, "completed")
  assert.equal(settled.result?.summary, "Swept: no new crashes.")
  assert.equal(await at.automations.runOf("conv-mobile"), null, "the Apex's Thread is the Apex's, never the run's")
  assert.equal(automationOwner({ to: "apex:app-mob1" }), "app-mob1")
})

await test("an Apex's Thread carrying runs of two automations settles each when its own turn is done", async () => {
  const at = world("two")
  const folder = await project([
    { id: "a", name: "A", prompt: brief, thread: "standing", to: "apex:app-mob1" },
    { id: "b", name: "B", prompt: brief, thread: "standing", to: "apex:app-mob1" },
  ])
  await byHand(at, folder, "a", "k1")
  await byHand(at, folder, "b", "k2")
  assert.equal(at.held.get("conv-mobile")!.length, 2)
  at.threads.set("conv-mobile", { state: "ended", status: "done", summary: "Both done." })
  await at.automations.turnEnded("conv-mobile")
  assert.equal(at.automations.runs(folder, "a")[0]!.status, "completed")
  assert.equal(at.automations.runs(folder, "b")[0]!.status, "completed")
})

await test("to: apex with a new Thread each run is a Fin Mako starts for that Apex, under the run's key, whose report the Apex hears", async () => {
  const at = world("fin")
  const folder = await project([{ id: "deps", name: "Weekly deps", prompt: brief, thread: "new", to: "apex:app-bak2", start: { harness: "codex", access: "edits", place: "here", whenAway: "queue" } }])
  const run = await byHand(at, folder, "deps", "k1")
  assert.equal(at.fins.length, 1)
  const [fin] = at.fins
  assert.deepEqual(fin!.caller, { kind: "agent", session: "session-backend" }, "started as the Apex's own Fin")
  assert.equal(fin!.input.clientKey, run.clientKey, "a repeat of the run is the same Fin")
  assert.equal(fin!.input.harness, "codex")
  assert.equal(fin!.input.place, "here", "local admission must wait here even when another device has room")
  assert.equal(run.thread?.conversation, `fin:${run.clientKey}`)
  assert.equal(run.to?.fin, true)
})

const named = { id: "deps", name: "Weekly deps", prompt: brief, thread: "new", to: "apex:app-bak2" } as const

await test("an offer already assigned to this host overrides a named Apex's preferred device", async () => {
  const at = world("offered")
  const folder = await project([{ ...named, start: { place: "device:Studio" } }])
  const definition = await approved(at, folder)
  await at.automations.fire(folder, definition, event("New issue", "1"), "issue-1", { place: "here" })
  assert.equal(at.fins[0]?.input.place, "here")
})

await test("a full host queues one Apex Fin across scheduler retries and host restart", async () => {
  const folder = await project([named])
  const briefs: string[] = []
  const occupied = Promise.withResolvers<void>()
  const host = new AgentsWorld({
    root: folder, finLimit: () => 1, noRoomWatch: true,
    script: async turn => {
      if (turn.text.includes("You're fin:deps,")) briefs.push(turn.conversation)
      if (turn.text.includes("You're fin:busy,")) {
        occupied.resolve()
        await turn.world.hold(turn.conversation)
      }
      return "Done."
    },
  })
  try {
    const apex = await host.apex("claude")
    assert.ok(apex.caller.kind === "agent")
    const session = apex.caller.session
    const busy = await host.agents.start(apex.caller, { name: "busy", clientKey: "busy", cwd: folder, brief })
    assert.ok(!("refused" in busy) && busy.conversation)
    await occupied.promise
    const at = world("capacity", (caller, input) => host.agents.start(caller, input), session)
    const run = await byHand(at, folder, "deps", "once")
    const op = `start:${session}:${run.clientKey}`
    assert.deepEqual(host.store.queuedSpawns().map(each => each.op), [op])
    assert.equal(run.thread?.conversation, namedUuid(op))
    assert.equal(run.thread?.request, namedUuid(`${op}\nbrief`))
    assert.equal(run.to?.fin, true)
    await byHand(at, folder, "deps", "once")
    await host.restart()
    const back = world("capacity")
    const kept = await byHand(back, folder, "deps", "once")
    assert.deepEqual(kept.thread, run.thread)
    host.release(busy.conversation)
    await host.settle()
    assert.equal(host.store.queuedSpawns().length, 0)
    assert.deepEqual(briefs, [run.thread.conversation])
    assert.equal(at.fins.length + back.fins.length, 1)
    assert.equal(at.own.length + back.own.length, 0)
    back.threads.set(run.thread.conversation, { state: "ended", status: "done", summary: "Done." })
    await back.automations.turnEnded(run.thread.conversation)
    assert.equal(back.automations.runs(folder, "deps")[0]?.status, "completed")
  } finally {
    await host.close()
  }
})

for (const reply of ["remote", "lost", "conflict", "unavailable", "budget"] as const) {
  await test(`named Apex with ${reply} reply keeps one destination across restart`, async () => {
    const folder = await project([named])
    const at = world(reply, async () => {
      if (reply === "lost") throw new Error("lost after dispatch")
      if (reply !== "remote") return { refused: reply, why: reply }
      return { name: "deps", child: "elsewhere", place: "device:Studio", state: "working", next: "", tree: { running: 1, started: 1, of: { started: 1 } } }
    })
    const run = await byHand(at, folder, "deps", "once")
    assert.equal(run.status, "fired")
    if (reply === "budget") {
      assert.equal(run.thread?.conversation, at.own[0])
      assert.match(run.to?.missed ?? "", /budget/)
    } else {
      assert.equal(run.to?.fin, true)
      assert.equal(run.thread?.conversation, namedUuid(`start:session-backend:${run.clientKey}`))
    }
    if (reply === "remote") {
      assert.equal(run.thread?.thread, "elsewhere")
      assert.equal(run.thread.place, "device:Studio")
    }
    const back = world(reply)
    assert.deepEqual((await byHand(back, folder, "deps", "once")).thread, run.thread)
    assert.equal(at.fins.length + back.fins.length, 1)
    assert.equal(at.own.length + back.own.length, reply === "budget" ? 1 : 0)
    if (reply === "lost") {
      await back.automations.tick(back.clock.now + 61 * 60_000)
      const expired = await byHand(back, folder, "deps", "once")
      assert.match(expired.why ?? "", /outcome is unknown/)
      assert.equal(back.fins.length + back.own.length, 0)
    }
  })
}

await test("an Apex that isn't here leaves the run a Thread of its own, saying why, so nothing is lost", async () => {
  const at = world("gone")
  const folder = await project([{ id: "x", name: "X", prompt: brief, to: "apex:web-zzzz" }])
  const run = await byHand(at, folder, "x", "k1")
  assert.equal(at.own.length, 1)
  assert.match(run.to?.missed ?? "", /web-zzzz isn't on this device, so it ran as a Thread of its own/)
})

await test("to: route asks the router at receipt with the event's words, delivers a clear or likely run to that Apex with why, and keeps a record", async () => {
  const at = world("route")
  const folder = await project([{ id: "issues", name: "New issues", prompt: brief, to: "route", triggers: [{ kind: "github", event: "issues", repo: "org/app" }] }])
  at.answers(() => ({ level: "likely", to: MOBILE, also: BACKEND, why: "a TestFlight crash on launch" }))
  const definition = await approved(at, folder)
  const run = await at.automations.fire(folder, definition, event("TestFlight build crashes on launch", "1"), "github-1")
  assert.equal(at.asked[0]!.source, "github")
  assert.match(at.asked[0]!.text, /TestFlight build crashes on launch/)
  assert.equal(at.asked[0]!.folder, folder)
  assert.equal(run.thread?.conversation, "conv-mobile")
  const words = automationTaskWords(at.held.get("conv-mobile")![0]!.text)!
  assert.equal(words.via, "routed")
  assert.equal(words.level, "likely")
  assert.equal(words.also, "Backend")
  assert.equal(words.why, "a TestFlight crash on launch")
  assert.match(at.held.get("conv-mobile")![0]!.text, /If it's Backend's, hand it off with agents_send kind handoff and this task/)
  const record = at.records.get(run.clientKey)!
  assert.equal(record.source, "github")
  assert.equal(record.level, "likely")
  assert.deepEqual(record.also, [BACKEND])
  assert.equal(ownerNow(record)?.to, MOBILE)
  assert.equal(record.conversation, "conv-mobile")
  assert.equal(record.request, run.thread?.request)
  // The next issue from the same automation, once that run is done: the router reads how that one went, as recent.
  at.threads.set("conv-mobile", { state: "ended", status: "done", summary: "Fixed." })
  await at.automations.turnEnded("conv-mobile")
  at.answers(() => ({ level: "clear", to: MOBILE, why: "an iOS crash" }))
  await at.automations.fire(folder, definition, event("Widget crash on iOS 18", "2"), "github-2")
  assert.deepEqual(at.records.recent(`automation:${folder}#issues`, (thread) => apexList.find((apex) => apex.thread === thread)?.handle)[1], { task: "New issues: TestFlight build crashes on launch", to: "app-mob1", level: "likely", by: "router" })
})

await test("unsure and none run as a Thread of their own; an unsure record keeps the two it could be, for its line's Send to", async () => {
  const at = world("unsure")
  const folder = await project([{ id: "triage", name: "Triage", prompt: brief, to: "route" }])
  at.answers(() => ({ level: "unsure", why: "the app or the API", could: [MOBILE, BACKEND] }))
  const definition = await approved(at, folder)
  const run = await at.automations.fire(folder, definition, event("Orders show 100x prices", "1"), "e1")
  assert.equal(at.own.length, 1)
  const record = at.records.get(run.clientKey)!
  assert.equal(record.level, "unsure")
  assert.deepEqual(record.also, [MOBILE, BACKEND])
  assert.equal(record.conversation, run.thread?.conversation)
  assert.equal(ownerNow(record)?.to, "thread")
})

await test("the person sends an unsure run to an Apex: it goes there as theirs, the run follows it, and the record keeps the correction for recent", async () => {
  const at = world("move")
  const folder = await project([{ id: "triage", name: "Triage", prompt: brief, to: "route" }])
  at.answers(() => ({ level: "unsure", why: "the app or the API", could: [MOBILE, BACKEND] }))
  const definition = await approved(at, folder)
  const run = await at.automations.fire(folder, definition, event("Orders show 100x prices", "1"), "e1")
  const moved = await at.routes.move(run.clientKey, { to: BACKEND })
  assert.ok("record" in moved, JSON.stringify(moved))
  const message = at.held.get("conv-backend")![0]!
  const words = automationTaskWords(message.text)!
  assert.equal(words.moved, true)
  assert.match(words.body, /Orders show 100x prices/, "the run's words go with it")
  assert.equal(moved.record.conversation, "conv-backend")
  assert.deepEqual(moved.record.owners.map((owner) => [owner.to, owner.by]), [["thread", "router"], [BACKEND, "person"]])
  const followed = at.automations.runs(folder, "triage")[0]!
  assert.equal(followed.thread?.conversation, "conv-backend", "the run settles with Backend's turn now")
  assert.equal(followed.to?.apex, BACKEND)
  assert.deepEqual(at.records.recent(`automation:${folder}#triage`, (thread) => apexList.find((apex) => apex.thread === thread)?.handle), [{ task: "Triage: Orders show 100x prices", to: "app-bak2", level: "unsure", by: "person" }])
  // A repeat of the move changes nothing.
  const again = await at.routes.move(run.clientKey, { to: BACKEND })
  assert.ok("record" in again)
  assert.equal(at.held.get("conv-backend")!.length, 1)
})

await test("moving a routed run off an Apex takes its message back while queued, or tells that Apex once it took it", async () => {
  const at = world("back")
  const folder = await project([{ id: "triage", name: "Triage", prompt: brief, to: "route" }])
  at.answers(() => ({ level: "clear", to: MOBILE, why: "an iOS crash" }))
  const definition = await approved(at, folder)
  const queued = await at.automations.fire(folder, definition, event("Crash one", "1"), "e1")
  const toThread = await at.routes.move(queued.clientKey, { to: "thread" })
  assert.ok("record" in toThread, JSON.stringify(toThread))
  assert.equal(at.removed.length, 1, "still queued: taken back")
  assert.equal(at.held.get("conv-mobile")!.length, 0)
  assert.equal(at.own.length, 1, "it runs as a Thread of its own now")
  await done(at)
  const taken = await at.automations.fire(folder, definition, event("Crash two", "2"), "e2")
  at.held.get("conv-mobile")!.find((each) => each.id === taken.thread?.request)!.status = "dispatching"
  const toBackend = await at.routes.move(taken.clientKey, { to: BACKEND })
  assert.ok("record" in toBackend)
  assert.equal(at.removed.length, 1)
  assert.match(at.told[0]!.text, /moved the task .* to Backend\. It isn't yours any more/)
})

await test("a cluster of unowned work proposes a new Apex once three share it within 14 days, never one alone; × mutes it", async () => {
  const at = world("cluster")
  const folder = await project([{ id: "hooks", name: "Stripe hooks", prompt: brief, to: "route" }])
  const definition = await approved(at, folder)
  at.answers(() => ({ level: "none", why: "no Apex covers billing", cluster: "Billing alerts" }))
  for (let index = 1; index < CLUSTER_PROPOSES_AT; index += 1) {
    await at.automations.fire(folder, definition, event(`invoice.failed ${index}`, `${index}`), `e${index}`)
    await done(at)
  }
  assert.deepEqual(at.records.clusters(), [], "two aren't a cluster")
  at.answers(() => ({ level: "none", why: "no Apex covers billing", cluster: "billing alerts!" }))
  at.clock.now += 3 * 86_400_000
  await at.automations.fire(folder, definition, event("invoice.failed 3", "3"), "e3")
  await done(at)
  const [proposal] = at.records.clusters()
  assert.ok(proposal)
  assert.equal(proposal.count, 3)
  assert.equal(proposal.key, "billing alerts")
  assert.equal(proposal.folder, folder)
  assert.equal(proposal.titles[0], "Stripe hooks: invoice.failed 3")
  assert.equal(clusterWords(proposal, at.clock.now), "3 tasks in 3 days had no Apex")
  // One of them since sent to an Apex by the person no longer counts toward it.
  await at.routes.move(at.records.of(at.own[0]!)[0]!.key, { to: BACKEND })
  assert.deepEqual(at.records.clusters(), [])
  at.answers(() => ({ level: "none", why: "no Apex covers billing", cluster: "Billing alerts" }))
  await at.automations.fire(folder, definition, event("invoice.failed 4", "4"), "e4")
  await done(at)
  assert.equal(at.records.clusters().length, 1)
  at.records.mute("Billing alerts")
  assert.deepEqual(at.records.clusters(), [], "muted for 30 days")
  at.clock.now += 31 * 86_400_000
  await at.automations.fire(folder, definition, event("invoice.failed 5", "5"), "e5")
  assert.deepEqual(at.records.clusters(), [], "the old ones are past the 14 days; one new one alone proposes nothing")
})

await test("the composer's routed send keeps why for its line, and a chip the person took off is a correction recent reads", async () => {
  const at = world("compose")
  const sent = at.routes.sent({ request: "req-1", conversation: "conv-mobile", to: MOBILE, level: "clear", why: "TestFlight crash", text: "The TestFlight build crashes on launch on iOS 18.2", folder: "/x" })!
  assert.equal(sent.key, "compose:req-1")
  assert.deepEqual(sent.owners.map((owner) => [owner.to, owner.by]), [[MOBILE, "router"]])
  assert.deepEqual(at.records.of("conv-mobile").map((record) => record.why), ["TestFlight crash"])
  const kept = at.routes.sent({ routed: BACKEND, level: "clear", why: "an API bug", text: "Fix the orders endpoint docs", folder: "/x" })!
  assert.deepEqual(kept.owners.map((owner) => [owner.to, owner.by]), [[BACKEND, "router"], ["thread", "person"]])
  const recent = at.records.recent("composer:/x", (thread) => apexList.find((apex) => apex.thread === thread)?.handle)
  assert.deepEqual(recent[0], { task: "Fix the orders endpoint docs", to: null, level: "clear", by: "person" })
  // The router's prompt carries them.
  const prompt = JSON.parse(routePrompt({ task: "Fix docs", source: "composer", apexes: [], recent }))
  assert.equal(prompt.recent[0].by, "person")
  // A "Move to a Thread" from its line is the person's correction too.
  const moved = await at.routes.move("compose:req-1", { to: "thread" })
  assert.ok("record" in moved)
  assert.equal(ownerNow(moved.record)?.by, "person")
})

await test("records survive a restart; a broken one is passed over, not the file", async () => {
  const path = join(scratch, "restart", "routing.json")
  const first = new RoutingRecords(path)
  first.keep({ key: "compose:a", at: Date.now(), source: "composer", sourceKey: "composer:/x", title: "A", level: "none", why: "w", cluster: "c", owners: [{ to: "thread", at: Date.now(), by: "router" }] })
  await first.flushed()
  const text = JSON.parse(await (await import("node:fs/promises")).readFile(path, "utf8"))
  text.records.push({ key: 3 })
  await writeFile(path, JSON.stringify(text))
  const second = new RoutingRecords(path)
  assert.equal(second.get("compose:a")?.title, "A")
  assert.equal(second.of("nothing").length, 0)
})

await test("an Apex's proposed automation is its own: approving it makes the Apex its owner", async () => {
  const folder = await project([])
  const asks = new Map<string, AgentAsk[]>()
  const gate = new AgentAskGate({
    open: (id) => asks.get(id) ?? [],
    raise: (id, ask) => void asks.set(id, [...(asks.get(id) ?? []), ask]),
    settle: (id, ask) => {
      const found = asks.get(id)?.find((each) => each.id === ask)
      asks.set(id, (asks.get(id) ?? []).filter((each) => each.id !== ask))
      return found
    },
  })
  const automations = new Automations({
    store: new AutomationStore(join(scratch, "owned-state")),
    scheduler: { start: () => () => {} },
    emit: () => {},
    openProjects: () => [folder],
    startThread: async () => ({}),
    threadOf: () => ({ state: "ended", status: "failed", summary: "The crash log wasn't there." }),
    stopThread: async () => {},
    runGate: async () => ({ exit: 0, stdout: "", stderr: "" }),
    head: async () => undefined,
    tell: async () => {},
    asks: { raise: (conversation, want) => gate.ask(conversation, want).id, settle: () => {} },
  })
  const tool = new AutomationTool({ conversationOf: (session) => session, tier: () => "auto", folderOf: () => folder, automations: () => automations, gate, apexOf: (id) => (id === "conv-mobile" ? { handle: "app-mob1" } : undefined) })
  const mine = await tool.act({ kind: "agent", session: "conv-mobile" }, { action: "create", definition: { id: "crash-sweep", name: "Crash sweep", prompt: brief, thread: "standing" }, clientKey: "c1" })
  assert.ok("proposal" in mine && mine.outcome === "proposed", JSON.stringify(mine))
  const proposal = automations.proposal(mine.proposal)!
  assert.equal(toOf(proposal.after), "apex:app-mob1")
  const named = await tool.act({ kind: "agent", session: "conv-mobile" }, { action: "create", definition: { id: "for-backend", name: "For Backend", prompt: brief, to: "apex:app-bak2" }, clientKey: "c2" })
  assert.ok("proposal" in named && named.outcome === "proposed")
  assert.equal(toOf(automations.proposal(named.proposal)!.after), "apex:app-bak2", "one it names elsewhere stays so")
  const plain = await tool.act({ kind: "agent", session: "conv-other" }, { action: "create", definition: { id: "plain", name: "Plain", prompt: brief }, clientKey: "c3" })
  assert.ok("proposal" in plain && plain.outcome === "proposed")
  assert.equal(toOf(automations.proposal(plain.proposal)!.after), undefined, "a plain Thread's goes to a Thread of its own")
  await automations.decide(mine.proposal, true)
  const owned = (await automations.reading(folder)).automations.find((view) => view.definition.id === "crash-sweep")!
  assert.equal(automationOwner(owned.definition), "app-mob1")
  assert.deepEqual(automations.pausedFor(apexList[0]!), [], "off: nothing to say")
  // On, and paused after three failed runs: its owner's turn note says so (`Apexes.pausedLines` reads this).
  await automations.setEnabled(folder, "crash-sweep", true, owned.fingerprint)
  for (const key of ["r1", "r2", "r3"]) {
    const ran = await automations.runNow(folder, "crash-sweep", key)
    assert.ok("run" in ran)
    await automations.turnEnded(ran.run.thread!.conversation)
  }
  const [paused] = automations.pausedFor(apexList[0]!)
  assert.equal(paused?.name, "Crash sweep")
  assert.match(paused?.why ?? "", /Paused after 3 failed runs in a row/)
  assert.deepEqual(automations.pausedFor(apexList[1]!), [], "Backend owns none")
})

await rm(scratch, { recursive: true, force: true })
console.log(`${passed} automation route checks passed`)

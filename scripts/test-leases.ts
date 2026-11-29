import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inServiceOrder, NOW_MS, personWroteAt, priorityOf, waitWords } from "@mako/host/contracts/leases"
import { BuildSlots } from "@mako/host/workspaces/build-slots"
import { AgentsWorld } from "./lib/agents-world.ts"
import { randomUUID } from "node:crypto"
import { PrincipalIdSchema, SessionIdSchema } from "@mako/host/contracts/thread-identity"

/**
 * One lease vocabulary and priority classes (`contracts/leases.ts`): Now (the person wrote within ten minutes), Soon
 * (what Now waits on, one way), Background; served by class, fairly across Apexes, then by age, on the build slots and
 * the Fin start queue alike; an exclusive suite holds the room alone; a wait names its holder.
 */

const root = mkdtempSync(join(tmpdir(), "mako-leases-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}

try {
  // ── Classes come from facts.
  {
    const now = 1_000_000_000
    assert.equal(priorityOf({ personAt: now - 60_000 }, now), "now", "the person wrote a minute ago")
    assert.equal(priorityOf({ personAt: now - NOW_MS - 1 }, now), "background", "past ten minutes it's routine")
    assert.equal(priorityOf({ lifted: true }, now), "soon", "what Now waits on")
    assert.equal(priorityOf({ personAt: now, lifted: true }, now), "now")
    const agent = { kind: "agent", session: SessionIdSchema.parse(randomUUID()) } as const
    const person = { kind: "person", principal: PrincipalIdSchema.parse(randomUUID()) } as const
    assert.equal(personWroteAt([{ createdAt: 5 }, { actor: agent, createdAt: 9 }, { actor: person, createdAt: 7 }]), 7, "only the person's own messages count, never an agent's")
    assert.equal(personWroteAt([{ actor: { kind: "service", name: "apex" }, createdAt: 9 }]), undefined, "nor Mako's")
  }
  console.log("classes: from what the person did, never an agent's word")

  // ── The order: class, then a fair share across Apexes, then age.
  {
    const item = (id: string, priority: "now" | "soon" | "background", group: string, at: number) => ({ id, priority, group, at })
    const items = [
      item("m1", "background", "mobile", 1), item("m2", "background", "mobile", 2), item("m3", "background", "mobile", 3),
      item("b1", "background", "backend", 4), item("w1", "soon", "web", 5), item("n1", "now", "design", 6), item("b2", "background", "backend", 7),
    ]
    assert.deepEqual(inServiceOrder(items, (each) => each).map((each) => each.id), ["n1", "w1", "m1", "b1", "m2", "b2", "m3"],
      "Now first, then Soon; then one each from Mobile and Backend in turn, so Mobile's three can't starve Backend's two")
  }
  console.log("order: class, then round robin across Apexes, then age")

  // ── Build slots: the same order, an exclusive suite alone, and a wait that names the holder.
  {
    const slots = new BuildSlots(() => 2)
    slots.recovered()
    const a = slots.take({ key: "a", label: "the full check of Mobile", group: "mobile" })
    const b = slots.take({ key: "b", label: "the quick check of Mobile", group: "mobile" })
    const c = slots.take({ key: "c", label: "the quick check of Mobile's fin:widget", group: "mobile" })
    const d = slots.take({ key: "d", label: "the quick check of Backend", group: "backend" })
    const e = slots.take({ key: "e", label: "the full check of Design", group: "design", priority: "now" })
    assert.deepEqual([a.held(), b.held(), c.held(), d.held(), e.held()], [true, true, false, false, false])
    assert.deepEqual([e.ahead(), c.ahead(), d.ahead()], [0, 1, 2], "Now goes first; then Mobile's and Backend's by when each began to wait")
    assert.match(waitWords("a build slot", slots.reading().held), /^Waits for a build slot: the full check of Mobile and 1 more have it \(since \d\d:\d\d UTC\)$/)
    a.release()
    assert.equal(e.held(), true, "the person's waiting check takes the next slot")
    // An exclusive suite waits for the room to empty and holds it alone; nothing behind it goes ahead meanwhile.
    const x = slots.take({ key: "x", label: "the exclusive suite of Backend", group: "backend", priority: "now", exclusive: true })
    b.release()
    assert.equal(x.held(), false, "it waits while anything else runs")
    assert.equal(c.held(), false, "and what's behind it doesn't jump in")
    e.release()
    assert.equal(x.held(), true, "the room empty, it holds it")
    assert.equal(c.held(), false, "alone")
    x.release()
    assert.deepEqual([c.held(), d.held()], [true, true], "then the rest go")
    assert.equal(waitWords("room on this Mac", []), "Waits for room on this Mac")
  }
  console.log("build slots: by class and fair share, an exclusive suite alone, a wait naming its holder")

  // ── The Fin start queue, through the engine: the Apex the person just wrote to starts first when room frees.
  {
    let working = 0
    const w = new AgentsWorld({
      root: join(root, "queue"),
      script: (turn) => turn.text.includes("You're fin:") ? (working++, turn.world.hold(turn.conversation).then(() => (working--, "stopped"))) : "ok",
      finLimit: () => 1,
    })
    try {
      const backend = await w.apex("claude", "auto", undefined, "Backend")
      const design = await w.apex("claude", "auto", undefined, "Design")
      const brief = { objective: "Hold" }
      const one = await w.agents.start(backend.caller, { brief, name: "one", clientKey: "1", cwd: w.root })
      assert.ok(!("refused" in one))
      await until("one at work", () => working === 1)
      const two = await w.agents.start(backend.caller, { brief, name: "two", queue: true, clientKey: "2", cwd: w.root })
      const three = await w.agents.start(backend.caller, { brief, name: "three", queue: true, clientKey: "3", cwd: w.root })
      assert.ok(!("refused" in two) && two.state === "queued" && !("refused" in three) && three.state === "queued")
      // The person writes to Design and it asks for a Fin: their waiting work goes first, though it came last.
      w.say(design.conversation, "Make the icon set")
      await until("Design's turn", () => w.prompts.some((prompt) => prompt.conversation === design.conversation))
      const icons = await w.agents.start(design.caller, { brief, name: "icons", queue: true, clientKey: "icons", cwd: w.root })
      assert.ok(!("refused" in icons) && icons.state === "queued" && /\(0 ahead\)/.test(icons.why ?? ""), `Now: nobody ahead of it: ${JSON.stringify(icons)}`)
      const waiting = (conversation: string) => w.agents.roster(conversation).flatMap((entry) => (entry.state.kind === "waiting" ? [entry.state.reason] : []))
      assert.deepEqual(waiting(backend.conversation), ["Queued: 1 ahead, your limit of Fins at once is in use", "Queued: 2 ahead, your limit of Fins at once is in use"], "Backend's wait behind it, their rows saying so")
      await w.agents.stop(backend.caller, { child: "one" })
      await until("a start once one ended", () => w.store.queuedSpawns().length === 2 && working === 1)
      assert.ok(w.store.edges().all.some((edge) => edge.name === "icons"), "the person's waiting work started first")
      await w.agents.stop(design.caller, { child: "all" })
      await w.agents.stop(backend.caller, { child: "all" })
    } finally {
      await w.close()
    }
  }
  console.log("the start queue: the Apex the person is waiting on goes first; the rest by fair share and age")

  // ── "Do this first", the person's on a Fin's row: a queued Fin of an Apex goes before the ones ahead of it.
  {
    let working = 0
    const w = new AgentsWorld({
      root: join(root, "first"),
      script: (turn) => turn.text.includes("You're fin:") ? (working++, turn.world.hold(turn.conversation).then(() => (working--, "stopped"))) : "ok",
      finLimit: () => 1,
    })
    try {
      const backend = await w.apex("claude", "auto", undefined, "Backend")
      const brief = { objective: "Hold" }
      const one = await w.agents.start(backend.caller, { brief, name: "one", clientKey: "1", cwd: w.root })
      assert.ok(!("refused" in one))
      await until("one at work", () => working === 1)
      await w.agents.start(backend.caller, { brief, name: "two", queue: true, clientKey: "2", cwd: w.root })
      await w.agents.start(backend.caller, { brief, name: "three", queue: true, clientKey: "3", cwd: w.root })
      const three = w.agents.roster(backend.conversation).find((entry) => entry.child?.name === "three")
      assert.ok(three, "three's row")
      assert.equal(w.agents.first(backend.conversation, three.nativeId), true, "the person put it first")
      assert.equal(w.agents.first(backend.conversation, "no-such-row"), false, "a row that isn't a Fin there puts nothing first")
      const queued = (conversation: string) => w.agents.roster(conversation).flatMap((entry) => (entry.state.kind === "waiting" ? [`${entry.child?.name}: ${entry.state.reason}`] : []))
      assert.deepEqual(queued(backend.conversation), ["three: Queued: 0 ahead, your limit of Fins at once is in use", "two: Queued: 1 ahead, your limit of Fins at once is in use"], "three is served first now, and its row says so")
      await w.agents.stop(backend.caller, { child: "one" })
      await until("a start once one ended", () => w.store.queuedSpawns().length === 1 && working === 1)
      assert.ok(w.store.edges().all.some((edge) => edge.name === "three") && !w.store.edges().all.some((edge) => edge.name === "two"), "three started before two")
      assert.equal(priorityOf({ first: true }, Date.now()), "now", "first is Now, from the person alone")
      await w.agents.stop(backend.caller, { child: "all" })
    } finally {
      await w.close()
    }
  }
  console.log("do this first: the person's press puts a queued Fin ahead of its Apex's others; a stray row puts nothing first")
} finally {
  rmSync(root, { recursive: true, force: true })
}

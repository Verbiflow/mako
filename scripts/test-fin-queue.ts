import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { AgentsStartResult } from "@mako/host/contracts/agent-tools"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * Room is each place's own, and what waits for it starts by itself (`npm run test:fin-queue`): Fins at work in the
 * cloud and on other devices, however many, hold back no start here; past this device's number a start waits, first
 * come first started, through a Fin ending, the number easing and the host going away; and a waiter that can't go
 * yet holds up nobody behind it. The reverse, a start elsewhere while this device is full, is `test-fins-cloud.ts`
 * and `test-fins-device-notices.ts`.
 */
const root = mkdtempSync(join(tmpdir(), "mako-fin-queue-"))

async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!done()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 80))
function went(answer: AgentsStartResult) {
  assert.ok(!("refused" in answer), JSON.stringify(answer))
  return answer
}

/** A device whose Fins work until they're let go, noting each brief as it starts. */
function device(name: string, limit: () => number, more: Partial<ConstructorParameters<typeof AgentsWorld>[0]> = {}) {
  const briefs: string[] = []
  const turns: string[] = []
  const at = new Map<string, string>()
  const world = new AgentsWorld({
    root: join(root, name),
    finLimit: limit,
    // Every start comes from the event that made its room, never from the next look.
    noRoomWatch: true,
    script: async (turn) => {
      const fin = /You're fin:(\S+?),/.exec(turn.text)?.[1]
      if (fin) {
        briefs.push(fin)
        at.set(fin, turn.conversation)
      } else if (![...at.values()].includes(turn.conversation)) return "ok"
      turns.push(turn.conversation)
      await turn.world.hold(turn.conversation)
      return "Done."
    },
    ...more,
  })
  const working = () => [...at].filter(([, conversation]) => world.live.atWork(conversation)).map(([fin]) => fin).sort()
  return { world, briefs, turns, working, end: (fin: string) => world.release(at.get(fin)!) }
}

/** Seventy Fins at work elsewhere, a full cloud and a tree past any old budget hold back nothing here. */
async function placesAreTheirOwn(): Promise<void> {
  const never = async (): Promise<never> => { throw new Error("no cloud start in this test") }
  const { world, working } = device("places", () => 3, {
    cloudFins: { harnesses: never, capture: never, reserve: never, start: never, cancel: never },
    cloudLimits: () => ({ atOnce: 3, running: 3 }),
  })
  try {
    const apex = await world.apex("claude")
    const start = (name: string) => world.agents.start(apex.caller, { name, clientKey: name, brief: { objective: `Do ${name}` }, cwd: world.root })
    const first = went(await start("first"))
    const edge = world.store.edges().of(first.child!)!
    const elsewhere = (index: number, place: string) => {
      const child = ThreadIdSchema.parse(randomUUID())
      const target = place === "cloud" ? { kind: "cloud" as const, thread: child } : { kind: "device" as const, device: randomUUID(), name: "Studio" }
      world.store.keepEdge({ ...edge, child, createdAt: Date.now() - 2 * 3_600_000, name: `away-${place}-${index}`, op: `${edge.op}-${place}-${index}`, asked: { ...edge.asked, place }, placed: { target, working: true } })
    }
    for (let index = 0; index < 67; index += 1) elsewhere(index, "device:Studio")
    for (let index = 0; index < 3; index += 1) elsewhere(index, "cloud")
    for (const name of ["second", "third"]) assert.notEqual(went(await start(name)).state, "queued", "Fins elsewhere take no room here")
    await until("all three at work", () => working().length === 3)
    assert.equal(went(await start("fourth")).state, "queued", "only this device's own number does")
    console.log("places: 70 Fins at work elsewhere and a full cloud held back no start here")
  } finally {
    await world.close()
  }
}

/** First come, first started: as one ends, and as the number eases after pressure. */
async function inOrder(): Promise<void> {
  let limit = 2
  const { world, briefs, working, end } = device("order", () => limit)
  try {
    const apex = await world.apex("claude")
    const start = (name: string, extra: { after?: string[] } = {}) => world.agents.start(apex.caller, { name, clientKey: name, brief: { objective: `Do ${name}` }, cwd: world.root, ...extra })
    for (const name of ["a", "b"]) went(await start(name))
    await until("a and b at work", () => working().length === 2)
    // One that starts after another is in line before the rest, and holds none of them up.
    assert.equal(went(await start("later", { after: ["b"] })).state, "queued")
    const c = went(await start("c"))
    assert.equal(c.state, "queued", "with no room a start waits without being asked to")
    assert.match(c.why ?? "", /\(0 ahead\)\.$/, "one that waits on b isn't ahead of it")
    for (const name of ["d", "e", "f"]) went(await start(name))
    end("a")
    await until("c in a's place", () => briefs.length === 3)
    assert.deepEqual(briefs, ["a", "b", "c"])
    // Pressure: the number drops below what works. Nobody is stopped, and an end starts nobody until it fits.
    limit = 1
    end("c")
    await until("c's end", () => working().length === 1)
    await settle()
    assert.deepEqual(briefs, ["a", "b", "c"], "one works and one fits")
    limit = 3
    world.agents.capacityChanged()
    await until("d and e once it eased", () => briefs.length === 5)
    await settle()
    assert.deepEqual(briefs, ["a", "b", "c", "d", "e"], "in the order they were asked, and no more than fit")
    // b's place may go before b's result is in, which is what "later" waits for: either way both go.
    end("b")
    await until("b's place taken", () => briefs.length === 6)
    end("d")
    await until("the last", () => briefs.length === 7)
    assert.deepEqual(briefs.slice(5).sort(), ["f", "later"])
    console.log("order: queued starts went first come first started as Fins ended and as the number eased, past one that waits on another Fin")
  } finally {
    await world.close()
  }
}

/** The host goes away, by a quit or a crash: those at work come back first, and what waited keeps its place in line. */
async function throughARestart(how: "restart" | "crashed"): Promise<void> {
  const { world, briefs, turns, working, end } = device(how, () => 2)
  try {
    const apex = await world.apex("claude")
    const start = (name: string) => world.agents.start(apex.caller, { name, clientKey: name, brief: { objective: `Do ${name}` }, cwd: world.root })
    for (const name of ["a", "b", "c", "d"]) went(await start(name))
    await until("a and b at work", () => working().length === 2)
    await world[how]()
    await until("a and b back", () => turns.length === 4)
    await settle()
    assert.deepEqual(working(), ["a", "b"], "the two that were at work, and not one that waited in their place")
    assert.deepEqual(briefs, ["a", "b"])
    assert.equal(world.store.queuedSpawns().length, 2, "both still wait")
    end("b")
    await until("c once b ended", () => briefs.length === 3)
    end("a")
    await until("d once a ended", () => briefs.length === 4)
    assert.deepEqual(briefs, ["a", "b", "c", "d"], "each started once, in order")
    console.log(`${how}: two at work came back first, and the two that waited started once each, in order`)
  } finally {
    await world.close()
  }
}

try {
  const cases = await Promise.allSettled([placesAreTheirOwn(), inOrder(), throughARestart("restart"), throughARestart("crashed")])
  for (const each of cases) if (each.status === "rejected") throw each.reason
  console.log("fin queue: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}

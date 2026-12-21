import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRefused } from "@mako/host/contracts/agents"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * Every count of Fins at work says the same number at one moment, and it's the number of Fins whose turn runs:
 * `agents_status` (`room.tree`, `room.here`), `agents_list`'s tree, a start's answer (`atOnce`), a queued start's and a
 * refused start's words, and what this device tells others it has (`capabilities`). The tree holds what made them
 * disagree on 2026-12-20: a lead whose turn ended waiting on its own Fins, its Fins below it (grandchildren of the
 * Apex), a Fin mid-turn, another Thread's Fin on the same device, a start queued for room, and a number that dropped
 * after they all started, so more are at work than it now takes.
 */

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

const root = mkdtempSync(join(tmpdir(), "mako-fin-counts-"))
let limit = 6
const USUAL = 6
const world = new AgentsWorld({
  root,
  finLimit: () => limit,
  finLowered: () => (limit < USUAL ? { normal: USUAL, why: "memory pressure; it takes one more each minute once that has eased for 5 minutes" } : undefined),
  later: () => () => {},
  script: async (turn) => {
    const fin = /You're fin:(\S+?),/.exec(turn.text)?.[1]
    if (fin === "lead") {
      // The lead starts its own two Fins and ends its turn: it waits on them, alive and holding no place.
      for (const name of ["below-1", "below-2"]) kept(await turn.world.agents.start(turn.caller, { name, brief: { objective: `Do ${name}` }, cwd: root, clientKey: name }))
      return "Started below-1 and below-2."
    }
    if (fin && fin !== "lead") {
      // below-1, below-2, mid-tool and neighbour: a turn that runs until the test ends.
      await turn.world.hold(turn.conversation)
      return "Cut."
    }
    return "ok"
  },
})

const until = async (what: string, check: () => boolean, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

try {
  const apex = await world.apex("claude", "full")
  const other = await world.apex("claude", "full", undefined, "another Thread")
  const conversations = new Map<string, string>()
  const start = async (caller: typeof apex.caller, name: string, extra: { role?: "lead" } = {}) => {
    const answer = kept(await world.agents.start(caller, { name, brief: { objective: `Do ${name}` }, cwd: root, clientKey: name, ...extra }))
    if (answer.conversation) conversations.set(name, answer.conversation)
    return answer
  }
  await start(other.caller, "neighbour")
  await start(apex.caller, "mid-tool")
  await start(apex.caller, "lead", { role: "lead" })

  // What runs, read from the live conversations themselves rather than from any count under test.
  const running = () => world.live.listed().filter((summary) => world.live.atWork(summary.session.id)).map((summary) => summary.session.id)
  const finsRunning = () => running().filter((conversation) => conversation !== apex.conversation && conversation !== other.conversation)
  await until("the two Fins below the lead", () => world.store.edges().all.filter((edge) => edge.name.startsWith("below-")).length === 2)
  const lead = conversations.get("lead")!
  await until("four Fins mid-turn and the lead waiting on its own", () => finsRunning().length === 4 && !world.live.atWork(lead))
  for (const name of ["below-1", "below-2"]) conversations.set(name, world.store.edges().all.find((edge) => edge.name === name)!.child)

  // The number drops under pressure after they started: 4 at work now, of the 2 it takes.
  limit = 2
  const refused = await world.agents.start(apex.caller, { name: "refused", brief: { objective: "Do refused" }, cwd: root, clientKey: "refused", queue: false })
  assert.ok("refused" in refused, "past the number, a start that would rather be refused is")
  const queued = kept(await world.agents.start(apex.caller, { name: "later", brief: { objective: "Do later" }, cwd: root, clientKey: "later" }))
  assert.equal(queued.state, "queued")
  const again = await world.agents.start(apex.caller, { name: "refused-again", brief: { objective: "Do refused-again" }, cwd: root, clientKey: "refused-again", queue: false })
  assert.ok("refused" in again)

  const status = kept(await world.agents.status(apex.caller, {}))
  const answered = kept(await world.agents.list(apex.caller, { scope: "tree" }))
  const listed = "tree" in answered ? answered : assert.fail("agents_list's tree scope answers with its tree's counts")
  const offered = world.agents.capabilities()
  console.log(JSON.stringify({ room: status.room, fins: status.fins, tree: listed.tree, atOnce: queued.atOnce, refused: refused.why, queued: queued.why, offered: offered.slots }, null, 2))

  // The truth: four Fins have a turn running on this device, three of them in the Apex's tree, one in another Thread's.
  const atWork = finsRunning().length
  assert.equal(atWork, 4)
  const words = "4 Fins are at work on this device (1 of them other Threads'), and it takes 2 at once for now, not its usual 6: memory pressure; it takes one more each minute once that has eased for 5 minutes. 2 past it: Fins already at work keep going when the number drops, and a Fin given new work goes on without waiting for room; a new start waits until fewer are at work"
  assert.deepEqual(status.room.here, { working: atWork, of: 2, others: 1, why: words }, "this device: every Thread's Fins at work, its number for now, and why more run than it takes")
  assert.deepEqual(status.room.tree, { running: 3, waiting: 1 }, "the tree: the three below the Apex at any depth with a turn running, and the lead that waits on its own")
  assert.equal(listed.tree.running, status.room.tree.running, "agents_list's tree counts what agents_status's does")
  assert.deepEqual(queued.atOnce, status.room.here, "a start's answer says this device's room as agents_status does")
  assert.equal(refused.why, `${words}. Leave queue out to have it start when there's room, or pass after: to start it after one of yours.`, "a refusal says the same count and why")
  assert.equal(again.why, `${words}. 1 queued start waits for room ahead of it. Leave queue out to have it start when there's room, or pass after: to start it after one of yours.`, "and the starts queued ahead of it, apart from the Fins at work")
  assert.equal(queued.why, `${words}; it starts by itself as soon as there's room (0 ahead).`, "a queued start says the same")
  assert.deepEqual(offered.slots, { used: 2, of: 2 }, "another device is told this one is full")
  // agents_status's `fins` is the Apex's own Fins by state: mid-tool, and the lead, which shows working while it waits.
  assert.equal(status.fins.working, 2)
  assert.equal(status.fins.queued, 1)

  // The number comes back: the words go, and the count stays what runs, the queued start included once it does.
  limit = 6
  const eased = kept(await world.agents.status(apex.caller, {}))
  assert.equal(eased.room.here?.why, undefined, "a plain count carries no words")
  assert.equal(eased.room.here?.working, finsRunning().length)
  console.log("fin counts: every surface says the Fins whose turn runs, by device and by tree, and why more run than the number")
} finally {
  for (const summary of world.live.listed()) world.release(summary.session.id)
  await world.close()
  rmSync(root, { recursive: true, force: true })
}

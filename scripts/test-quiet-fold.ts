import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { quietRequests, withoutQuietRuns } from "../src/lib/exchanges.ts"
import { projectLive } from "../src/state/live-projection.ts"
import type { LiveSnapshot } from "../src/lib/types.ts"
import { AgentsWorld } from "./lib/agents-world"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A quiet automation run in a standing Thread leaves no exchange there (`LiveConversations.foldQuiet`,
 * `LiveRequest.quiet`, `withoutQuietRuns`): its message and turn stay in the journal, across a restart, and are left out
 * of what's drawn; a run the person wrote into stays theirs. A conversation's open ask is on its listing line. Part of
 * `npm run test:automations`.
 */

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!check()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const root = testScratch("mako-quiet-fold-")
let w: AgentsWorld | undefined
try {
  w = new AgentsWorld({ root, script: (turn) => (turn.text.startsWith("Loose ends") ? "Nothing new: ending silent." : "Sure.") })
  const world = w
  const { conversation } = await world.apex("claude", "auto", undefined, "Loose ends")
  const done = (request: string) => () => world.live.snapshot(conversation)?.requests.find((each) => each.id === request)?.status === "completed"
  const asked = world.say(conversation, "Remember to check the auth Thread too.")
  await until(done(asked), "the person's turn")

  // A quiet run: its message and its turn, folded.
  const since = Date.now()
  const run = world.say(conversation, "Loose ends: the gate found two candidates.")
  await until(done(run), "the run's turn")
  assert.equal(world.live.foldQuiet(conversation, since, run), 1)
  const requests = () => world.live.snapshot(conversation)!.requests
  assert.deepEqual(requests().map((each) => [each.id === run ? "run" : "person", each.quiet ?? false]), [["person", false], ["run", true]])
  assert.equal(world.live.foldQuiet(conversation, since, run), 0, "folding twice changes nothing")

  // Kept in the journal: a restart reads it folded.
  await world.restart()
  await until(() => world.live.snapshot(conversation) !== null, "the conversation back")
  assert.equal(requests().find((each) => each.id === run)?.quiet, true, "the fold outlives the host")

  // A run the person wrote into is theirs: nothing is folded.
  const later = Date.now()
  const second = world.say(conversation, "Loose ends: one candidate.")
  await until(done(second), "the second run's turn")
  const reply = world.say(conversation, "Why that one?")
  await until(done(reply), "the person's reply")
  assert.equal(world.live.foldQuiet(conversation, later, second), 0)
  assert.ok(!requests().some((each) => each.id === second && each.quiet))

  // What its agent asked is on its listing line, loaded or read from its journal, so a window that hasn't read it in
  // still lists the ask (`askedListing`): a proposal an agent filed shows in the Inbox after a restart.
  const want = { kind: "proposal" as const, proposal: "p1", of: "rule" as const, change: "update" as const, target: "folder", name: "for this folder" }
  world.live.asks.raise(conversation, { id: "a1", at: Date.now(), want })
  assert.deepEqual([world.live.listedOne(conversation)?.waitingOn, world.live.listedOne(conversation)?.waitingFor], [world.live.askWaiting(conversation)?.line, "needs-you"])
  await world.restart()
  await until(() => world.live.listedOne(conversation) !== undefined, "the conversation listed again")
  assert.equal(world.live.listedOne(conversation)?.waitingOn, world.live.askWaiting(conversation)?.line, "the journal's line says it too")
  world.live.asks.settle(conversation, "a1")
  assert.equal(world.live.listedOne(conversation)?.waitingOn, undefined, "an answered ask leaves the line")
} finally {
  await w?.close()
}

// What's drawn leaves out the folded exchange and only it; the projection keeps every turn.
const blocks: LiveSnapshot["blocks"] = [
  { type: "user", requestId: "r1", text: "Remember to check the auth Thread too." },
  { type: "text", id: "t1", text: "Sure." },
  { type: "user", requestId: "r2", text: "Loose ends: the gate found two candidates." },
  { type: "text", id: "t2", text: "Nothing new: ending silent." },
  { type: "user", requestId: "r3", text: "Loose ends: one candidate." },
  { type: "text", id: "t3", text: "Continue the auth Thread." },
]
const projected = projectLive({ blocks, base: null, session: { status: "ready", harness: "claude" } })
const quiet = quietRequests([{ id: "r1" }, { id: "r2", quiet: true }, { id: "r3" }])
assert.deepEqual(projected.exchanges.map((exchange) => exchange.id), ["acp-request-r1", "acp-request-r2", "acp-request-r3"])
assert.deepEqual(withoutQuietRuns(projected.exchanges, quiet).map((exchange) => exchange.id), ["acp-request-r1", "acp-request-r3"])
assert.equal(withoutQuietRuns(projected.exchanges, new Set()), projected.exchanges, "nothing folded: the same list, no new render")
console.log("ok a quiet run in a standing Thread is folded out of what's drawn, kept in the journal, and a run the person joined stays; an open ask is on the listing line")

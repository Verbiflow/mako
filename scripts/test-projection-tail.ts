/**
 * A projection made a step at a time says what one made fresh of the same input does, on all four of its fields, by
 * deep-strict equality and by their JSON: where a released turn is read back, and wherever the tail it re-projects
 * starts. Every failing pin is named before the run stops, so a run on code that misses several says which.
 */
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { projectLive, type LiveProjection } from "../src/state/live-projection"
import { historyTurns, releaseEntries } from "../src/state/transcript-residency"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"

type ProjectionInput = Parameters<typeof projectLive>[0]
const misses: string[] = []

function pin(name: string, holds: boolean): void {
  if (!holds) misses.push(name)
}

function asFresh(name: string, projection: LiveProjection, input: ProjectionInput): void {
  const fresh = projectLive(structuredClone(input))
  for (const field of ["messages", "exchanges", "plan", "files"] as const) {
    pin(`${name}: ${field} as fresh`, isDeepStrictEqual(projection[field], fresh[field]))
    pin(`${name}: ${field}'s JSON as fresh`, JSON.stringify(projection[field]) === JSON.stringify(fresh[field]))
  }
}

function live(blocks: Entry[], more: Partial<ProjectionInput> = {}): ProjectionInput {
  return {
    blocks,
    base: null,
    history: { token: "view", blockStart: 0, blockEnd: blocks.length, turnStart: 0, earlierRequests: [], before: null },
    session: { status: "ready", harness: "codex" },
    ...more,
  }
}

// release-restore-adjacent: two short prompts nothing answered. The first is released, its placeholder drawn with the
// same words, so its prompt is the same message object; read back, it's the turn again, not the placeholder.
{
  const blocks = reduceLiveUpdates([], [
    { kind: "user", requestId: "q0", text: "Q0" },
    { kind: "user", requestId: "q1", text: "Q1" },
  ])
  const whole = projectLive(live(blocks))
  const turns = historyTurns(whole.exchanges, blocks, 0, [], 0)
  assert.deepEqual(turns.map((turn) => turn.id), ["acp-request-q0"], "the first prompt's turn is the one released")
  const released = projectLive(live(releaseEntries(blocks, 0, turns, "blocks"), { releasedTurns: turns }), whole)
  assert.equal(released.exchanges[0]?.unloaded, "Q0", "released, it's a placeholder")
  pin("release-restore-adjacent: the released prompt keeps its message", released.exchanges[0]?.prompt === whole.exchanges[0]?.prompt)
  const restored = projectLive(live(blocks), released)
  pin("release-restore-adjacent: read back, it's no placeholder", restored.exchanges[0]?.unloaded === undefined)
  asFresh("release-restore-adjacent", restored, live(blocks))

  // release-restore-identity: what didn't change keeps its object; what changed is made again.
  const again = projectLive(live(releaseEntries(blocks, 0, turns, "blocks"), { releasedTurns: turns }), released)
  pin("release-restore-identity: the same placeholder again is the same object", again.exchanges[0] === released.exchanges[0])
  pin("release-restore-identity: the turn read back isn't the placeholder", restored.exchanges[0] !== released.exchanges[0])
  pin("release-restore-identity: the unchanged prompt after it keeps its exchange", restored.exchanges[1] === released.exchanges[1])
}

assert.deepEqual(misses, [], `A step-by-step projection said what a fresh one doesn't:\n${misses.join("\n")}`)
console.log("projection tail: a released turn read back, and every tail, project as a fresh projection does")

// Where a harness compacts, learned from what it did (`conversations/context-room.ts`): on each harness as it
// reports one, then the rules one by one. What a Thread hears of it is in `test-fin-changes.ts`.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LiveSessionUsage } from "@mako/host/contracts/providers-acp"
import { ContextRoom } from "@mako/host/conversations/context-room"
import { SessionUsage } from "@mako/host/harnesses/session-usage"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const folder = mkdtempSync(join(tmpdir(), "mako-context-room-"))
const never = () => undefined
const session = (usage: LiveSessionUsage, over: { harness?: string; model?: string; nativeId?: string } = {}) =>
  ({ harness: over.harness ?? "claude", nativeId: over.nativeId ?? "one", settings: { model: over.model ?? "large" }, usage })
let rooms = 0
const room = (now?: () => number) => new ContextRoom(join(folder, `${++rooms}.json`), now)

try {
  // Each harness as it says a compaction (`usage.compaction`, held to its recordings by `test-usage-declarations.ts`):
  // what is left, or nothing until the next reply. Or no word at all, only a next reply that carries far less.
  for (const { provider, usage } of createHarnessHost(detachedHarnessContext(new NativeStores(false))).harnesses.list()) {
    for (const silent of [false, true]) {
      const meter = new SessionUsage()
      const reads = room()
      const report = (...said: Parameters<SessionUsage["observe"]>) => {
        const reading = meter.observe(...said)
        if (reading) reads.observe("one", session(reading, { harness: provider }), never)
      }
      report({ kind: "context", used: 210_000, size: 400_000 })
      report({ kind: "context", used: 240_000 })
      if (!silent) report({ kind: "compacted", ...usage.compaction.state === "implemented" && { after: 22_000 } })
      report({ kind: "context", used: 26_000 })
      report({ kind: "context", used: 90_000 })
      assert.deepEqual(reads.now(session(meter.current!, { harness: provider })), { used: 90_000, compactsAt: 240_000, left: 63 }, `${provider}${silent ? ", saying nothing of it" : ""}`)
    }
  }

  {
    const reads = room()
    const at = (used: number, asked?: number) => reads.observe("one", session({ used, size: 1_000_000 }), () => asked)
    at(300_000); at(368_000)
    assert.deepEqual(reads.now(session({ used: 368_000, size: 1_000_000 })), { used: 368_000 }, "nothing is said of a point nobody has seen")
    at(19_000)
    assert.deepEqual(reads.now(session({ used: 92_000, size: 1_000_000 })), { used: 92_000, compactsAt: 368_000, left: 75 })
    assert.equal(reads.now(session({ used: 92_000, size: 200_000 }))?.compactsAt, undefined, "the same model with another window compacts elsewhere")
    assert.equal(reads.now(session({ used: 92_000, size: 1_000_000 }, { model: "small" }))?.compactsAt, undefined)
    assert.equal(reads.near(session({ used: 300_000, size: 1_000_000 })), undefined)
    assert.equal(reads.near(session({ used: 330_000, size: 1_000_000 })), 38_000)
    assert.equal(reads.now(session({ size: 1_000_000 })), undefined, "a harness that hasn't reported says nothing")
  }
  {
    // One odd reading doesn't move the point, and the points outlive the host.
    const file = join(folder, "kept.json")
    const reads = new ContextRoom(file)
    for (const point of [366_000, 120_000, 370_000]) for (const used of [point, 20_000]) reads.observe("one", session({ used }), never)
    assert.equal(new ContextRoom(file).now(session({ used: 1 }))?.compactsAt, 366_000)
  }
  {
    // What only looks like a compaction.
    let clock = 0
    const reads = room(() => ++clock)
    const point = () => reads.now(session({ used: 1 }))?.compactsAt
    reads.observe("one", session({ used: 200_000 }), never)
    reads.observe("one", session({ used: 150_000 }), never)
    assert.equal(point(), undefined, "a harness that cleared old tool results")
    reads.observe("one", session({ used: 20_000 }, { nativeId: "two" }), never)
    assert.equal(point(), undefined, "another session of the harness")
    reads.observe("one", session({ used: 200_000 }, { nativeId: "two" }), never)
    reads.forget("one")
    reads.observe("one", session({ used: 20_000 }, { nativeId: "two" }), never)
    assert.equal(point(), undefined, "a rewound history")
    reads.observe("one", session({ used: 150_000 }, { nativeId: "two" }), never)
    const asked = clock + 0.5
    reads.observe("one", session({ compactedFrom: 150_000 }, { nativeId: "two" }), () => asked)
    assert.equal(point(), undefined, "a compaction the person asked for")
    reads.observe("one", session({ used: 20_000 }, { nativeId: "two" }), () => asked)
    reads.observe("one", session({ used: 180_000 }, { nativeId: "two" }), () => asked)
    reads.observe("one", session({ compactedFrom: 180_000 }, { nativeId: "two" }), () => asked)
    assert.equal(point(), 180_000, "the harness's own, after the one asked for")
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}
console.log("context room: where each harness compacts is learned from its own reports")

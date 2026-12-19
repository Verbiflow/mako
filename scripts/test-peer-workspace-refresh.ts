// A live peer Thread's Changes and Files ask its owner again while on screen and nothing else asked for a while
// (`followPeerWorkspace`): owner-side edits made with no agent working reached an open viewer only on window focus.
import assert from "node:assert/strict"
import { followPeerWorkspace, PEER_REFRESH_MS } from "../src/state/peer-workspace-refresh"

function desk() {
  let now = 0
  const timers = new Set<{ at: number; run: () => void }>()
  const answers = new Set<() => void>()
  const attention = new Set<() => void>()
  let attentive = true
  let reads = 0
  let answering = true
  const world = {
    get reads() { return reads },
    /** Whether a read answers: a refused or quiet owner's changes nothing here. */
    answering(on: boolean) { answering = on },
    answer() { for (const listener of answers) listener() },
    look(on: boolean) {
      attentive = on
      for (const listener of attention) listener()
    },
    pending() { return timers.size },
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const next = [...timers].sort((a, b) => a.at - b.at)[0]
        if (!next || next.at > end) break
        timers.delete(next)
        now = next.at
        next.run()
      }
      now = end
    },
    stop: followPeerWorkspace({
      read: () => {
        reads++
        if (answering) world.answer()
      },
      answered: (listener) => { answers.add(listener); return () => answers.delete(listener) },
      attentive: () => attentive,
      attention: (listener) => { attention.add(listener); return () => attention.delete(listener) },
      after: (run, ms) => {
        const timer = { at: now + ms, run }
        timers.add(timer)
        return () => timers.delete(timer)
      },
    }),
  }
  return world
}

// An idle owner, the panel on screen: one read every PEER_REFRESH_MS.
{
  const idle = desk()
  idle.advance(PEER_REFRESH_MS - 1)
  assert.equal(idle.reads, 0, "nothing before the wait")
  idle.advance(1)
  assert.equal(idle.reads, 1)
  idle.advance(60_000 - PEER_REFRESH_MS)
  const perMinute = idle.reads
  assert.equal(perMinute, Math.floor(60_000 / PEER_REFRESH_MS), "an idle panel reads at most 7 or 8 times a minute")
  console.log("idle panel, focused:", perMinute, "status reads a minute")
  idle.stop()
  idle.advance(60_000)
  assert.equal(idle.reads, perMinute, "a closed panel asks nothing")
  assert.equal(idle.pending(), 0)
}

// A busy agent's own reads answer every 3 s: each answer starts the wait over, so this asks nothing.
{
  const busy = desk()
  for (let at = 0; at < 60_000; at += 3_000) {
    busy.answer()
    busy.advance(3_000)
  }
  assert.equal(busy.reads, 0, "the agent's reads leave nothing to ask")
  busy.stop()
}

// A window in the background or not focused asks nothing; coming back arms the wait again.
{
  const away = desk()
  away.look(false)
  away.advance(120_000)
  assert.equal(away.reads, 0)
  assert.equal(away.pending(), 0)
  away.look(true)
  away.advance(PEER_REFRESH_MS)
  assert.equal(away.reads, 1)
  away.stop()
}

// A read that changes nothing (refused, the owner gone quiet, a read already under way) arms nothing more.
{
  const refused = desk()
  refused.answering(false)
  refused.advance(10 * 60_000)
  assert.equal(refused.reads, 1, "one read, then quiet until something answers or the window comes back")
  refused.answering(true)
  refused.look(true)
  refused.advance(PEER_REFRESH_MS)
  assert.equal(refused.reads, 2)
  refused.stop()
}
console.log("peer panel refresh: idle panels read every few seconds, busy, hidden and refused ones ask nothing more")

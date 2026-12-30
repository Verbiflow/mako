import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { followHostLog, type HostLogFields } from "@mako/host/base/host-log"
import { FROM_AGENTS } from "@mako/host/contracts/children"
import { FRONT_DOOR_GUIDANCE } from "@mako/host/contracts/agent-tools"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"
import { measureCoordination } from "./lib/coordination-measure.ts"

// These are scripted choices. The test checks what each driver sees and where the host sends each part.
const rules = FRONT_DOOR_GUIDANCE.join(" ")
for (const phrase of ["explicit recipients", "your own review", "active owner", "steer", "queue", "agents_answer", "uncertain", "Apex", "verified"]) assert.ok(rules.includes(phrase), phrase)
assert.doesNotMatch(rules, /If the message names|end your turn/)
const tokens = { input: 12, cacheRead: 7, cacheWrite: 3, output: 8, reasoning: 5 }
const turn = { id: "request", dispatchedAt: 1, spend: { provider: "fixture", tokens, at: 2 } }
assert.deepEqual(measureCoordination([turn, turn, { ...turn, id: "folded", joinedInto: turn.id }, { id: "other", dispatchedAt: 3 }], 4, null), {
  verified: null, elapsedMs: 4, turns: 2, wakes: 0, inferenceCalls: null, unknownTurns: 1,
  measured: { uncached: 12, cacheRead: 7, cacheWrite: 3, output: 8 },
})
const root = mkdtempSync(join(tmpdir(), "coordination-intent-"))
const solo = "Explain this line."
const mixed = "Ask the parser owner to check tabs. Review the docs yourself."
const part = "Check tabs in the parser."
try {
  for (const harness of STARTABLE) {
    const overlaps: (HostLogFields | undefined)[] = []
    const stop = followHostLog(line => {
      if (line.message === "wake report read") overlaps.push(line.fields)
    })
    const summary = "Verified the parser."
    const world = new AgentsWorld({
      root: join(root, harness),
      spend: () => ({ tokens }),
      script: async turn => {
        if (turn.text.includes("You're fin:parser")) {
          await turn.world.agents.report(turn.caller, { status: "done", summary, clientKey: "verified" })
        } else if (turn.text.includes(FROM_AGENTS) && turn.text.includes(summary)) {
          // An authorized reread still returns the report. Only aggregate coverage enters diagnostics.
          const read = await turn.world.agents.read(turn.caller, { child: "parser" })
          assert.ok(!("refused" in read) && read.text.includes(summary))
        } else if (turn.text.endsWith(mixed)) {
          const send = { to: "fin:parser", text: part, clientKey: "tabs" }
          const receipt = await turn.world.agents.send(turn.caller, send)
          assert.ok(!("refused" in receipt))
          const retry = await turn.world.agents.send(turn.caller, send)
          assert.ok(!("refused" in retry) && retry.deduped && retry.request === receipt.request)
          return "I reviewed the docs."
        }
        return "Done."
      },
    })
    try {
      const parent = await world.apex(harness)
      const began = performance.now()
      world.say(parent.conversation, solo)
      await world.settle(40)
      const snapshot = () => world.live.snapshot(parent.conversation)!.requests
      assert.equal(world.prompts.length, 1)
      assert.ok(!world.prompts[0]!.text.includes(FRONT_DOOR_GUIDANCE[0]))
      const result = measureCoordination(snapshot(), performance.now() - began, true)
      assert.equal(result.turns, 1)
      assert.equal(result.wakes, 0)
      assert.equal(result.measured?.uncached, 12)
      const child = await world.agents.start(parent.caller, { brief: { objective: "Fix the parser." }, harness, name: "parser", clientKey: "start", cwd: world.root })
      assert.ok(!("refused" in child) && child.conversation)
      await world.settle()
      assert.deepEqual(overlaps, [{ summary: "whole", exact: false, questions: 0, actions: 0 }])
      world.say(parent.conversation, mixed)
      await world.settle()
      const prompt = world.prompts.find(item => item.text.endsWith(mixed))
      assert.equal(prompt?.harness, harness)
      for (const line of FRONT_DOOR_GUIDANCE) assert.ok(prompt?.text.includes(line), harness)
      const received = world.prompts.filter(item => item.conversation === child.conversation && item.text.includes(part))
      assert.equal(received.length, 1)
      assert.ok(!received[0]!.text.includes(mixed))
      console.log(harness, "scripted solo", result)
    } finally {
      stop()
      await world.close()
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

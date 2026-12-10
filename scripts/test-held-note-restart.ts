import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FIN_REPORT_ASK } from "@mako/host/contracts/children"
import { AgentsWorld, TESTED_HARNESSES } from "./lib/agents-world.ts"

/**
 * Mako's own note to a Fin, cut by the host's exit before its harness took it (`npm run test:held-note-restart`).
 * A Fin's turn ended without agents_report, so Mako queued its ask to report (a turn-wait note), and the host stopped
 * while handing it over: the note was never sent, and waited again, paused by Mako (`unhandedRequest`). The next host
 * sent on only an Apex's paused messages, so the note stayed paused at the head of the Fin's queue, and every message
 * after it, the person's too, waited behind it for good (2026-12-10). Now the next host sends Mako's notes on as it
 * does an Apex's messages, once, and drops an ask to report the Fin has answered since; either way, what comes after
 * reaches the Fin. On every harness.
 */
const root = mkdtempSync(join(tmpdir(), "mako-held-note-restart-"))

async function until(what: string, done: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * A Fin on `harness` whose first turn ends without a report, the host stopping as Mako hands it its ask to report.
 * `reported`: the Fin reports before the restart (from a shell, say), so the held ask is moot.
 */
async function heldAsk(harness: string, reported: boolean): Promise<void> {
  let stall = false
  let fin = ""
  const word = `PINEAPPLE-${harness.toUpperCase()}`
  const world = new AgentsWorld({
    root: join(root, `${harness}-${reported ? "reported" : "unreported"}`),
    reportAsks: true,
    script: async (turn) => {
      if (turn.text.includes("You're fin:")) {
        // The next handoff to this Fin never reaches its harness until the host stops.
        stall = true
        return "Working on it."
      }
      if (turn.text.includes("Reply with the single word")) {
        // It reports this time, so no ask of Mako's follows this turn.
        await turn.world.agents.report(turn.caller, { status: "done", summary: word, clientKey: "reply" })
        return word
      }
      return "ok"
    },
    // The host stops while the ask is still being handed over: its harness never takes it.
    refusePrompt: (conversation) => (stall && conversation === fin ? new Promise<string | undefined>(() => {}) : undefined),
  })
  try {
    const apex = await world.apex("claude", "full")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Look at the build." }, name: "held", harness, cwd: world.root, clientKey: "held" })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    fin = started.conversation
    const ask = () => world.live.snapshot(fin)?.requests.find((request) => request.text === FIN_REPORT_ASK)
    await until("Mako's ask to report being handed over", () => ask()?.status === "dispatching" && ask()?.nativeDelivery?.evidence.kind === "prepared")
    assert.deepEqual(ask()?.actor, { kind: "service", name: "turn-wait" })
    if (reported) await world.agents.report(world.caller(fin), { status: "done", summary: "The build is green.", clientKey: "green" })
    stall = false
    await world.restart()
    await world.settle()
    // The person writes to the Fin after the restart, as the person did in the one-conversation proof.
    const said = world.say(fin, "Reply with the single word, please.")
    await until("the person's message reaching the Fin", () => world.prompts.some((prompt) => prompt.conversation === fin && prompt.text.includes("Reply with the single word")))
    await world.settle()
    const prompts = world.prompts.filter((prompt) => prompt.conversation === fin)
    const asks = prompts.filter((prompt) => prompt.text.includes(FIN_REPORT_ASK)).length
    const requests = world.live.snapshot(fin)!.requests
    const held = requests.find((request) => request.text === FIN_REPORT_ASK)!
    if (reported) {
      assert.equal(asks, 0, `${harness}: an ask the Fin answered before the restart is never sent`)
      assert.equal(held.status, "canceled", `${harness}: it's dropped, not left at the head of the queue`)
    } else {
      assert.equal(asks, 1, `${harness}: the ask the exit cut goes once on the next host`)
      assert.equal(held.status, "completed", `${harness}: and its turn ran`)
    }
    assert.equal(prompts.filter((prompt) => prompt.text.includes("Reply with the single word")).length, 1, `${harness}: the person's message reaches the Fin once`)
    assert.equal(requests.find((request) => request.id === said)?.status, "completed", `${harness}: and its turn ran`)
    assert.deepEqual(requests.filter((request) => request.status === "queued" || request.status === "held" || request.status === "dispatching").map((request) => request.text), [], `${harness}: nothing is left waiting`)
    assert.equal(new Set(requests.map((request) => request.id)).size, requests.length, `${harness}: no request twice`)
  } finally {
    await world.close()
  }
}

// Antigravity too: the fix is in no harness's code, and a Fin on any of them can be left so.
const harnesses = process.env.MAKO_TEST_HARNESSES ? TESTED_HARNESSES : [...TESTED_HARNESSES, "antigravity"]
try {
  for (const harness of harnesses) {
    await heldAsk(harness, false)
    await heldAsk(harness, true)
  }
  console.log(`held-note-restart: Mako's note an exit cut goes once, or is dropped once answered, and the queue moves on, on ${harnesses.length} harnesses`)
} finally {
  rmSync(root, { recursive: true, force: true })
}

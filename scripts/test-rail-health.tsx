import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { healthWords } from "@mako/host/contracts/apexes"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { HealthMarks } from "@/components/rail/health-marks"
import { offersDoFirst, pauseAllLabel } from "@/lib/pause-all-words"
import { doThisFirst, pauseAll, pauseAllStore, resumeAll } from "@/state/pause-all"

/**
 * Rail health, Pause all and Do this first (design §21, §33.4): an Apex's rail row counts what it holds, owes and
 * queues, only what isn't 0, its tip in words; Pause all and Resume all say which they do, on the desk's footer menu and
 * the phone's Apexes header alike, and reach the host; a Fin's row offers Do this first only while it waits for room
 * or works, and the press asks the host for that Fin.
 */

/** Markup's text, each tag dropped in one pass, so no tag can come of what's left. */
function textOf(html: string): string {
  let out = ""
  let inTag = false
  for (const char of html) {
    if (inTag) inTag = char !== ">"
    else if (char === "<") inTag = true
    else out += char
  }
  return out
}

// The row's counts, and the tip's words for each.
const marks = renderToStaticMarkup(createElement(HealthMarks, { health: { waiting: 1, owes: 1, queued: 2 } }))
assert.equal(textOf(marks), "↘1↗12", `what it holds, owes and queues: ${marks}`)
assert.match(marks, /data-apex-queued="2"/)
assert.match(marks, /aria-label="1 message from other Apexes wait for its next turn, It owes 1 answer, 2 Fins wait for room"/)
assert.deepEqual(healthWords({ waiting: 1, owes: 1, queued: 2 }), ["1 message from other Apexes wait for its next turn", "It owes 1 answer", "2 Fins wait for room"], "the row's tip, a line each")
assert.deepEqual(healthWords({ waiting: 3, owes: 2, queued: 1 }), ["3 messages from other Apexes wait for its next turn", "It owes 2 answers", "1 Fin waits for room"], "each with its noun's number")
const owesOnly = renderToStaticMarkup(createElement(HealthMarks, { health: { waiting: 0, owes: 2, queued: 0 } }))
assert.equal(textOf(owesOnly), "↗2", "a count of 0 draws nothing")
assert.deepEqual(healthWords({ waiting: 0, owes: 0, queued: 0 }), [], "and says nothing")

// Do this first: offered on a Fin that waits for room or works, never on one at rest or ended, nor without its Apex.
// SAFETY: a Fin reduced to what the offer reads, its child state.
const fin = (kind: "queued" | "working" | "idle" | "ended"): NativeAgent => ({ nativeId: "fin-1", title: "Sheet motion", state: { kind: "waiting" }, child: { thread: "t-fin", state: kind === "ended" ? { kind, outcome: "done" } : { kind } } }) as never
assert.equal(offersDoFirst(fin("queued"), "c-apex"), true, "a Fin waiting for room")
assert.equal(offersDoFirst(fin("working"), "c-apex"), true, "a Fin at work")
assert.equal(offersDoFirst(fin("idle"), "c-apex"), false, "nothing to put first")
assert.equal(offersDoFirst(fin("ended"), "c-apex"), false)
assert.equal(offersDoFirst(fin("working"), undefined), false, "no Apex conversation to ask through")
// SAFETY: an agent that isn't a Fin of an Apex has no `child`.
assert.equal(offersDoFirst({ nativeId: "a", state: { kind: "working" } } as never, "c-apex"), false, "only an Apex's Fin")

// What each press sends the host.
const sent: unknown[][] = []
// The bridge reduced to the three calls these presses make.
Object.assign(globalThis, { window: {
  mako: {
    agentsFirst: async (...args: unknown[]) => { sent.push(["agentsFirst", ...args]); return true },
    pauseAll: async () => { sent.push(["pauseAll"]); return 2 },
    resumeAll: async (...args: unknown[]) => { sent.push(["resumeAll", ...args]) },
  },
} })
await doThisFirst("c-apex", "fin-1")
assert.deepEqual(sent.shift(), ["agentsFirst", "c-apex", "fin-1"], "Do this first asks the host for that Fin, through its Apex")
assert.equal(pauseAllLabel(pauseAllStore.get().paused !== null), "Pause all work")
const before = Date.now()
await pauseAll()
assert.deepEqual(sent.shift(), ["pauseAll"], "Pause all reaches the host")
assert.ok((pauseAllStore.get().paused?.at ?? 0) >= before, "and stands from now")
assert.equal(pauseAllLabel(pauseAllStore.get().paused !== null), "Resume all work", "the same row then offers Resume all")
await resumeAll()
assert.deepEqual(sent.shift(), ["resumeAll", undefined], "Resume all resumes everything")
await resumeAll(["c-apex"])
assert.deepEqual(sent.shift(), ["resumeAll", ["c-apex"]], "an Apex's Overview resumes that Apex alone")

console.log("Rail health: the row's counts and tip, Do this first only on a Fin waiting or at work, Pause all and Resume all, each reaching the host")

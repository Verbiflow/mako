import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CursorProvider } from "../dist/providers/cursor.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { checkChain, checkCuts, cutsOf, median, random, text } from "./resume-check.mjs"

// A Cursor subagent kept only as a plain transcript is one long turn: its decode starts again at any line, so a view
// of it continued as it grows reads only what is new, and holds what a whole decode does (`resume-check.mjs`).

/**
 * A child's plain transcript as Cursor writes one: the prompt in `<user_query>`, then a line per message, its text
 * and its calls' names and arguments. Between them, what a long one also holds: a follow-up prompt, where a turn
 * ended (said only when stopped), a role Mako doesn't read, a line that isn't a message, a torn line.
 */
function cursorChild(seed, messages) {
  const next = random(seed)
  const pick = (chance) => next() < chance
  const prompt = (words) => ({ role: "user", message: { content: [{ type: "text", text: `<timestamp>Monday, Dec 21, 2026, 5:46 PM (UTC-8)</timestamp>\n<user_query>\n${words}\n</user_query>` }] } })
  const rows = [prompt("Read the release notes and summarize what changed.")]
  for (let message = 0; message < messages; message++) {
    const content = []
    if (pick(0.7)) content.push({ type: "text", text: `Step ${message}: ${"reading the notes ".repeat(1 + Math.floor(next() * 6))}` })
    for (let call = Math.floor(next() * 3); call > 0; call--) {
      const name = pick(0.5) ? "Shell" : "Read"
      content.push({ type: "tool_use", name, input: name === "Shell" ? { command: `grep -n change notes-${message}.md`, description: "Find the changes" } : { path: `/work/app/notes-${message}.md` } })
    }
    if (pick(0.05)) content.push({ type: "image" })
    rows.push({ role: "assistant", message: { content } })
    if (pick(0.03)) rows.push(prompt(`Also check part ${message}.`))
    if (pick(0.03)) rows.push({ type: "turn_ended", status: "success" })
    if (pick(0.02)) {
      rows.push({ type: "turn_ended", status: "aborted", error: "Stopped by the parent" })
      rows.push(prompt("Carry on with the rest."))
    }
    if (pick(0.02)) rows.push({ role: "system", message: { content: [{ type: "text", text: "A note" }] } })
    if (pick(0.02)) rows.push({ kind: "mystery" })
    if (pick(0.01)) rows.push('{"role":"assistant","message":{"con')
  }
  rows.push({ role: "assistant", message: { content: [{ type: "text", text: "Summarized every change." }] } })
  rows.push({ type: "turn_ended", status: "success" })
  return Buffer.from(text(rows))
}

const root = await mkdtemp(join(tmpdir(), "mako-cursor-resume-"))
const stores = new NativeStores(false)
try {
  const folder = join(root, ".cursor", "projects", "work-app", "agent-transcripts", "f482147a-289b-45b6-bc78-9df55a4cd5f1", "subagents")
  await mkdir(folder, { recursive: true })
  const provider = new CursorProvider(stores, root)
  const path = join(folder, "81eac7ea-6928-4f3f-88d6-a59889954ccd.jsonl")
  for (const seed of [1, 2, 3]) {
    const body = cursorChild(seed, 400)
    const cuts = cutsOf(body, seed, 150)
    const { reread, resets } = await checkCuts(`cursor seed ${seed}`, provider, path, body, cuts)
    const line = body.length / body.toString().split("\n").length
    console.log(`cursor seed ${seed}: ${cuts.length} cuts of ${body.length} bytes, ${resets} read whole, median ${median(reread)} bytes before the cut read again (~${Math.round(median(reread) / line)} lines)`)
    assert.ok(resets < cuts.length / 10, `cursor seed ${seed}: most cuts continue (${resets} of ${cuts.length} read whole)`)
    assert.ok(median(reread) < body.length / 20, `cursor seed ${seed}: a continued decode reads only what came near the cut (median ${median(reread)} of ${body.length} bytes)`)
  }
  // Grown a few lines at a time, as a child writes: each continuation from the last.
  const body = cursorChild(7, 1000)
  const ends = cutsOf(body, 7, Infinity, 0)
  const steps = ends.filter((_, index) => index % 5 === 0)
  const behind = await checkChain("cursor chain", provider, path, body, steps, 25)
  console.log(`cursor chain: ${steps.length} continuations of ${body.length} bytes, median ${median(behind)} bytes read again before each`)
  assert.ok(median(behind) < body.length / 50, "each continuation reads only what is new")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("cursor-resume: ok")

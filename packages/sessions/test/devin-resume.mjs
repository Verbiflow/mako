import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DevinLocalProvider } from "../dist/providers/devin-local.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { checkChain, checkCuts, cutsOf, median, random, text } from "./resume-check.mjs"

// A Devin.app NDJSON journal's decode starts again at a prompt: a view of it continued as it grows holds what a whole
// decode does (`resume-check.mjs`). Its points are at prompts only. The journal's turn is held by `AcpSavedTurns`
// until the next prompt commits it, and its lines reach back into it by design (each todo_write rewrites the turn's
// plan in place, a call's updates land on the call), so a decode can't start again inside one; a single long turn
// reads again from its prompt, which this test prints.

/**
 * A Devin.app journal as it keeps the ACP wire, one `{ notification }` a line: a prompt in chunks that name its client
 * message, then many steps, each thoughts and words streamed in chunks and calls reported then finished, a todo list
 * Devin rewrites now and then. Between them, what a long run also holds: a steered prompt, which opens the next
 * turn, a title, a status line Devin keeps out of its store, an update of a call from an earlier turn, a kind Mako
 * doesn't read, a line that isn't an update, a torn line.
 */
function devinJournal(seed, steps, prompts) {
  const next = random(seed)
  const pick = (chance) => next() < chance
  let second = 0
  const at = () => ({ "cognition.ai/timestamp": new Date(Date.UTC(2026, 11, 22, 1, 0, 0) + second++ * 1000).toISOString() })
  const rows = []
  const line = (notification) => rows.push({ notification })
  let message = 0
  const said = (words) => {
    const id = `client-${++message}`
    const split = Math.floor(words.length / 2)
    for (const part of pick(0.5) ? [words.slice(0, split), words.slice(split)] : [words])
      line({ sessionUpdate: "user_message_chunk", content: { type: "text", text: part }, _meta: { ...at(), "cognition.ai/clientMessageId": id } })
  }
  const chunks = (sessionUpdate, words) => {
    for (const word of words.split(" ")) line({ sessionUpdate, content: { type: "text", text: `${word} ` }, _meta: at() })
  }
  const calls = []
  said("Build the element tree and check it.")
  for (let step = 0; step < steps; step++) {
    if (pick(0.5)) chunks("agent_thought_chunk", `Thinking about step ${step} and what it needs`)
    if (pick(0.6)) chunks("agent_message_chunk", `Step ${step}: reading the code.`)
    for (let count = Math.floor(next() * 3); count > 0; count--) {
      const id = `call-${step}-${count}`
      calls.push(id)
      const exec = pick(0.5)
      line({
        sessionUpdate: "tool_call", toolCallId: id, title: exec ? `Run npm test -- ${step}` : `Read file-${step}.ts`, kind: exec ? "execute" : "read", status: "in_progress",
        rawInput: exec ? { command: `npm test -- ${step}` } : { path: `/work/app/src/file-${step}.ts` },
        _meta: { ...at(), "cognition.ai/inferenceToolName": exec ? "exec" : "read", ...exec && { "cognition.ai/cwd": "/work/app" } },
      })
      if (pick(0.3)) line({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", content: [{ type: "content", content: { type: "text", text: "partial output\n" } }], _meta: at() })
      line({ sessionUpdate: "tool_call_update", toolCallId: id, status: pick(0.1) ? "failed" : "completed", content: [{ type: "content", content: { type: "text", text: `output of ${id}\n`.repeat(1 + Math.floor(next() * 10)) } }], _meta: at() })
    }
    if (pick(0.08)) {
      const todos = [{ content: "Read the code", status: "completed" }, { content: `Build part ${step}`, status: "in_progress" }, { content: "Check it", status: "pending" }]
      line({ sessionUpdate: "tool_call", toolCallId: `todo-${step}`, title: "todo_write", kind: "other", status: "completed", rawInput: { todos }, _meta: { ...at(), "cognition.ai/inferenceToolName": "todo_write" } })
    }
    if (pick(0.04)) line({ sessionUpdate: "plan", entries: [{ content: "Read the code", status: "completed", priority: "medium" }, { content: `Build part ${step}`, status: "in_progress", priority: "medium" }] })
    if (pick(0.02)) line({ sessionUpdate: "session_info_update", title: `Element tree, part ${step}` })
    if (pick(0.02)) line({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Context compacted" }, _meta: { ...at(), "cognition.ai/displayMessage": true } })
    if (pick(0.01) && calls.length > 4) line({ sessionUpdate: "tool_call_update", toolCallId: calls[Math.floor(next() * (calls.length - 4))], status: "completed", _meta: at() })
    if (pick(0.02)) line({ sessionUpdate: "usage_update", used: 1000 * step, size: 200000 })
    if (pick(0.01)) line({ sessionUpdate: "mystery_update" })
    if (pick(0.01)) rows.push({ kind: "not an update" })
    if (pick(0.005)) rows.push('{"notification":{"sessionUpdate":"agent_mess')
    if (pick(prompts / steps)) said(`Also check part ${step}.`)
  }
  chunks("agent_message_chunk", "All built and checked.")
  return Buffer.from(text(rows))
}

const root = await mkdtemp(join(tmpdir(), "mako-devin-resume-"))
try {
  await mkdir(join(root, "acp-events"), { recursive: true })
  const provider = new DevinLocalProvider(new NativeStores(false), root)
  const path = join(root, "acp-events", "fin-journal.ndjson")
  const runs = [
    { label: "devin one turn", seed: 1, prompts: 0 },
    { label: "devin steered", seed: 2, prompts: 12 },
    { label: "devin steered", seed: 3, prompts: 40 },
  ]
  for (const { label, seed, prompts } of runs) {
    const body = devinJournal(seed, 120, prompts)
    const cuts = cutsOf(body, seed, 150)
    const { reread, resets } = await checkCuts(`${label} seed ${seed}`, provider, path, body, cuts)
    const line = body.length / body.toString().split("\n").length
    console.log(`${label} seed ${seed}: ${cuts.length} cuts of ${body.length} bytes, ${resets} read whole, median ${median(reread)} bytes before the cut read again (~${Math.round(median(reread) / line)} lines)`)
    // Steered, a continued decode reads again from the last prompt; a single turn, from its first.
    if (prompts) assert.ok(median(reread) < body.length / 20, `${label} seed ${seed}: a continued decode reads from the prompt before the cut (median ${median(reread)} of ${body.length} bytes)`)
  }
  // Grown a few lines at a time, as a Fin writes, steered now and then: each continuation from the last.
  const body = devinJournal(7, 200, 20)
  const ends = cutsOf(body, 7, Infinity, 0)
  const steps = ends.filter((_, index) => index % 5 === 0)
  const behind = await checkChain("devin chain", provider, path, body, steps, 25)
  console.log(`devin chain: ${steps.length} continuations of ${body.length} bytes, median ${median(behind)} bytes read again before each`)
  assert.ok(median(behind) < body.length / 20, "each continuation reads from the prompt before it")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("devin-resume: ok")

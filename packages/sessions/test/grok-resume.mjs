import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GrokProvider } from "../dist/providers/grok.js"
import { checkChain, checkCuts, cutsOf, median, random, text } from "./resume-check.mjs"

// A Grok Fin's session is one long turn: its decode starts again inside it, at a line that begins a block once every
// call before it settled, so a view of it continued as it grows reads only what is new, and holds what a whole decode
// does (`resume-check.mjs`).

const SESSION = "fin-session"
const CHILD = "child-session"

/**
 * A Grok Fin's `updates.jsonl` as Grok 1.0 writes one: a prompt in chunks, then step after step of thinking and text
 * chunks and calls, some run side by side, each call's progress and result as updates. Between them, what a long turn
 * also holds: plans (and the unstamped one Grok sends at a turn's end), watches and background tasks and their
 * snapshots, a failed request and its end, steered messages, compactions and a /compact the person typed, hook notes,
 * usage readings, lines Mako can't read, a later turn, the turn Grok starts on a task's or a subagent's report, a
 * failure written ahead of the prompt it followed, and a rewind.
 */
function grokFin(seed, steps, plans = 0.04) {
  const next = random(seed)
  const pick = (chance) => next() < chance
  let ms = Date.UTC(2026, 11, 22, 1, 0, 0)
  let events = 0
  const at = (step = 700) => (ms += step)
  const line = (method, update, meta = {}, when = at()) => ({
    timestamp: Math.floor(when / 1000),
    method,
    params: { sessionId: SESSION, update, _meta: { eventId: `event-${events++}`, agentTimestampMs: when, ...meta } },
  })
  const acp = (update, meta) => line("session/update", update, meta)
  const xai = (update, meta) => line("_x.ai/session/update", update, meta)
  const rows = []
  let promptIndex = 0
  const prompt = (words) => {
    const index = promptIndex++
    const parts = words.split(/(?<= )/)
    for (let from = 0; from < parts.length; from += 3)
      rows.push(acp({ sessionUpdate: "user_message_chunk", content: { type: "text", text: parts.slice(from, from + 3).join("") }, _meta: { promptIndex: index } }))
  }
  const host = (words) => rows.push(acp({ sessionUpdate: "user_message_chunk", content: { type: "text", text: words }, _meta: { hostTurn: true } }))
  const usage = (step) => ({ inputTokens: 1000 + step, outputTokens: 200 + step, cachedReadTokens: 800, cacheCreationTokens: 10, costUsdTicks: 25_000_000 * (1 + step) })
  const ended = (step, stop = "end_turn") => rows.push(xai({ sessionUpdate: "turn_completed", prompt_id: `p-${step}`, stop_reason: stop, usage: usage(step) }))
  const chunks = (kind, words) => {
    for (const part of words.split(/(?<=\. )/)) rows.push(acp({ sessionUpdate: kind, content: { type: "text", text: part } }))
  }
  /** Tasks left running, each by id with the call that started it when it is a watch, reported some steps later. */
  const running = []
  /** A subagent's turns, written to its own session beside the parent's. */
  const child = []

  prompt("Build the element tree, wire it into the renderer and check every case. ")
  for (let step = 0; step < steps; step++) {
    if (pick(0.6)) chunks("agent_thought_chunk", `Looking at step ${step}. The tree needs another pass. `)
    if (pick(0.5)) chunks("agent_message_chunk", `Step ${step}: reading the code. Then the tests. `)
    if (pick(0.03)) rows.push(acp({ sessionUpdate: "agent_message_chunk", content: { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" } }))
    const calls = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, index) => `call_${step}_${index}`)
    const open = (call) => rows.push(acp({ sessionUpdate: "tool_call", toolCallId: call, title: pick(0.5) ? "run_terminal_command" : "read_file", kind: "execute", status: "pending", rawInput: { command: `npm test -- ${call}` } }))
    const progress = (call) => rows.push(acp({ sessionUpdate: "tool_call_update", toolCallId: call, status: "in_progress", content: [{ type: "content", content: { type: "text", text: `running ${call}\n` } }] }))
    const result = (call) => rows.push(acp({
      sessionUpdate: "tool_call_update", toolCallId: call, status: pick(0.08) ? "failed" : "completed",
      content: [{ type: "content", content: { type: "text", text: `output of ${call}\n`.repeat(1 + Math.floor(next() * 12)) } }],
    }))
    if (calls.length > 1 && pick(0.5)) {
      // Calls run side by side: each opens before any reports, and they finish in any order.
      for (const call of calls) open(call)
      for (const call of [...calls].sort(() => next() - 0.5)) {
        if (pick(0.4)) progress(call)
        result(call)
      }
    } else
      for (const call of calls) {
        open(call)
        if (pick(0.5)) progress(call)
        result(call)
      }
    if (pick(0.02)) {
      // A call sent again under its id after a line began another block: it adds to the call it named.
      chunks("agent_thought_chunk", "Run that once more. ")
      open(calls[0])
      result(calls[0])
    }
    if (pick(plans)) rows.push(acp({ sessionUpdate: "plan", entries: [{ content: "Build the tree", priority: "high", status: step > steps / 2 ? "completed" : "in_progress" }, { content: `Check case ${step}`, priority: "medium", status: "pending" }] }))
    if (pick(0.03)) {
      // A watch left running: Grok keeps none of its stream, only the snapshot its task ends with.
      const call = `watch_${step}`
      open(call)
      rows.push(acp({ sessionUpdate: "tool_call_update", toolCallId: call, status: "completed", content: [{ type: "content", content: { type: "text", text: "Watching the logs" } }] }))
      rows.push(xai({ sessionUpdate: "task_backgrounded", tool_call_id: call, task_id: `task_${step}`, monitor_description: "Watch the dev server" }))
      running.push({ task: `task_${step}`, due: step + 1 + Math.floor(next() * 6), kind: "monitor" })
    }
    if (pick(0.03)) {
      rows.push(xai({ sessionUpdate: "task_backgrounded", tool_call_id: calls[0], task_id: `bash_${step}` }))
      running.push({ task: `bash_${step}`, due: step + 1 + Math.floor(next() * 6), kind: "bash" })
    }
    for (const task of running.filter((task) => task.due <= step)) {
      running.splice(running.indexOf(task), 1)
      rows.push(xai({ sessionUpdate: "task_completed", task_snapshot: { task_id: task.task, kind: task.kind, command: "npm run dev", description: "Run it", exit_code: 0, output: `${task.task} done\n` } }))
    }
    if (pick(0.03)) rows.push(acp({ sessionUpdate: "user_message_chunk", content: { type: "text", text: `Also keep step ${step} small.`, _meta: { displayText: `Also keep step ${step} small.` } }, _meta: { interjection: true } }))
    if (pick(0.02)) rows.push(xai({ sessionUpdate: "auto_compact_completed", tokens_before: 400_000 + step, tokens_after: 20_000, elapsed_ms: 90_000 }))
    if (pick(0.02)) rows.push(xai({ sessionUpdate: "hook_annotation", message: `Hook checked step ${step}`, kind: "note" }))
    if (pick(0.03)) rows.push(acp({ sessionUpdate: "usage_update", used: 1000 * step, size: 500_000 }))
    if (pick(0.02)) rows.push('{"method":"session/update","params":{"sessionId":"fin-se')
    if (pick(0.02)) rows.push(xai({ sessionUpdate: "mystery_update", detail: step }))
    if (pick(0.01)) rows.push({ method: "other/notification", params: { step } })
    if (pick(0.02)) {
      // A request that failed, and Grok recovering the turn or ending it on the error.
      rows.push(xai({ sessionUpdate: "retry_state", type: "failed", error_type: "api", message: "Server error 503" }))
      if (pick(0.5)) rows.push(xai({ sessionUpdate: "auto_recovery_started", reason: "Retrying the request" }))
      else {
        ended(step, "error")
        prompt(`Try step ${step} again. `)
      }
    }
    if (pick(0.03)) {
      chunks("agent_message_chunk", `Done with part ${step}. `)
      rows.push(line("session/update", { sessionUpdate: "plan", entries: [{ content: "Build the tree", priority: "high", status: "completed" }] }, { eventId: undefined }))
      ended(step)
      const later = next()
      if (later < 0.25 && running.length) {
        const task = running.shift()
        rows.push(xai({ sessionUpdate: "task_completed", task_snapshot: { task_id: task.task, kind: task.kind, command: "npm run dev", exit_code: 1, output: "failed\n" } }))
        host(`<system-reminder>\nBackground task "${task.task}" failed (exit code: 1)\n</system-reminder>`)
      } else if (later < 0.45) {
        // A subagent that finished while the session was idle wakes it: its turns count in the turn it starts.
        const when = at(2000)
        child.push({ when: when - 500, step })
        rows.push(line("_x.ai/session/update", { sessionUpdate: "subagent_finished", subagent_id: CHILD, child_session_id: CHILD, will_wake: true }, {}, when))
        host(`<system-reminder>\nWhile you were idle, 1 background subagent completed:\n- [general-purpose] "Check part ${step}" — completed successfully (3.1s, 2 tool calls)\n</system-reminder>`)
      } else if (later < 0.5) {
        // Grok 1.0.10 wrote a failed turn's prompt after the failure, though the prompt came first.
        const when = at()
        rows.push(line("_x.ai/session/update", { sessionUpdate: "retry_state", type: "failed", error_type: "rate_limited", message: "Slow down" }, {}, when + 400))
        rows.push(line("session/update", { sessionUpdate: "user_message_chunk", content: { type: "text", text: `Part ${step + 1}, quickly.` }, _meta: { promptIndex: promptIndex++ } }, {}, when))
        ended(step, "rate_limit")
        prompt(`Now part ${step + 1}. `)
      } else if (later < 0.55 && promptIndex > 1) {
        rows.push(xai({ sessionUpdate: "rewind_marker", target_prompt_index: promptIndex - 1 }))
        prompt(`Instead, part ${step + 1}. `)
      } else if (later < 0.6) {
        rows.push(xai({ sessionUpdate: "auto_compact_completed", tokens_before: 300_000, tokens_after: 15_000, elapsed_ms: 60_000 }))
        host("/compact")
        prompt(`Now part ${step + 1}. `)
      } else prompt(`Now part ${step + 1}. `)
    }
  }
  chunks("agent_message_chunk", "All built and checked. ")
  ended(steps)
  const childRows = child.map(({ when, step }) => ({
    timestamp: Math.floor(when / 1000),
    method: "_x.ai/session/update",
    params: { sessionId: CHILD, update: { sessionUpdate: "turn_completed", prompt_id: `c-${step}`, stop_reason: "end_turn", usage: usage(step) }, _meta: { agentTimestampMs: when } },
  }))
  return { body: Buffer.from(text(rows)), child: text(childRows) }
}

/**
 * One turn that shows a plan, works on, then rewrites the plan where the first stands: a decode cut anywhere in it
 * continues, since the turn's points stay at or before its first plan.
 */
function replannedTurn() {
  let ms = Date.UTC(2026, 11, 22, 3, 0, 0)
  let events = 0
  const line = (method, update) => {
    ms += 700
    return { timestamp: Math.floor(ms / 1000), method, params: { sessionId: SESSION, update, _meta: { eventId: `event-${events++}`, agentTimestampMs: ms } } }
  }
  const acp = (update) => line("session/update", update)
  const call = (id) => [
    acp({ sessionUpdate: "tool_call", toolCallId: id, title: "read_file", kind: "read", status: "pending", rawInput: { path: id } }),
    acp({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text: `read ${id}\n` } }] }),
  ]
  const plan = (status) => acp({ sessionUpdate: "plan", entries: [{ content: "Build the tree", priority: "high", status }, { content: "Ship it", priority: "medium", status: "pending" }] })
  const say = (words) => acp({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } })
  return Buffer.from(text([
    acp({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Plan the tree, then build it." }, _meta: { promptIndex: 0 } }),
    ...call("call_1"), plan("in_progress"), say("Planned. "), ...call("call_2"), say("Read it. "), ...call("call_3"), plan("completed"), say("Built."),
    line("_x.ai/session/update", { sessionUpdate: "turn_completed", prompt_id: "p-0", stop_reason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } }),
  ]))
}

const root = await mkdtemp(join(tmpdir(), "mako-grok-resume-"))
try {
  const workspace = join(root, ".grok", "sessions", "%2Fwork%2Fapp")
  const folder = join(workspace, SESSION)
  const childFolder = join(workspace, CHILD)
  await mkdir(folder, { recursive: true })
  await mkdir(childFolder, { recursive: true })
  await writeFile(join(folder, "summary.json"), JSON.stringify({ info: { id: SESSION, cwd: "/work/app" }, generated_title: "Build the tree", created_at: "2026-12-22T01:00:00.000Z" }))
  await writeFile(join(childFolder, "summary.json"), JSON.stringify({ info: { id: CHILD, cwd: "/work/app" }, session_kind: "subagent", parent_session_id: SESSION }))
  const provider = new GrokProvider(root)
  const path = join(folder, "updates.jsonl")
  const record = async (seed, steps, plans) => {
    const made = grokFin(seed, steps, plans)
    await writeFile(join(childFolder, "updates.jsonl"), made.child)
    return made.body
  }
  const replanned = replannedTurn()
  const { resets: replans } = await checkCuts("grok replanned turn", provider, path, replanned, cutsOf(replanned, 1, Infinity, 0))
  assert.equal(replans, 0, "a turn that rewrites its plan continues from every cut")
  for (const [seed, plans] of [[1, 0], [2, 0], [3, 0.04], [4, 0.04]]) {
    const body = await record(seed, 150, plans)
    const cuts = cutsOf(body, seed, 150)
    const { reread, resets } = await checkCuts(`grok seed ${seed}`, provider, path, body, cuts)
    const line = body.length / cuts.length
    console.log(`grok seed ${seed}${plans ? " (plans)" : ""}: ${cuts.length} cuts of ${body.length} bytes, ${resets} read whole, median ${median(reread)} bytes before the cut read again (~${Math.round(median(reread) / line)} lines)`)
    assert.ok(median(reread) < body.length / 20, `grok seed ${seed}: a continued decode reads only what came near the cut (median ${median(reread)} of ${body.length} bytes)`)
    if (!plans) assert.ok(resets < cuts.length / 10, `grok seed ${seed}: most cuts continue (${resets} of ${cuts.length} read whole)`)
  }
  // Grown a few lines at a time, as a Fin writes: each continuation from the last.
  for (const [seed, plans] of [[7, 0], [8, 0.04]]) {
    const body = await record(seed, 300, plans)
    const ends = cutsOf(body, seed, Infinity, 0)
    const steps = ends.filter((_, index) => index % 5 === 0)
    const behind = await checkChain(`grok chain ${seed}`, provider, path, body, steps, 25)
    const whole = behind.filter((bytes, index) => bytes === steps[index + 1]).length
    console.log(`grok chain ${seed}${plans ? " (plans)" : ""}: ${steps.length} continuations of ${body.length} bytes, ${whole} read whole, median ${median(behind)} bytes read again before each`)
    assert.ok(median(behind) < body.length / 50, "each continuation reads only what is new")
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("grok-resume: ok")

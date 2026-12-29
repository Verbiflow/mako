import assert from "node:assert/strict"
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CodexProvider } from "../dist/providers/codex.js"
import { ViewCache } from "../dist/view-cache.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { checkChain, checkCuts, cutsOf, median, random, text } from "./resume-check.mjs"

// A Codex Fin's rollout is one long turn: its decode starts again inside it, where a reply opens, so a view of it
// continued as it grows reads only what is new, and holds what a whole decode does (`resume-check.mjs`).

/**
 * A Codex Fin's rollout as 0.16x writes one: a turn's start, settings and prompt, then many steps, each reasoning, a
 * commentary note now and then, and one or more calls (in parallel), each with its typed item before or after the
 * call's output, and the step's token count. Between them, what a long turn also holds: code cells running commands,
 * one left running in the background and written after the cell, an MCP call, a patch, a plan and its revision, a
 * steer, a compaction, a stopped call, lines Mako can't read, and at the end a later turn and a rollback of one.
 */
function codexFin(seed, steps) {
  const next = random(seed)
  const pick = (chance) => next() < chance
  let clock = Date.UTC(2026, 11, 22, 1, 0, 0)
  const at = () => new Date((clock += 1 + Math.floor(next() * 400))).toISOString()
  const rows = []
  const record = (type, payload) => rows.push({ timestamp: at(), type, payload })
  const event = (payload) => record("event_msg", payload)
  const response = (payload) => record("response_item", payload)
  let serial = 0
  const id = (prefix) => `${prefix}_${String(++serial).padStart(5, "0")}`
  const turnId = (n) => `01a20000-0000-7000-8000-${String(n).padStart(12, "0")}`
  let turn = turnId(1)
  let context = 20_000
  const tokens = () => event({ type: "token_count", info: { last_token_usage: { input_tokens: (context += 900), cached_input_tokens: context - 800, output_tokens: 120, reasoning_output_tokens: 40, total_tokens: context + 120 } } })
  const prompt = (words) => response({ type: "message", role: "user", content: [{ type: "input_text", text: words }] })
  const command = (callId, cmd, startedAt, status = "completed") => event({
    type: "item_completed", turn_id: turn, started_at_ms: startedAt,
    item: { type: "CommandExecution", id: callId, command: ["/bin/zsh", "-lc", cmd], status, aggregated_output: `ran ${cmd}\n`, exit_code: status === "completed" ? 0 : 1, cwd: "/work/app" },
  })
  const output = (callId, cmd) => `Chunk ID: ${callId}\nWall time: 0.2 seconds\nProcess exited with code 0\nOriginal token count: 12\nOutput:\n${`ran ${cmd}\n`.repeat(1 + Math.floor(next() * 12))}`
  const opened = (n, words) => {
    turn = turnId(n)
    event({ type: "task_started", turn_id: turn })
    record("turn_context", { model: "gpt-model", cwd: "/work/app", effort: "high" })
    prompt(words)
  }

  record("session_meta", { id: "01a20000-0000-7000-8000-00000000f1f1", cwd: "/work/app", cli_version: "0.165.0", timestamp: new Date(clock).toISOString() })
  opened(1, "Build the element tree and check it.")
  let plan
  /** A command a cell left running, written once it ends, a few steps on. */
  let background
  /** A typed item Codex writes only after the next step's reply opened, for a call that reply's reader never saw. */
  let delayed
  for (let step = 0; step < steps; step++) {
    if (pick(0.7)) response({ type: "reasoning", id: id("rs"), summary: [{ type: "summary_text", text: `Thinking about step ${step}` }] })
    if (pick(0.6)) response({ type: "message", id: id("msg"), role: "assistant", phase: "commentary", content: [{ type: "output_text", text: `Step ${step}: reading the code.` }] })
    delayed?.()
    delayed = undefined
    const kind = next()
    if (kind < 0.12) {
      // A code cell: the commands it runs are typed items only, written while it runs; one it leaves running is
      // written when it ends, after the cell.
      const cell = id("call")
      response({ type: "custom_tool_call", status: "completed", call_id: cell, name: "exec", input: `text(await tools.exec_command({cmd: 'npm test -- ${step}'}))` })
      const started = clock
      for (let nested = 0; nested < 1 + Math.floor(next() * 3); nested++) command(id("exec"), `npm test -- ${step} ${nested}`, clock)
      // A patch the cell made, which has no call of its own: only its item, which names the turn as a command's does.
      if (step % 2 === 0) event({ type: "item_completed", turn_id: turn, started_at_ms: clock, item: { type: "FileChange", id: id("exec"), status: "completed", changes: { "/work/app/src/cell.ts": { type: "update", unified_diff: `@@ -1 +1 @@\n-old ${step}\n+new ${step}\n` } } } })
      // Late in the turn: the turn's end draws it back among the cell's calls, before every point after the cell.
      if (step > steps - 10 && !background) background = { id: id("exec"), cmd: `sleep ${step}`, started: started + 1, steps: 1 + Math.floor(next() * 3) }
      response({ type: "custom_tool_call_output", call_id: cell, output: [{ type: "input_text", text: `Script completed\nWall time 0.4 seconds\nOutput:\nstep ${step}` }] })
    } else if (kind < 0.18) {
      // An MCP call: its item states what the result's `_meta` did.
      const call = id("call")
      response({ type: "function_call", name: "search", namespace: "mcp__docs", arguments: JSON.stringify({ q: `step ${step}` }), call_id: call })
      const item = () => event({ type: "item_completed", turn_id: turn, item: { type: "McpToolCall", id: call, server: "docs", tool: "search", arguments: { q: `step ${step}` }, status: "completed", result: { content: [{ type: "text", text: "found" }], _meta: { "dev.mako/media": { via: "show", files: [{ path: "/work/app/tree.png" }] } } } } })
      const late = pick(0.1)
      if (!late) item()
      response({ type: "function_call_output", call_id: call, output: "found" })
      if (late) delayed = item
    } else if (kind < 0.24) {
      // A patch, its typed item after its output or before it.
      const call = id("call")
      const item = () => event({ type: "item_completed", turn_id: turn, item: { type: "FileChange", id: call, status: "completed", changes: { "/work/app/src/tree.ts": { type: "update", unified_diff: `@@ -1 +1 @@\n-old ${step}\n+new ${step}\n` } } } })
      response({ type: "custom_tool_call", status: "completed", call_id: call, name: "apply_patch", input: `*** Begin Patch\n*** Update File: src/tree.ts\n@@\n-old ${step}\n+new ${step}\n*** End Patch` })
      const late = pick(0.4)
      if (!late) item()
      response({ type: "custom_tool_call_output", call_id: call, output: "Success. Updated the following files:\nM src/tree.ts\n" })
      if (late) item()
    } else if (kind < 0.27) {
      const call = id("call")
      response({ type: "function_call", name: "update_plan", arguments: JSON.stringify({ plan: [{ step: `Step ${step}`, status: "in_progress" }] }), call_id: call })
      response({ type: "function_call_output", call_id: call, output: "Plan updated" })
    } else {
      // Commands run in parallel: every call, then each one's item before or after its output.
      const calls = Array.from({ length: 1 + Math.floor(next() * 3) }, () => ({ id: id("call"), cmd: `rg -n tree src/${step}` }))
      const early = calls.filter(() => pick(0.05))
      for (const call of early) command(call.id, call.cmd, clock)
      for (const call of calls) response({ type: "function_call", id: id("fc"), name: "exec_command", arguments: JSON.stringify({ cmd: call.cmd }), call_id: call.id })
      for (const call of calls) {
        const after = pick(0.3)
        if (!early.includes(call) && !after) command(call.id, call.cmd, clock - 100)
        response({ type: "function_call_output", call_id: call.id, output: output(call.id, call.cmd) })
        if (early.includes(call) || !after) continue
        if (pick(0.03) && !delayed) delayed = () => command(call.id, call.cmd, clock - 300)
        else command(call.id, call.cmd, clock - 100)
      }
    }
    tokens()
    if (background && --background.steps === 0) {
      command(background.id, background.cmd, background.started, "failed")
      background = undefined
    }
    // A plan, revised a step or two on: the revision redraws its card, before every point since it was drawn.
    if (pick(0.02) && !plan) {
      plan = { id: id("plan"), text: `1. Build the tree (step ${step})`, steps: 1 + Math.floor(next() * 2) }
      event({ type: "item_completed", turn_id: turn, item: { type: "Plan", id: plan.id, text: plan.text } })
    } else if (plan && --plan.steps === 0) {
      event({ type: "item_completed", turn_id: turn, item: { type: "Plan", id: plan.id, text: `${plan.text}\n2. Check it (step ${step})` } })
      plan = undefined
    }
    if (pick(0.03)) prompt("Also keep the old API working.")
    if (pick(0.015)) {
      record("compacted", { message: "", replacement_history: [{ type: "compaction", encrypted_content: "opaque" }] })
      context = 18_000
      tokens()
      event({ type: "item_completed", turn_id: turn, item: { type: "ContextCompaction", id: id("compaction") } })
    }
    if (pick(0.02)) event({ type: "future_event", detail: step })
    if (pick(0.01)) rows.push('{"timestamp":"2026-12-22T01:00:00.000Z","type":"response_item","payload":{"type":"mess')
    if (pick(0.01)) record("mystery_record", { step })
  }
  if (background) command(background.id, background.cmd, background.started, "failed")
  response({ type: "message", id: id("msg"), role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "All built and checked." }] })
  tokens()
  event({ type: "task_complete", turn_id: turn, last_agent_message: "All built and checked." })
  // A later turn, stopped while a call ran, run again after a rollback drops it.
  const stopped = () => {
    opened(2, "Now trim it.")
    response({ type: "reasoning", id: id("rs"), summary: [{ type: "summary_text", text: "Trimming" }] })
    response({ type: "function_call", id: id("fc"), name: "exec_command", arguments: JSON.stringify({ cmd: "npm run trim" }), call_id: id("call") })
    tokens()
    // A reply opened while the call still runs, which the stop then cancels.
    response({ type: "message", id: id("msg"), role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Still trimming." }] })
    event({ type: "turn_aborted", turn_id: turn, reason: "interrupted" })
  }
  stopped()
  event({ type: "thread_rolled_back", num_turns: 1 })
  opened(3, "Now trim it, gently.")
  response({ type: "message", id: id("msg"), role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "Trimmed." }] })
  tokens()
  event({ type: "task_complete", turn_id: turn, last_agent_message: "Trimmed." })
  return Buffer.from(text(rows))
}

/**
 * Rollouts where a line after a reply opened reaches back before it: a typed item for a call drawn before it, an MCP
 * item stating its result's details, a stop cancelling a call still running, a plan's revision, a typed item that
 * waited for a call written after it, a command a cell left running, and a rollback of the turn. And two that reach
 * back before a later turn's start: an MCP call a cell made, written once the next turn began, and a patch's result a
 * legacy rollout records with no turn. Each continued decode across that line must read whole, and every other one
 * holds what a whole decode does.
 */
function reachBacks() {
  let clock = Date.UTC(2026, 11, 22, 2, 0, 0)
  const row = (type, payload) => ({ timestamp: new Date((clock += 100)).toISOString(), type, payload })
  const turn = "01a20000-0000-7000-8000-00000000aaaa"
  const event = (payload) => row("event_msg", payload)
  const response = (payload) => row("response_item", payload)
  const opened = () => [
    row("session_meta", { id: "01a20000-0000-7000-8000-00000000f1f1", cwd: "/work/app", cli_version: "0.165.0" }),
    event({ type: "task_started", turn_id: turn }),
    row("turn_context", { model: "gpt-model", cwd: "/work/app" }),
    response({ type: "message", role: "user", content: [{ type: "input_text", text: "Go" }] }),
  ]
  const reply = (id, text) => response({ type: "message", id, role: "assistant", phase: "commentary", content: [{ type: "output_text", text }] })
  const call = (id, cmd) => response({ type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd }), call_id: id })
  const output = (id, text = "done") => response({ type: "function_call_output", call_id: id, output: text })
  const command = (id, cmd, extra = {}) => event({ type: "item_completed", turn_id: turn, ...extra, item: { type: "CommandExecution", id, command: ["/bin/zsh", "-lc", cmd], status: "completed", aggregated_output: `ran ${cmd}`, exit_code: 0 } })
  const ended = () => event({ type: "task_complete", turn_id: turn, last_agent_message: "Done" })
  const cell = (id, started) => [
    response({ type: "custom_tool_call", status: "completed", call_id: id, name: "exec", input: "text(await tools.exec_command({cmd:'sleep 9',yield_time_ms:1}))" }),
    response({ type: "custom_tool_call_output", call_id: id, output: [{ type: "input_text", text: `Script completed\nWall time 0.1 seconds\nOutput:\nstarted ${started}` }] }),
  ]
  return {
    "a typed item for a call drawn before the reply": [...opened(), reply("msg_1", "Counting."), call("call_1", "wc -l a"), output("call_1"), reply("msg_2", "Reading."), command("call_1", "wc -l a"), call("call_2", "cat a"), output("call_2"), ended()],
    "an MCP item stating its result's details": [...opened(), reply("msg_1", "Searching."), response({ type: "function_call", name: "search", namespace: "mcp__docs", arguments: "{}", call_id: "call_1" }), output("call_1", "found"), reply("msg_2", "Found."),
      event({ type: "item_completed", turn_id: turn, item: { type: "McpToolCall", id: "call_1", server: "docs", tool: "search", arguments: {}, status: "completed", result: { content: [{ type: "text", text: "found" }], _meta: { "dev.mako/media": { via: "show", files: [{ path: "/work/app/tree.png" }] } } } } }), ended()],
    "a stop cancelling a call still running": [...opened(), reply("msg_1", "Building."), call("call_1", "npm run build"), reply("msg_2", "Still building."), event({ type: "turn_aborted", turn_id: turn, reason: "interrupted" })],
    "a plan's revision": [...opened(), event({ type: "item_completed", turn_id: turn, item: { type: "Plan", id: "plan_1", text: "1. Build" } }), reply("msg_1", "Planned."), event({ type: "item_completed", turn_id: turn, item: { type: "Plan", id: "plan_1", text: "1. Build\n2. Check" } }), ended()],
    "a typed item that waited for a call written after the reply": [...opened(), reply("msg_1", "Counting."), command("call_1", "wc -l a"), reply("msg_2", "Waiting."), call("call_1", "wc -l a"), output("call_1"), ended()],
    "a command a cell left running, written within the turn": [...opened(), reply("msg_1", "Starting."), ...cell("call_cell", 1), reply("msg_2", "Started."),
      command("exec_bg", "sleep 9", { started_at_ms: clock - 150 }), reply("msg_3", "Still running."), ended()],
    "a command a cell left running, written after the turn": [...opened(), reply("msg_1", "Starting."), ...cell("call_cell", 1), reply("msg_2", "Started."), ended(), command("exec_bg", "sleep 9", { started_at_ms: clock - 300 })],
    "an MCP call a cell made, written once the next turn began": [...opened(), reply("msg_1", "Checking."), ...cell("call_cell", 1), reply("msg_2", "Started."), ended(),
      event({ type: "task_started", turn_id: `${turn}b` }), response({ type: "message", role: "user", content: [{ type: "input_text", text: "Next" }] }), reply("msg_3", "Next."),
      event({ type: "item_completed", turn_id: turn, started_at_ms: clock - 900, item: { type: "McpToolCall", id: "exec_check", server: "mako", tool: "app_check", arguments: {}, status: "completed", result: { content: [{ type: "text", text: "passed" }] } } })],
    "a patch's result with no turn": [...opened(), reply("msg_1", "Patching."), response({ type: "custom_tool_call", status: "completed", call_id: "call_1", name: "apply_patch", input: "*** Begin Patch\n*** End Patch" }),
      response({ type: "custom_tool_call_output", call_id: "call_1", output: "Success." }), ended(),
      event({ type: "task_started", turn_id: `${turn}b` }), response({ type: "message", role: "user", content: [{ type: "input_text", text: "Next" }] }),
      event({ type: "patch_apply_end", call_id: "call_1", success: true, changes: { "/work/app/a.ts": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n" } } })],
    "a rollback of the turn": [...opened(), reply("msg_1", "Counting."), call("call_1", "wc -l a"), output("call_1"), reply("msg_2", "Two lines."), event({ type: "thread_rolled_back", num_turns: 1 })],
  }
}

const root = await mkdtemp(join(tmpdir(), "mako-codex-resume-"))
try {
  const sessions = join(root, ".codex", "sessions")
  await mkdir(sessions, { recursive: true })
  const provider = new CodexProvider(new NativeStores(false), root)
  const path = join(sessions, "rollout-2026-12-22T01-00-00-01a20000-0000-7000-8000-00000000f1f1.jsonl")
  const messages = [
    { type: "session_meta", payload: { id: "01a20000-0000-7000-8000-00000000f1f1", cwd: "/work/app", cli_version: "0.160.0" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Begin" }] } },
    ...Array.from({ length: 40 }, (_, index) => ({
      timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(), type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Part " + index }] },
    })),
  ]
  const replay = Buffer.from(text(messages))
  const cache = new ViewCache(join(root, "views"), () => "test")
  try {
    await writeFile(path, replay)
    const before = await provider.read(path)
    const edit = replay.toString().replace("Part 0", "Edit 0")
    assert.ok(before.resume.seal.from > replay.indexOf("Part 0"), "the edit lies before the sealed tail")
    await cache.write(path, { bytes: replay.length, mtimeMs: 1 }, before, 50)
    await writeFile(path, edit)
    const changed = await cache.continued(path, { bytes: Buffer.byteLength(edit), mtimeMs: 2 }, (from, after) => provider.readFrom(path, from, after))
    assert.equal(changed?.at(1)?.text ?? (await provider.read(path)).entries[1].text, "Edit 0")
    assert.equal(changed, null, "a same-size edit requires a fresh decode")
    const replacement = edit + text([messages.at(-1)])
    await writeFile(path + ".new", replacement)
    await rename(path + ".new", path)
    const replaced = await cache.continued(path, { bytes: Buffer.byteLength(replacement), mtimeMs: 3 }, (from, after) => provider.readFrom(path, from, after))
    assert.equal(replaced, null, "a larger replacement with an identical old tail is a different file")
  } finally {
    cache.close()
  }
  const repeated = await checkChain("message history", provider, path, replay, cutsOf(replay, 1, Infinity, 0), 1)
  assert.ok(median(repeated) < 350, "only the final message needs replaying")
  const withUsage = Buffer.from(text([...messages,
    { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 21, output_tokens: 5 } } } },
    messages.at(-1),
  ]))
  await checkCuts("usage after messages", provider, path, withUsage, cutsOf(withUsage, 1, Infinity, 0))
  for (const [label, rows] of Object.entries(reachBacks())) {
    const body = Buffer.from(text(rows))
    const { resets } = await checkCuts(label, provider, path, body, cutsOf(body, 1, Infinity, 0))
    assert.ok(resets > 0, `${label}: a decode continued across it reads whole`)
  }
  console.log("codex: lines that reach back before a point inside a turn ask for a whole read")
  for (const seed of [1, 2, 3]) {
    const body = codexFin(seed, 160)
    const cuts = cutsOf(body, seed, 150)
    const { reread, resets } = await checkCuts(`codex seed ${seed}`, provider, path, body, cuts)
    const line = body.length / cuts.length
    console.log(`codex seed ${seed}: ${cuts.length} cuts of ${body.length} bytes, ${resets} read whole, median ${median(reread)} bytes before the cut read again (~${Math.round(median(reread) / line)} lines)`)
    assert.ok(resets < cuts.length / 10, `codex seed ${seed}: most cuts continue (${resets} of ${cuts.length} read whole)`)
    assert.ok(median(reread) < body.length / 20, `codex seed ${seed}: a continued decode reads only what came near the cut (median ${median(reread)} of ${body.length} bytes)`)
  }
  // Grown a few lines at a time, as a Fin writes: each continuation from the last.
  const body = codexFin(7, 400)
  const ends = cutsOf(body, 7, Infinity, 0)
  const steps = ends.filter((_, index) => index % 5 === 0)
  const behind = await checkChain("codex chain", provider, path, body, steps, 25)
  console.log(`codex chain: ${steps.length} continuations of ${body.length} bytes, median ${median(behind)} bytes read again before each`)
  assert.ok(median(behind) < body.length / 50, "each continuation reads only what is new")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("codex-resume: ok")

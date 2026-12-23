import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ClaudeProvider } from "../dist/providers/claude.js"

// A decode continued from where an earlier one of a shorter record said it can start again (`Thread.resume`) holds,
// with that read's entries before the point, exactly what a whole decode of the longer record holds: at every cut, and
// through a chain of continuations, as a view of a Session at work is kept (`ViewCache.continued`). A Fin's transcript
// is one long turn, so its points must come inside the turn, or each continuation decodes the whole record again.

/** A seeded generator, so a failure names a cut that fails again. */
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let value = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296
}

/** Entries as JSON, each: the first that differs is the failure, not the whole conversation. */
function same(got, want, why) {
  const a = got.map((entry) => JSON.stringify(entry))
  const b = want.map((entry) => JSON.stringify(entry))
  const at = a.findIndex((entry, index) => entry !== b[index])
  if (at < 0 && a.length === b.length) return
  const index = at < 0 ? Math.min(a.length, b.length) : at
  assert.fail(`${why}: entry ${index} of ${b.length} differs (${a.length} continued)\n  continued: ${a[index]?.slice(0, 600)}\n  whole:     ${b[index]?.slice(0, 600)}`)
}

const text = (rows) => rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row)) + "\n").join("")

/**
 * Checks `provider` at every cut `cuts` names (byte offsets of the record `body`): a whole read of the record up to
 * the cut, then `readFrom` its resume point once the rest is written, against a whole read of the record. Returns how
 * many bytes each continued decode read, to show they read only what came after the point.
 */
async function checkCuts(label, provider, path, body, cuts) {
  await writeFile(path, body)
  const whole = (await provider.read(path)).entries
  const reread = []
  let resets = 0
  for (const cut of cuts) {
    await writeFile(path, body.subarray(0, cut))
    const first = await provider.read(path)
    assert.ok(first, `${label}: the record cut at ${cut} reads`)
    await appendFile(path, body.subarray(cut))
    if (!first.resume) {
      resets++
      continue
    }
    const tail = await provider.readFrom(path, first.resume, first.entries[first.resume.entry - 1]?.id)
    if (!tail) {
      resets++
      continue
    }
    same([...first.entries.slice(0, first.resume.entry), ...tail.entries], whole, `${label}: continued from the record cut at byte ${cut} (resumed at byte ${first.resume.byte}, entry ${first.resume.entry})`)
    reread.push(cut - first.resume.byte)
  }
  return { reread, resets }
}

/**
 * A record grown `steps` at a time, kept as a view is: each decode continued from the last one's point. Every
 * continuation equals a whole read of the record so far. Returns the bytes each continuation read before the cut.
 */
async function checkChain(label, provider, path, body, steps, every) {
  await writeFile(path, body.subarray(0, steps[0]))
  let { entries, resume } = await provider.read(path)
  const behind = []
  for (const [step, cut] of steps.slice(1).entries()) {
    await appendFile(path, body.subarray(steps[step], cut))
    const tail = resume && (await provider.readFrom(path, resume, entries[resume.entry - 1]?.id))
    // A whole read of each `every`th and the last, which a continuation holds the same as.
    const whole = !tail || step % every === 0 || step === steps.length - 2 ? await provider.read(path) : undefined
    if (tail) {
      entries = [...entries.slice(0, resume.entry), ...tail.entries]
      if (whole) same(entries, whole.entries, `${label}: continued from byte ${resume.byte} to byte ${cut}`)
      behind.push(cut - resume.byte)
      resume = tail.resume
    } else {
      behind.push(cut)
      ;({ entries, resume } = whole)
    }
  }
  return behind
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0

/**
 * A Claude Code Fin's transcript as 2.1 writes one: a prompt, then many API calls, each written a content block a
 * line under one message id and request, its usage repeated and growing, the calls' results after, now and then one
 * written between two calls of the same reply (Claude Code runs a call as it streams). Between them, what a long turn
 * also holds: a steer, a queued prompt, a background task's notification, a compaction, a command, a refusal's
 * fallback, an interruption, a later turn, lines Mako can't read, a subagent's lines, a rewind.
 */
function claudeFin(seed, calls) {
  const next = random(seed)
  const pick = (chance) => next() < chance
  let second = 0
  const at = () => new Date(Date.UTC(2026, 11, 22, 1, 0, 0) + second++ * 1000).toISOString()
  const base = (uuid) => ({ uuid, timestamp: at(), sessionId: "fin-session", cwd: "/work/app", version: "2.1.330" })
  const rows = []
  let uuid = 0
  const id = (prefix) => `${prefix}-${String(++uuid).padStart(5, "0")}`
  const prompt = (words) => ({ type: "user", ...base(id("u")), message: { role: "user", content: words } })
  rows.push(prompt("Build the element tree and check it."))
  let previous
  for (let call = 0; call < calls; call++) {
    const message = `msg_${call}`
    const request = `req_${call}`
    let output = 0
    const usage = () => ({ input_tokens: 10 + call, output_tokens: (output += 7), cache_read_input_tokens: 1000 * call })
    const reply = (content, stop = null) => ({ type: "assistant", ...base(id("a")), requestId: request, message: { id: message, role: "assistant", model: "claude-model", content, stop_reason: stop, usage: usage() } })
    if (pick(0.5)) rows.push(reply([{ type: "thinking", thinking: `Thinking about step ${call}`, signature: "sig" }]))
    if (pick(0.6)) rows.push(reply([{ type: "text", text: `Step ${call}: reading the code.` }]))
    if (pick(0.03)) {
      // A refused reply retried on a fallback model, and Claude Code's notice for the same request.
      rows.push(reply([{ type: "fallback", from: { model: "claude-model" }, to: { model: "claude-fallback" } }]))
      rows.push({ type: "system", subtype: "model_refusal_fallback", ...base(id("s")), requestId: request, originalModel: "claude-model", fallbackModel: "claude-fallback", content: "Retried" })
    }
    const tools = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, index) => `toolu_${call}_${index}`)
    const results = []
    const result = (tool) => ({
      type: "user", ...base(id("r")), toolUseResult: { stdout: `ran ${tool}`, stderr: "", interrupted: false },
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: `output of ${tool}\n`.repeat(1 + Math.floor(next() * 20)), is_error: pick(0.1) }] },
    })
    for (const [index, tool] of tools.entries()) {
      const name = pick(0.5) ? "Bash" : "Read"
      rows.push(reply([{ type: "tool_use", id: tool, name, input: name === "Bash" ? { command: `npm test -- ${call}`, description: "Run the tests" } : { file_path: `/work/app/src/file-${call}.ts` } }], index === tools.length - 1 ? "tool_use" : null))
      // Claude Code runs a call while the reply streams on: its result can come before the reply's next call.
      if (index < tools.length - 1 && pick(0.15)) rows.push(result(tool))
      else results.push(tool)
    }
    for (const tool of results) rows.push(result(tool))
    if (pick(0.05)) rows.push({ ...prompt("Also keep the old API working."), ...{} })
    if (pick(0.04)) rows.push({ type: "attachment", ...base(id("q")), attachment: { type: "queued_command", commandMode: "prompt", prompt: "And run lint when done." } })
    if (pick(0.03)) rows.push({ type: "user", ...base(id("n")), origin: { kind: "task-notification" }, message: { role: "user", content: `<task-notification>\n<task-id>b${call}</task-id>\n<status>completed</status>\n<summary>Background command "Watch ${call}" completed (exit code 0)</summary>\n</task-notification>` } })
    if (pick(0.02)) {
      rows.push({ type: "system", subtype: "compact_boundary", ...base(id("c")), compactMetadata: { trigger: "auto", preTokens: 150000, postTokens: 20000 } })
      if (pick(0.7)) rows.push({ type: "user", ...base(id("cs")), isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation. Summary: built half the tree." } })
    }
    if (pick(0.02)) {
      rows.push({ type: "system", subtype: "local_command", ...base(id("lc")), content: "<command-name>/goal</command-name>" })
      rows.push({ type: "system", subtype: "local_command", ...base(id("lo")), content: "<local-command-stdout>Goal set</local-command-stdout>" })
    }
    if (pick(0.02)) rows.push({ type: "mystery-record", ...base(id("m")) })
    if (pick(0.01)) rows.push('{"type":"assistant","uuid":"torn')
    if (pick(0.03)) rows.push({ type: "assistant", ...base(id("sc")), isSidechain: true, message: { id: `side_${call}`, role: "assistant", model: "claude-model", content: [{ type: "text", text: "A subagent's line" }] } })
    if (pick(0.02)) rows.push({ type: "assistant", ...base(id("e")), isApiErrorMessage: true, error: "overloaded", message: { id: `err_${call}`, role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "API Error: overloaded" }] } })
    if (pick(0.02)) {
      rows.push({ type: "user", ...base(id("i")), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } })
      rows.push(prompt("Carry on, but smaller steps."))
    }
    if (pick(0.03)) {
      rows.push(reply([{ type: "text", text: `Done with part ${call}.` }], "end_turn"))
      rows.push(prompt(`Now part ${call + 1}.`))
    }
    if (pick(0.01) && previous) rows.push({ type: "last-prompt", explicit: true, leafUuid: previous, sessionId: "fin-session" })
    // A rewind names a message the conversation goes on from.
    previous = rows.findLast((row) => typeof row !== "string" && (row.type === "user" || row.type === "assistant") && !row.isSidechain && !row.isApiErrorMessage)?.uuid
  }
  rows.push({ type: "assistant", ...base(id("a")), requestId: "req_last", message: { id: "msg_last", role: "assistant", model: "claude-model", content: [{ type: "text", text: "All built and checked." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } })
  return Buffer.from(text(rows))
}

/** Every line's end in `body`, `lines` of them at random if fewer, and some cuts inside lines, which a decode leaves for the next. */
function cutsOf(body, seed, lines = Infinity, inside = 40) {
  let ends = []
  for (let index = body.indexOf(10); index >= 0; index = body.indexOf(10, index + 1)) ends.push(index + 1)
  const next = random(seed)
  if (ends.length > lines) ends = ends.filter(() => next() < lines / ends.length)
  const torn = Array.from({ length: inside }, () => Math.floor(next() * body.length))
  return [...new Set([...ends, ...torn])].filter((cut) => cut > 0 && cut < body.length).sort((a, b) => a - b)
}

const root = await mkdtemp(join(tmpdir(), "mako-resume-cuts-"))
try {
  const folder = join(root, ".claude", "projects", "-work-app")
  await mkdir(folder, { recursive: true })
  const provider = new ClaudeProvider(root)
  const path = join(folder, "fin-session.jsonl")
  for (const seed of [1, 2, 3]) {
    const body = claudeFin(seed, 120)
    const cuts = cutsOf(body, seed, 150)
    const { reread, resets } = await checkCuts(`claude seed ${seed}`, provider, path, body, cuts)
    const line = body.length / cuts.length
    console.log(`claude seed ${seed}: ${cuts.length} cuts of ${body.length} bytes, ${resets} read whole, median ${median(reread)} bytes before the cut read again (~${Math.round(median(reread) / line)} lines)`)
    assert.ok(resets < cuts.length / 10, `claude seed ${seed}: most cuts continue (${resets} of ${cuts.length} read whole)`)
    assert.ok(median(reread) < body.length / 20, `claude seed ${seed}: a continued decode reads only what came near the cut (median ${median(reread)} of ${body.length} bytes)`)
  }
  // Grown a few lines at a time, as a Fin writes: each continuation from the last.
  const body = claudeFin(7, 300)
  const ends = cutsOf(body, 7, Infinity, 0)
  const steps = ends.filter((_, index) => index % 5 === 0)
  const behind = await checkChain("claude chain", provider, path, body, steps, 25)
  console.log(`claude chain: ${steps.length} continuations of ${body.length} bytes, median ${median(behind)} bytes read again before each`)
  assert.ok(median(behind) < body.length / 50, "each continuation reads only what is new")
} finally {
  await rm(root, { recursive: true, force: true })
}
console.log("resume-cuts: ok")

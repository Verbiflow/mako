import assert from "node:assert/strict"
import type { JsonValue } from "@mako/host/contracts/json"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { parseCodexRecord } from "@mako/sessions/codex-records"
import { entriesToMessages } from "../src/lib/entry-messages"
import { responseSections, toExchanges } from "../src/lib/exchanges"
import { turnRows, type FoldRow, type TurnEntry, type TurnRow } from "../src/lib/turn-rows"
import { isHousekeeping, isProgressNote, SUBSTANTIVE } from "../src/lib/turn-answer"
import { pairTools } from "../src/lib/tools"
import { answerTurns } from "../src/dev/turn-answers-fixture"

/**
 * What a settled turn leaves in view (`stretchAnswer`): the real answer, never hidden behind housekeeping, a call or
 * two more, a question the person answered or a steer; never an empty reply or a progress note in its place.
 */

const at = (seconds: number) => Date.parse("2026-12-02T10:00:00.000Z") + seconds * 1000
const go: LiveUpdate = { kind: "user", text: "Why does the redirect loop?", requestId: "request-1", at: at(0) }
let clock = 0
const tool = (id: string, name: string, input: Record<string, JsonValue> = {}, output?: string): LiveUpdate => {
  clock += 5
  return { kind: "tool", id, title: name, name, status: "completed", input: JSON.stringify(input), ...(output !== undefined && { output }), at: at(clock), endedAt: at(clock + 1) }
}
const text = (id: string, words: string, phase?: "commentary" | "final_answer"): LiveUpdate => ({ kind: "text", id, text: words, ...(phase && { phase }) })
const steer = (words: string): LiveUpdate => ({ kind: "user", text: words, steeringFor: "request-1", at: at(clock + 2) })

const ANSWER = "The redirect loops because the session cookie is set on the callback's host while the app reads it on the apex domain, so every request looks signed out and goes back to sign-in. Setting the cookie's domain to the apex fixes it; I changed it in auth/session.ts and the e2e sign-in passes."
assert.ok(ANSWER.length >= SUBSTANTIVE)

function rowsOf(updates: LiveUpdate[], provider = "claude") {
  const exchange = toExchanges(entriesToMessages(reduceLiveUpdates([], [go, ...updates]), { kind: "live", running: false, provider }).messages).at(-1)!
  const sections = responseSections(exchange.response, exchange.system)
  return { sections, rows: turnRows({ sections, began: exchange.prompt?.timestamp }) }
}
const folds = (rows: readonly TurnRow[]) => rows.filter((row): row is FoldRow => row.kind === "fold")
const textOf = (entry: TurnEntry) =>
  entry.kind === "section" && (entry.section.kind === "prose" || entry.section.kind === "steer") ? entry.section.message.blocks.map((block) => (block.type === "text" ? block.text : "")).join("") : entry.kind
/** What a reader sees with every fold closed, top to bottom: each fold as "fold", what it keeps, then the messages. */
function shown(rows: readonly TurnRow[]): string[] {
  return rows.flatMap((row) =>
    row.kind === "fold" ? ["fold", ...row.kept.map((entry) => (entry.kind === "asked" ? `asked:${entry.call.name}` : textOf(entry)))] : row.kind === "message" ? [textOf(row.entry)] : [row.kind]
  )
}

// 1. The answer, then housekeeping (a to-do update, a pull request's status, a wait), then a short sign-off: the answer
// stays in view under the closed line, the sign-off after it; only the work folds.
{
  const { rows } = rowsOf([
    tool("read", "Read", { file_path: "/p/auth/session.ts" }), tool("edit", "Edit", { file_path: "/p/auth/session.ts", old_string: "a", new_string: "b" }),
    text("answer", ANSWER),
    tool("todo", "TodoWrite", { todos: [] }), tool("pr", "mcp__mako__pull_request_status", { number: 38 }), tool("wait", "mcp__mako__wait", { description: "CI on #38" }),
    text("sign-off", "Watching #38."),
  ])
  assert.deepEqual(shown(rows), ["fold", ANSWER, "Watching #38."])
  // With no sign-off at all, the answer is still what stays.
  const bare = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("answer", ANSWER), tool("report", "mcp__mako__agents_report", { status: "done" }), tool("todo", "TodoWrite", { todos: [] })])
  assert.deepEqual(shown(bare.rows), ["fold", ANSWER])
  // Real work between them is not housekeeping: the sign-off is the answer of what came after.
  const worked = rowsOf([text("answer", ANSWER), tool("edit", "Edit", { file_path: "/p/a.ts", old_string: "a", new_string: "b" }), tool("test", "Bash", { command: "npm test" }), text("sign-off", "Watching #38.")])
  assert.deepEqual(shown(worked.rows), ["fold", "Watching #38."])
  // A sign-off as long as what came before it is no sign-off.
  const level = rowsOf([text("answer", "x".repeat(200)), tool("todo", "TodoWrite", { todos: [] }), text("sign-off", "y".repeat(200))])
  assert.deepEqual(shown(level.rows), ["fold", "y".repeat(200)])
  // Each harness's own names, and Mako's read-only tools whatever the harness; acting tools never are.
  const call = (name: string) => pairTools([{ type: "toolCall", id: "c", name }])[0]!
  assert.ok(isHousekeeping(call("update_plan"), "codex"))
  assert.ok(isHousekeeping(call("mcp__mako__agents_status"), "cursor"))
  assert.ok(!isHousekeeping(call("mcp__mako__pull_request_merge"), "claude"))
  assert.ok(!isHousekeeping(call("update_plan"), "claude"), "a name is housekeeping only for the harness that declares it")
  assert.ok(!isHousekeeping(call("Bash"), "claude"))
}

// 2. The reply right before a question the person answered stays in view, with the question's row.
{
  const { rows } = rowsOf([
    tool("read", "Read", { file_path: "/p/a.ts" }),
    text("options", "Two ways to fix it: scope the cookie to the apex domain, or move the callback onto the apex. Which do you want?"),
    tool("ask", "AskUserQuestion", { questions: [{ question: "Which fix?" }] }, "User answered: scope the cookie"),
    tool("edit", "Edit", { file_path: "/p/a.ts", old_string: "a", new_string: "b" }),
    text("answer", "Scoped the cookie to the apex domain."),
  ])
  assert.deepEqual(shown(rows), ["fold", "Two ways to fix it: scope the cookie to the apex domain, or move the callback onto the apex. Which do you want?", "asked:AskUserQuestion", "Scoped the cookie to the apex domain."])
  // An unanswered question keeps nothing.
  const open = rowsOf([text("options", "Which?"), tool("ask", "AskUserQuestion", { questions: [{ question: "Which fix?" }] }, ""), text("answer", "Stopped.")])
  assert.deepEqual(shown(open.rows), ["fold", "Stopped."])
}

// 3. A steer mid-work: the substantive reply it answered stays in view above it, however much work ran between.
{
  const { rows } = rowsOf([
    tool("read", "Read", { file_path: "/p/a.ts" }), text("plan", ANSWER),
    ...Array.from({ length: 6 }, (_, index) => tool(`edit-${index}`, "Edit", { file_path: `/p/${index}.ts`, old_string: "a", new_string: "b" })),
    steer("Don't touch the apex config, scope it per app."),
    tool("edit-x", "Edit", { file_path: "/p/a.ts", old_string: "b", new_string: "c" }), text("answer", "Scoped per app instead."),
  ])
  assert.deepEqual(shown(rows), ["fold", ANSWER, "Don't touch the apex config, scope it per app.", "fold", "Scoped per app instead."])
  // A progress note before the steer is not that reply.
  const note = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("note", "Let me check the cookie code next."), tool("grep", "Grep", { pattern: "cookie" }), steer("Look at the callback first."), text("answer", "Looked.")])
  assert.deepEqual(shown(note.rows), ["fold", "Look at the callback first.", "Looked."])
}

// 4. An empty reply is drawn nowhere: the real reply before it is the answer.
{
  const { rows } = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("answer", "Fixed the cookie's domain."), tool("todo", "TodoWrite", { todos: [] }), text("empty", " \n ")])
  assert.deepEqual(shown(rows), ["fold", "Fixed the cookie's domain."])
  const after = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("answer", "Fixed."), text("empty", "\n")])
  assert.deepEqual(shown(after.rows), ["fold", "Fixed."])
}

// 5. Codex's phase: a `commentary` message is a progress note, never the answer; `final_answer` is, however short.
{
  const { rows } = rowsOf([
    text("c1", "I'm checking where the cookie is set.", "commentary"), tool("rg", "exec_command", { cmd: "rg cookie" }),
    text("final", "The cookie was scoped to the callback host; fixed.", "final_answer"),
    tool("wait", "wait", {}), text("c2", "Waiting for CI on #38.", "commentary"),
  ], "codex")
  assert.deepEqual(shown(rows), ["fold", "The cookie was scoped to the callback host; fixed."])
  // The phase rides from Codex's record through the live reduction to the block a section reads, deltas or not.
  const record = parseCodexRecord({ type: "response_item", payload: { type: "message", role: "assistant", id: "m1", phase: "commentary", content: [{ type: "output_text", text: "Looking." }] } })
  assert.equal(record?.kind === "assistant_response" ? record.phase : undefined, "commentary")
  const blocks = reduceLiveUpdates([], [go, { kind: "text", id: "m1", text: "Look" }, { kind: "text", id: "m1", text: "Looking.", phase: "final_answer", replace: true }, { kind: "text", id: "m1", text: "" }])
  assert.deepEqual(blocks.at(-1), { type: "text", text: "Looking.", phase: "final_answer", id: "m1" })
  // Without a phase (ACP harnesses, Claude): a short first-person note heading the answer folds when a much longer reply closes it.
  const acp = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("note", "Let me summarize what I found."), text("closing", ANSWER)], "cursor")
  assert.ok(isProgressNote("Let me summarize what I found."))
  assert.ok(!isProgressNote(ANSWER))
  assert.deepEqual(shown(acp.rows).at(-1), ANSWER)
  assert.ok(!shown(acp.rows).includes("Let me summarize what I found."), "the note folds")
  // A short reply that isn't a progress note stays part of the answer.
  const two = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("a", "Fixed it."), text("b", ANSWER)])
  assert.deepEqual(shown(two.rows), ["fold", "Fixed it.", ANSWER])
}

// 6. A stretch that ends in work after a substantive reply: the reply stays in view; after more than a call or two it doesn't.
{
  const { rows } = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("answer", ANSWER), tool("push", "Bash", { command: "git push" })])
  assert.deepEqual(shown(rows), ["fold", ANSWER])
  const long = rowsOf([text("plan", ANSWER), ...Array.from({ length: 4 }, (_, index) => tool(`b-${index}`, "Bash", { command: `step ${index}` }))])
  assert.deepEqual(shown(long.rows), ["fold"], "a reply before a stretch of work is no longer its answer")
  const narration = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("note", "I'll push it now."), tool("push", "Bash", { command: "git push" })])
  assert.deepEqual(shown(narration.rows), ["fold"], "a progress note isn't kept")
}

// What stays in view is drawn under the closed line only: opened, every member draws once, in order.
{
  const { rows } = rowsOf([tool("read", "Read", { file_path: "/p/a.ts" }), text("answer", ANSWER), tool("todo", "TodoWrite", { todos: [] }), text("sign-off", "Done.")])
  const [fold] = folds(rows)
  assert.deepEqual(fold!.members.map((entry) => (entry.kind === "section" ? entry.section.kind : entry.kind)), ["work", "prose", "work"])
}

// The six settled Cursor turns of the transcript fixture (`turn-answers-fixture.ts`), one per case above as the
// harness writes it: with every fold closed, each answer is in view, and the progress notes and the empty reply aren't.
{
  const { blocks } = answerTurns((index) => `request-${index}`, 1)
  const turns = toExchanges(entriesToMessages(blocks, { kind: "live", running: false, provider: "cursor" }).messages)
  assert.equal(turns.length, 6)
  const read = turns.map((exchange) => {
    const sections = responseSections(exchange.response, exchange.system)
    const rows = turnRows({ sections, began: exchange.prompt?.timestamp })
    assert.ok(rows.some((row) => row.kind === "fold"), `${exchange.prompt?.blocks.map((block) => (block.type === "text" ? block.text : "")).join("")}: its work folds`)
    return shown(rows).join(" ")
  }).join(" ")
  for (const words of [
    "I scoped the cookie to the apex domain", "Watching #38.",
    "There are two ways to fix it", "Scoped the cookie to the apex domain; sign-in passes.",
    "The helpers repeat the cookie options", "Leave session.ts alone",
    "Yes: all 42 sign-in checks pass.",
    "It passed twice in a row.",
    "Everything is committed",
  ])
    assert.ok(read.includes(words), `"${words}" isn't in view: ${read}`)
  for (const words of ["I'm rerunning the sign-in check twice.", "Waiting on the second run's report."])
    assert.ok(!read.includes(words), `the progress note "${words}" is in view`)
}

console.log("PASS: a settled turn keeps its real answer in view")

// Every event the transcript draws between messages: the words each kind
// reads as, its one treatment (quiet, attention, or a turn's cause where a
// prompt stands), and that the provider's own words stay available. Static
// render through the production components and projections; every case of the
// fixture page's "Every event" tab is drawn by `scripts/test-event-cases.tsx`.
import assert from "node:assert/strict"
import { providerTextEvidence } from "@mako/host/contracts/provider-failure"
import { renderToStaticMarkup } from "react-dom/server"
import { entriesFromMessages, type DecodedEntry as ThreadEntry, type Entry, type RecordRef } from "@mako/sessions"
import { backgroundReminderTurn, claudeTaskTurn, grokSubagentTurn, grokTaskTurn, parseClaudeTaskNotification } from "@mako/sessions/harnesses"
import { compactionEvent, mcpServerFailedEvent, modelChangedEvent, retriesEvent, type TranscriptEvent, type TurnCause } from "@mako/sessions/events"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { backgroundCommandTurn, CODEX_GOAL, codexGoalTurn, outputTail, subagentTurn } from "@mako/sessions/provider-turn"
import { Exchange } from "../src/components/transcript/exchange"
import { FailedRequestsContext } from "../src/components/transcript/failed-requests"
import type { LiveRequest } from "../src/lib/types"
import { TranscriptSourceContext } from "../src/components/transcript/source-context"
import { MoveDividersContext } from "../src/components/transcript/transcript-notes"
import { entriesToMessages } from "../src/lib/entry-messages"
import { createExchangeBuilder } from "../src/components/viewer/exchange-builder"
import type { ViewedThread } from "../src/state/thread-state"
import { exchangeInterrupted, exchangeRequests, promptLabel, toExchanges, turnExchange, turnRequest, type Exchange as ExchangeData } from "../src/lib/exchanges"
import { causeWords, eventLabel, eventWords, setupWords, standingNotes } from "../src/lib/transcript-events"
import { waitedWords } from "@mako/host/contracts/fin-fallback"
import { textOf } from "../src/lib/format"
import { acpStore, type LiveAcpConversation } from "../src/state/acp"
import { threadsStore } from "../src/state/threads"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"
import { carriedHistories, continueTurnPrompt, type MakoPrompt, type TurnStop } from "../src/state/prompt-delivery"
import { projectLive } from "../src/state/live-projection"
import { recorded, recordFile } from "../src/lib/recorded-origins"
import { OriginalBody } from "../src/components/transcript/show-original-dialog"
import type { OriginalReading } from "../src/state/thread-viewing"
import { homeRelative } from "../src/lib/skill-matrix"
import { savedContinuation } from "@mako/host/contracts/turn-continuation"
import { goalContinuePrompt, goalStartPrompt } from "@mako/host/contracts/live-goals"
import { setPref } from "@/state/prefs"
import { setTurnFoldOpen, turnFoldKey } from "@/state/turn-folds"

threadsStore.set({ descriptors: fixtureHarnesses })
const LIVE = "21111111-1111-4111-8111-111111111111"
const live: LiveAcpConversation = {
  key: LIVE, draftKey: LIVE, kind: "live", harness: "cursor", cwd: "/disposable", blocks: [], queued: [], hiddenUserPrompt: null,
  createdAt: 1, updatedAt: 1, permission: null, sending: false, canceling: false,
  control: { activeBindingId: LIVE, bindings: [], merges: [], transfers: [], actions: [] },
  session: { id: LIVE, harness: "cursor", cwd: "/disposable", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
}
acpStore.set({ activeKey: LIVE, conversations: { [LIVE]: live } })

const at = (minute: number) => new Date(Date.UTC(2026, 9, 12, 2, minute)).toISOString()
const saved = (entries: ThreadEntry[], harness = "claude") => toExchanges(entriesToMessages(entriesFromMessages(entries), { kind: "saved", provider: harness }).messages)
const streamed = (updates: LiveUpdate[], harness = "claude") => toExchanges(entriesToMessages(reduceLiveUpdates([], updates), { kind: "live", running: false, provider: harness }).messages)
const draw = (exchanges: ExchangeData[], extra: { stops?: Record<string, TurnStop>; mako?: Record<string, MakoPrompt> } = {}) =>
  renderToStaticMarkup(
    <TranscriptSourceContext value={{ liveId: LIVE }}>
      {exchanges.map((exchange) => (
        <Exchange key={exchange.id} exchange={exchange} interrupted={extra.stops?.[exchange.id]} sentByMako={extra.mako?.[exchange.id]} />
      ))}
    </TranscriptSourceContext>
  )
/** A `<task-notification>` as Claude Code 2.1.283 writes it into the session (shapes from this Mac's sessions, text neutralized). */
const notification = (fields: { task: string; status: string; summary: string; result?: string; event?: string; durationMs?: number }) => [
  "<task-notification>",
  `<task-id>${fields.task}</task-id>`,
  `<tool-use-id>toolu_01${fields.task}</tool-use-id>`,
  `<output-file>/private/tmp/claude-501/-fixture/session/tasks/${fields.task}.output</output-file>`,
  `<status>${fields.status}</status>`,
  `<summary>${fields.summary}</summary>`,
  ...fields.event === undefined ? [] : [`<event>${fields.event}</event>`],
  ...fields.result === undefined ? [] : [`<result>${fields.result.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</result>`],
  ...fields.durationMs === undefined ? [] : [`<usage><subagent_tokens>632780</subagent_tokens><tool_uses>282</tool_uses><duration_ms>${fields.durationMs}</duration_ms></usage>`],
  "<note>A task-notification fires each time this agent stops with no live background children of its own.</note>",
  "</task-notification>",
].join("\n")
/** What Claude's reader and its live driver both make of a notification. */
const claudeTurn = (text: string, output?: string) => claudeTaskTurn(parseClaudeTaskNotification(text)!, output)
const claudeTask = (summary: string, status: string, minute: number, more: { result?: string; event?: string; durationMs?: number; output?: string } = {}): ThreadEntry => {
  const turn = claudeTurn(notification({ task: "b1", status, summary, ...more }), more.output)
  const entry: Extract<ThreadEntry, { kind: "event" }> = { kind: "event", at: at(minute), label: turn.reason, opensTurn: true }
  if (turn.cause) entry.cause = turn.cause
  if (turn.body) entry.body = turn.body
  return entry
}
const say = (text: string): ThreadEntry => ({ kind: "assistant", blocks: [{ type: "text", text }] })
const go: LiveUpdate = { kind: "user", text: "Run the suite" }
const marker = (event: TranscriptEvent): LiveUpdate => ({ kind: "event", ...event })
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ")

/* ------------------------------------------------------------------ */
/* the words                                                           */
/* ------------------------------------------------------------------ */

const words: Array<[TurnCause, string, string | undefined, string | undefined]> = [
  [{ kind: "command", outcome: "finished", name: "Watch the checks", exitCode: 0 }, "Background command finished", "Watch the checks", undefined],
  [{ kind: "command", outcome: "failed", name: "Run the tests", exitCode: 2 }, "Background command failed (exit 2)", "Run the tests", "error"],
  [{ kind: "command", outcome: "failed" }, "Background command failed", undefined, "error"],
  [{ kind: "command", outcome: "stopped", name: "Tail", signal: "SIGTERM" }, "Background command stopped (SIGTERM)", "Tail", undefined],
  [{ kind: "command", outcome: "unfinished" }, "Background command didn't finish", "its session ended first", undefined],
  [{ kind: "agent", outcome: "finished", name: "Audit" }, "Agent finished", "Audit", undefined],
  [{ kind: "agent", outcome: "failed", name: "Index" }, "Agent failed", "Index", "error"],
  [{ kind: "agent", outcome: "stopped" }, "Agent stopped", undefined, undefined],
  [{ kind: "monitor", outcome: "event", name: "CI turned green" }, "Monitor reported", "CI turned green", undefined],
  [{ kind: "monitor", outcome: "ended", name: "deploy logs" }, "Monitor stopped watching", "deploy logs", undefined],
  [{ kind: "task", outcome: "progress", name: "Deploy preview" }, "Background task reported progress", "Deploy preview", undefined],
  [{ kind: "task", outcome: "finished" }, "Background task finished", undefined, undefined],
  [{ kind: "goal" }, "Continued toward the goal", undefined, undefined],
  [{ kind: "goal", objective: "Ship the event lines" }, "Continued toward the goal", "Ship the event lines", undefined],
  [{ kind: "monitor", outcome: "event", name: "PR #8 checks", output: "compute-local: pass" }, "compute-local: pass", "PR #8 checks", undefined],
  [{ kind: "monitor", outcome: "ended", name: "PR #8 checks", output: "image: fail" }, "image: fail", "PR #8 checks · stopped watching", undefined],
]
for (const [cause, title, detail, tone] of words) {
  const said = causeWords(cause)
  assert.equal(said.title, title)
  assert.equal(said.detail, detail, title)
  assert.equal(said.tone, tone, title)
}
assert.equal(causeWords({ kind: "goal" }, "Codex").title, "Codex continued toward the goal")
assert.equal(causeWords({ kind: "agent", outcome: "finished", name: "Build", durationMs: 3_530_972 }).aside, "58m 50s", "how long an agent ran stands beside its name")
assert.equal(causeWords({ kind: "command", outcome: "finished", name: "Sleep", durationMs: 8_200 }).aside, "8s")
assert.equal(causeWords({ kind: "command", outcome: "finished", name: "Sleep", durationMs: 400 }).aside, undefined, "under a second says nothing")
assert.equal(eventLabel(causeWords({ kind: "agent", outcome: "finished", name: "Build", durationMs: 65_000 })), "Agent finished · Build · 1m 05s")
assert.ok(words.every(([cause]) => !/exit code 0|\(exit 0\)/.test(causeWords(cause).title)), "a clean exit says nothing about its code")

assert.deepEqual(eventWords(mcpServerFailedEvent("linear", "could not connect")), { glyph: "mcp", title: "MCP server linear didn't start", detail: "could not connect", tone: "warning" })
assert.deepEqual(eventWords({ label: "Warning", detail: "Approaching your 5-hour limit · resets 5:10am", tone: "warning" }),
  { glyph: "warning", title: "Approaching your 5-hour limit · resets 5:10am", tone: "warning" }, "a generic label gives way to what it says")
assert.deepEqual(eventWords({ label: "Notice", detail: "/model · Kept model as `Fable 5.1`" }), { glyph: "notice", title: "/model · Kept model as `Fable 5.1`" })
assert.equal(eventWords(compactionEvent({ trigger: "automatic", tokensBefore: 182_000, tokensAfter: 24_000 })).glyph, "compaction")
assert.equal(eventWords(modelChangedEvent("a", "b")).glyph, "model")
assert.equal(eventWords({ label: "Interrupted", detail: "replaced by a newer message" }).glyph, "stop")
assert.equal(eventWords({ label: "Review mode started" }).glyph, "review")
assert.equal(eventWords({ label: "Earlier history not shown", detail: "412 earlier entries (9 user turns) remain" }).glyph, "history")
assert.equal(eventWords({ label: "Rate limited", tone: "warning" }).glyph, "limit")
assert.equal(eventWords({ label: "Authentication failed", tone: "error" }).glyph, "key")
assert.equal(eventWords({ label: "deploy-guard plugin didn't load", tone: "warning", setup: true }).glyph, "plugin")
assert.deepEqual(eventWords({ label: 'Background command "npm test" completed (exit code 0)', cause: { kind: "command", outcome: "finished", name: "npm test", exitCode: 0 } }),
  { glyph: "command", title: "Background command finished", detail: "npm test" }, "a marker with a cause reads as the cause")

const signIn = ["wisprflow", "todoist", "axiom"].map((server) => mcpServerFailedEvent(server, "sign-in required"))
assert.deepEqual(setupWords(signIn), { glyph: "mcp", title: "3 MCP servers need sign-in", detail: "wisprflow, todoist, axiom", tone: "warning" })
assert.deepEqual(setupWords([...signIn, mcpServerFailedEvent("paper", "connection closed")]),
  { glyph: "mcp", title: "4 MCP servers didn't start", detail: "wisprflow, todoist, axiom, paper", tone: "warning" })
assert.deepEqual(setupWords([signIn[0]!, { label: "Warning", detail: "Codex is ignoring 2 settings", tone: "warning", setup: true }]),
  { glyph: "mcp", title: "MCP server wisprflow didn't start", detail: "sign-in required · 1 other setup notice", tone: "warning" })
assert.deepEqual(setupWords([{ label: "Grok permission rules", detail: "2 denied", setup: true }, { label: "deploy-guard plugin didn't load", tone: "warning", setup: true }]),
  { glyph: "warning", title: "2 setup notices", detail: "Grok permission rules, deploy-guard plugin didn't load", tone: "warning" }, "a group names what it holds")
console.log("Words: every cause, marker and setup group reads as a sentence; a clean exit hides its code; numbers carry their nouns")

/* ------------------------------------------------------------------ */
/* turns the provider started                                          */
/* ------------------------------------------------------------------ */

const REPORT = "I built both pieces: the window shortcut and the element tree.\n\n**Checks**\n- Typecheck passes.\n- `<Tree>` renders each frame."
const finished = draw(saved([claudeTask(`Background command "Watch the pull request's checks until done" completed (exit code 0)`, "completed", 20, { output: "build\tpass\nAll checks were successful" }), say("All 14 checks passed.")]))
assert.match(finished, /data-provider-turn="command"/)
assert.match(text(finished), /Background command finished Watch the pull request's checks until done \d{1,2}:20 [AP]M/, "the cause, what it was, and its moment on one line")
assert.doesNotMatch(finished, /continued on its own/, "no boilerplate prefix")
assert.doesNotMatch(finished, /exit code 0|All checks were successful/, "nothing below the line is mounted until it opens")
assert.match(finished, /<button[^>]*data-event-line[^>]*aria-expanded="false"[^>]*aria-controls=/, "the line opens onto the end of the command's output")
assert.match(finished, /justify-end/, "it stands where a prompt would")
assert.match(finished, /<time dateTime="2026-10-12T02:20:00.000Z"/, "the moment is a time element, inline")
assert.doesNotMatch(finished, /lucide-bot/, "a command wears the shell glyph, not a robot")
assert.match(finished, /lucide-square-terminal|lucide-terminal/, "the tool rows' shell glyph")
const outputOpener = saved([claudeTask(`Background command "Watch" completed (exit code 0)`, "completed", 20, { output: "build\tpass\nAll checks were successful" }), say("Done.")])[0]!.opener!
assert.equal(outputOpener.note?.body, "```output\nbuild\tpass\nAll checks were successful\n```", "the end of the output, as written, is what opens")

// A command with nothing left to read is a note: the sentence would only repeat the line.
const bare = draw(saved([claudeTask(`Background command "Watch the test logs" completed (exit code 0)`, "completed", 21), say("Done.")]))
assert.match(bare, /role="note" data-event-line/, "nothing to open, so nothing pretends to open")
assert.doesNotMatch(bare, /aria-expanded/)

const failed = draw(saved([claudeTask(`Background command "Run the test suite" failed with exit code 1`, "failed", 22), say("Two tests fail.")]))
assert.match(failed, /class="[^"]*text-negative">Background command failed \(exit 1\)</, "a failure reads in its tone, with its exit code")

// The reported row: an agent's line is short, its report opens, and Claude's own sentence is nowhere.
const agentTurn = claudeTurn(notification({ task: "afb850976a0db183f", status: "completed", summary: `Agent "Build the window shortcut and element tree" finished`, result: `[harness: subagent output matched instruction-shaped pattern(s): harness-envelope-tag. Control tags below are neutralized.]\n\n${REPORT}`, durationMs: 3_530_972 }))
assert.deepEqual(agentTurn.cause, { kind: "agent", outcome: "finished", agentId: "afb850976a0db183f", name: "Build the window shortcut and element tree", durationMs: 3_530_972 })
assert.equal(agentTurn.body, REPORT, "the report, unescaped and without Claude's note to its model, is the body")
const reported = saved([{ kind: "event", at: at(26), label: agentTurn.reason, cause: agentTurn.cause!, body: agentTurn.body!, opensTurn: true }, say("Both pieces are in.")])
const reportedRow = draw(reported)
assert.match(text(reportedRow), /Agent finished Build the window shortcut and element tree 58m 50s \d{1,2}:26 [AP]M/, "short: what, which, how long, when")
assert.doesNotMatch(reportedRow, /I built both pieces|finished&quot;|Agent &quot;/, "neither the report nor Claude's sentence is in the line")
assert.match(reportedRow, /<button[^>]*data-event-line[^>]*aria-expanded="false"/, "the report opens")
assert.equal(promptLabel(reported[0]!), "Agent finished · Build the window shortcut and element tree · 58m 50s", "the navigator names the turn in the same words")

// Live, the driver reads the same line Claude wrote as the turn's prompt, so live and saved are the same turn.
const liveAgent = streamed([{ kind: "provider-turn", ...agentTurn, at: Date.parse(at(26)) }, { kind: "text", id: "t", text: "Both pieces are in." }])
assert.equal(liveAgent[0]!.opener?.timestamp, Date.parse(at(26)), "a live opener carries the moment the host received it")
assert.equal(liveAgent[0]!.opener?.note?.body, REPORT)
assert.match(text(draw(liveAgent)), /Agent finished Build the window shortcut and element tree 58m 50s \d{1,2}:26 [AP]M/, "live shows its time, as saved does")

// A monitor's event is the news: what it printed is the line, the watch it came from is the detail.
const monitor = claudeTurn(notification({ task: "beswk00fy", status: "completed", summary: `Monitor event: "PR #8 CI checks finishing (pass or fail)"`, event: "compute-local: pass\nconformance: pass" }))
assert.deepEqual(monitor.cause, { kind: "monitor", outcome: "event", name: "PR #8 CI checks finishing (pass or fail)", output: "compute-local: pass" })
assert.equal(monitor.body, "```output\ncompute-local: pass\nconformance: pass\n```", "the whole event opens")
const monitorRow = draw(streamed([{ kind: "provider-turn", ...monitor, at: Date.parse(at(19)) }, { kind: "text", id: "t", text: "Two passed." }]))
assert.match(text(monitorRow), /compute-local: pass PR #8 CI checks finishing \(pass or fail\) \d{1,2}:19 [AP]M/)
assert.match(monitorRow, /data-provider-turn="monitor"/)
const single = claudeTurn(notification({ task: "beswk00fy", status: "completed", summary: `Monitor "PR #8 checks" stream ended`, event: "image: fail" }))
assert.equal(single.body, undefined, "a one-line event is all on the line")
assert.equal(causeWords(single.cause!).title, "image: fail")

const stopped = draw(streamed([{ kind: "provider-turn", ...backgroundCommandTurn({ description: "Tail the dev server log", signal: "SIGTERM" }) }, { kind: "text", id: "t", text: "Stopped." }], "grok"))
assert.match(text(stopped), /Background command stopped \(SIGTERM\) Tail the dev server log/)

const agent = draw(streamed([{ kind: "provider-turn", ...subagentTurn({ description: "Index the repository", state: "failed" }) }, { kind: "text", id: "t", text: "It ran out of memory." }], "devin"))
assert.match(text(agent), /Agent failed Index the repository/)
assert.match(agent, /data-provider-turn="agent"/)
assert.doesNotMatch(agent, /aria-expanded/, "Devin's own sentence for it would only repeat the line")

const goal = draw(streamed([{ kind: "provider-turn", ...CODEX_GOAL }, { kind: "text", id: "t", text: "Next: wire the footer." }], "codex"))
assert.match(text(goal), /Codex continued toward the goal/)
assert.doesNotMatch(goal, /took a turn toward the goal/)
const standing = codexGoalTurn({ objective: "Ship the event lines\nand their screenshots", tokensUsed: 48_210, tokenBudget: 200_000 })
assert.deepEqual(standing.cause, { kind: "goal", objective: "Ship the event lines" })
assert.equal(standing.body, "Ship the event lines\nand their screenshots\n\n48,210 tokens used of a 200,000-token budget.")
assert.equal(codexGoalTurn({ objective: "Ship it", tokensUsed: 0, tokenBudget: null }).body, "0 tokens used so far, with no budget.", "a one-line objective is all on the line")
assert.match(text(draw(streamed([{ kind: "provider-turn", ...standing }, { kind: "text", id: "t", text: "Next." }], "codex"))), /Codex continued toward the goal Ship the event lines/)

const words_ = draw(streamed([{ kind: "provider-turn", reason: "The server restarted while you were working." }, { kind: "text", id: "t", text: "Resuming." }], "opencode"))
assert.match(words_, /data-provider-turn="said"/)
assert.match(text(words_), /The server restarted while you were working\./, "with nothing to reword, the provider's own sentence is the line")
assert.doesNotMatch(words_, /aria-expanded/, "a short sentence of its own has nothing more to open")

const folded = draw(saved([claudeTask(`Background command "Watch the test logs" failed with exit code 1`, "failed", 32), { kind: "user", at: at(33), text: "What failed?" }, say("The watcher exited.")]))
assert.match(folded, /data-provider-turn="command"/, "a cause delivered with the next prompt reads as a cause under it")
assert.doesNotMatch(folded, /h-px flex-1 bg-hairline/, "no hairline separator")

// Cursor's canned message for Build on a plan is not reworded: its label and first line are the line, the rest opens.
const plan = draw(saved([{ kind: "event", at: at(47), label: "Implement plan", detail: "Implement the plan as specified.", body: "Implement the plan as specified. Do NOT edit the plan file itself.", opensTurn: true }, say("Starting.")], "cursor"))
assert.match(text(plan), /Implement plan Implement the plan as specified\./)
assert.match(plan, /data-provider-turn="said"/)
assert.doesNotMatch(plan, /Do NOT edit/, "the body waits until the line is opened")

// Every harness's settled work carries what there is to read: an agent's report, a command's output, a duration.
const grokTask = grokTaskTurn({ task_id: "t", description: "Sleep then print", command: "sleep 8; echo BG-DONE", exit_code: 0, output: "\u001b[32mBG-DONE\u001b[0m\n", start_time: { secs_since_epoch: 100 }, end_time: { secs_since_epoch: 108, nanos_since_epoch: 200_000_000 } })
assert.deepEqual(grokTask.cause, { kind: "command", outcome: "finished", name: "Sleep then print", exitCode: 0, durationMs: 8_200 })
assert.equal(grokTask.body, "```output\nBG-DONE\n```", "terminal colours are left out")
assert.equal(grokTaskTurn({ description: "Watch deploys", kind: "monitor", output: "deploy 41 done" }).cause?.kind, "monitor")
const reminder = `<system-reminder>\nBackground task "t" completed (exit code: 0).\nDescription: Sleep then print | Duration: 8.2s\nUse get_command_or_subagent_output("t") to see the full output.\n</system-reminder>`
const grokSaved = backgroundReminderTurn(reminder, new Map([["t", { task_id: "t", output: "BG-DONE" }]]))!
assert.deepEqual(grokSaved.cause, { kind: "command", outcome: "finished", name: "Sleep then print", exitCode: 0, durationMs: 8_200 }, "saved reads the reminder's duration")
assert.equal(grokSaved.body, "```output\nBG-DONE\n```", "and its task's output, from the snapshot the store kept")
const wake = `<system-reminder>\nWhile you were idle, 1 background subagent completed:\n- [general-purpose] "Sleep 20 then reply" — completed successfully (32.9s, 2 tool calls)\n=== Task 01a0 ===\nCommand: [subagent:general-purpose] Sleep 20 then reply\nStatus: completed\n\n=== Output ===\nCHILD_DONE\n\n<subagent_meta>id=01a0, duration_ms=32944</subagent_meta>\n</system-reminder>`
assert.deepEqual(backgroundReminderTurn(wake), { reason: 'Subagent "Sleep 20 then reply" completed', cause: { kind: "agent", outcome: "finished", agentId: "01a0", name: "Sleep 20 then reply", durationMs: 32_900 }, body: "CHILD_DONE" })
assert.deepEqual(grokSubagentTurn({ sessionUpdate: "subagent_finished", subagent_id: "01a0", status: "completed", duration_ms: 32_944, output: "CHILD_DONE", will_wake: true }, "Sleep 20 then reply"),
  { reason: 'Subagent "Sleep 20 then reply" completed', cause: { kind: "agent", outcome: "finished", agentId: "01a0", name: "Sleep 20 then reply", durationMs: 32_944 }, body: "CHILD_DONE" }, "live reads the same subagent from its finish")
assert.equal(outputTail("one\r10%\r100%\ntwo\n\n"), "100%\ntwo", "a progress bar's line is its last drawing")
console.log("Causes: each stands where a prompt would, in plain words with its time, and opens onto what the work left to read")

// The history viewer builds its exchanges itself, a page at a time: a cause opens its own turn there too.
const viewed = (entries: ThreadEntry[]) => {
  const flat = entriesFromMessages(entries)
  const thread: ViewedThread = { ref: { harness: "claude", nativeId: "n", path: "/fixture/viewed.jsonl" }, entries: flat, pageStart: 0, totalEntries: flat.length, hasEarlier: false }
  return createExchangeBuilder()(thread)
}
const viewedTurns = viewed([{ kind: "user", text: "Watch the checks" }, say("Watching."), claudeTask(`Background command "Watch the checks" completed (exit code 0)`, "completed", 20), say("All green.")])
assert.equal(viewedTurns.length, 2, "the cause opens a second exchange, as toExchanges draws it")
assert.equal(viewedTurns[1]!.opener?.note?.cause?.kind, "command")
assert.match(text(draw(viewedTurns)), /Background command finished Watch the checks/)
const viewedFolded = viewed([claudeTask(`Background command "Watch" failed with exit code 1`, "failed", 30), { kind: "user", text: "What failed?" }, say("It exited.")])
assert.match(draw(viewedFolded), /data-provider-turn="command"/)
assert.doesNotMatch(draw(viewedFolded), /h-px flex-1 bg-hairline/)

// The person wrote to a Fin from its Apex's composer while the Apex's turn ran: their words and the routing line stand
// apart, answered by no turn, and the Apex's turn goes on as one, streaming where it was.
const direct = { to: "android", fin: "thread-android", request: "req-direct", received: "received-direct", delivery: "steer", at: Date.parse(at(31)) } as const
const directEvent: TranscriptEvent = { label: "You wrote to android directly", body: "Use the new signing key.", direct }
const liveDirect = streamed([go, { kind: "text", id: "t1", text: "Running it." }, marker(directEvent), { kind: "text", id: "t2", text: "All green." }])
assert.deepEqual(liveDirect.map((exchange) => Boolean(exchange.direct)), [false, true], "the turn, then the direct message beside it")
assert.equal(liveDirect[0]!.response.length, 2, "the Apex's turn stays one, its words on both sides of the message in it")
assert.equal(turnExchange(liveDirect)?.id, liveDirect[0]!.id, "the turn still streams, not the message")
assert.equal(liveDirect[1]!.timestamp, direct.at, "it stands at the time it was sent")
assert.equal(promptLabel(liveDirect[1]!), "To android: Use the new signing key.")
const directDrawn = draw(liveDirect)
assert.match(directDrawn, /data-direct-exchange/)
assert.match(directDrawn, /data-routed-direct/)
assert.match(text(directDrawn), /Use the new signing key\. .*Fin · android · direct/, "the person's words, then where they went")
const viewedDirect = viewed([{ kind: "user", text: "Run the suite" }, say("Running it."), { kind: "event", at: at(31), ...directEvent }, say("All green.")])
assert.deepEqual(viewedDirect.map((exchange) => Boolean(exchange.direct)), [false, true, false], "saved, the turn's words after it go on below it")
assert.equal(viewedDirect[2]!.prompt, undefined, "no prompt of the person's opens what follows")
assert.match(text(draw(viewedDirect)), /Running it\. .*Use the new signing key\. .*Fin · android · direct.*All green\./)
console.log("Direct messages: the person's words to a Fin stand apart from the Apex's turn, live and saved")


/* ------------------------------------------------------------------ */
/* markers inside a turn                                               */
/* ------------------------------------------------------------------ */

const markers = draw(streamed([
  go,
  { kind: "text", id: "a1", text: "Reading." },
  marker(compactionEvent({ trigger: "automatic", tokensBefore: 182_000, tokensAfter: 24_000, durationMs: 8_000, summary: "Kept: the plan." })),
  marker(modelChangedEvent("gpt-6-astra", "gpt-5.5", "capacity")),
  marker({ label: "Interrupted", detail: "replaced by a newer message" }),
  { kind: "text", id: "a2", text: "Continuing." },
]))
assert.match(text(markers), /Context compacted Automatic · 182K → 24K tokens · took 8s/)
assert.match(text(markers), /Model changed gpt-6-astra → gpt-5\.5 · capacity/)
assert.match(text(markers), /Interrupted replaced by a newer message/)
assert.equal(markers.match(/role="note" data-event-line/g)?.length, 2, "quiet markers are notes, one line each")
assert.equal(markers.match(/<button[^>]*data-event-line/g)?.length, 1, "only the marker with a body opens")
assert.doesNotMatch(markers, /Kept: the plan/, "a summary stays unmounted until opened")
assert.doesNotMatch(markers, /text-caution|text-negative/, "ambient markers carry no hue")

const warning = draw(streamed([go, marker({ label: "Warning", detail: "Approaching your 5-hour limit · resets 5:10am", tone: "warning" })]))
assert.match(warning, /lucide-triangle-alert[^"]*text-caution/, "a warning's glyph takes the caution hue")
assert.match(warning, /data-event-title="true" class="[^"]*text-foreground">Approaching your 5-hour limit/, "its words stand at full strength, not painted")
assert.doesNotMatch(text(warning), /Warning Approaching/, "the category label gives way to what it says")

const failure = draw(streamed([go, marker({ label: "Turn failed", detail: "stream disconnected before completion", tone: "error" })]))
assert.match(failure, /lucide-circle-alert[^"]*text-negative/)
assert.match(failure, /class="[^"]*text-negative">Turn failed</)
// A usage limit ends a turn, which isn't a failure: what it held waits or goes on, and the line beside it says which.
for (const words of ["Your team has reached its usage limit Please reach out to an admin to increase your limit, or return on 11/8/2026 when your usage resets.", "You've hit your weekly limit · resets 1pm (America/Los_Angeles)"]) {
  const limit = eventWords({ label: "Turn failed", detail: words, tone: "error" })
  assert.deepEqual([limit.title, limit.tone, limit.glyph], ["Usage limit", undefined, "limit"], words)
  assert.equal(limit.detail, words, "its words stay")
  assert.doesNotMatch(draw(streamed([go, marker({ label: "Turn failed", detail: words, tone: "error" })])), /text-negative/)
}
// One move, one line: the limit's line gives way to what came of it, in its exchange or the next, and stands alone otherwise.
const limited = { message: { note: { label: "Turn failed", detail: "You've hit your usage limit" } }, after: 0 }
const moveLine = { message: { note: { label: "Moved to Claude Code", detail: "Cursor is at its limit" } }, after: 0 }
const treeLine = { message: { note: { label: "Cursor ran out until Sun 12:00 AM PST", detail: "This Thread moved to Claude Code." } }, after: 0 }
const notesLeft = (system: (typeof limited)[], later: (typeof limited)[] = []) => standingNotes(system, later).map((note) => note.message.note.label)
assert.deepEqual(notesLeft([limited, moveLine]), ["Moved to Claude Code"], "a Fin's move")
assert.deepEqual(notesLeft([limited], [treeLine]), [], "an Apex's, the tree's line landing in the turn it started")
assert.deepEqual(notesLeft([treeLine]), ["Cursor ran out until Sun 12:00 AM PST"])
assert.deepEqual(notesLeft([limited]), ["Turn failed"], "nothing came of it: it stands")
// A wait for the reset, once it ends: its one quiet line, in the limit's place, said as the host words it.
{
  const reset = Date.UTC(2026, 10, 5, 23, 10)
  const waited = waitedWords(reset, reset - 2 * 3_600_000)
  assert.match(waited.label, /^Waited until \d{1,2}:10 [AP]M/, "the time it waited until, its day left out on the same day")
  assert.equal(waited.detail, "the usage limit reset")
  assert.match(waitedWords(reset, reset - 3 * 86_400_000).label, /^Waited until [A-Z][a-z]{2},? /, "a wait from another day names the reset's day")
  const waitedLine = { message: { note: waited }, after: 0 }
  assert.deepEqual(notesLeft([limited], [waitedLine]), [], "the limit's line gives way to the wait's, in the next turn")
  assert.deepEqual(notesLeft([limited, waitedLine]), [waited.label], "or in its own")
  const drawn = eventWords(waited)
  assert.deepEqual([drawn.glyph, drawn.tone], ["limit", undefined], "drawn as a limit's line, quiet: no tone, no action")
  const line = draw(streamed([go, marker(waited)]))
  assert.match(text(line), /Waited until/)
  assert.match(line, /data-event-line/, "one event line, as a move's")
}
assert.equal(eventWords({ label: "Turn failed", detail: "Failed to authenticate: invalid API key. Claude usage limit reached.", tone: "error" }).tone, "error", "a fault only the person can fix stays a failure, whatever else it says")

// A provider's retries that ended are the host's log's: a journal from before keeps their markers, and they draw nothing.
const retries = draw(streamed([go, marker(retriesEvent({ count: 3, outcome: "recovered", durationMs: 41_000 }, "Overloaded (529)")), { kind: "text", id: "a3", text: "Here it is." },
  marker(retriesEvent({ count: 5, outcome: "gave-up", durationMs: 62_000 }))]))
assert.doesNotMatch(text(retries), /Recovered after|Retried/, "an old journal's retry markers draw nothing")
assert.match(text(retries), /Here it is\./, "and what was around them draws as ever")
assert.equal(entriesToMessages(reduceLiveUpdates([], [{ kind: "event", ...retriesEvent({ count: 2, outcome: "recovered", durationMs: 3_000 }) }]), { kind: "live", running: false, provider: "claude" }).messages.length, 0,
  "no message is made of one")

const long = draw(streamed([go, marker({ label: "Warning", detail: "Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings in config.toml.", tone: "warning" })]))
assert.match(long, /<button[^>]*data-event-line[^>]*aria-expanded="false"/, "a line too long to fit opens onto the whole of it")

const queued = draw(saved([{ kind: "user", at: at(35), text: "Keep going" }, say("Working."), { kind: "event", label: `Background command "npm test" completed (exit code 0)`, cause: { kind: "command", outcome: "finished", name: "npm test", exitCode: 0 } }, say("Tests pass.")]))
assert.match(text(queued), /Background command finished npm test/, "a queued notification inside a turn reads as the cause it is")
// A monitor's event Claude took in mid-turn: live, the driver reads the `queued_command` line saved history reads, and draws it where saved history does.
const tick = claudeTurn(notification({ task: "bmon1", status: "completed", summary: `Monitor event: "PR #8 CI checks"`, event: "compute-local: pass\nconformance: pass" }))
const tickMarker = { label: tick.reason, ...tick.cause && { cause: tick.cause }, ...tick.body && { body: tick.body } }
const liveTick = streamed([go, { kind: "tool", id: "b", name: "Bash", title: "Bash", status: "completed", input: '{"command":"npm run build"}', output: "built" },
  { kind: "event", ...tickMarker, id: "l1", source: { harness: "claude", record: "l1" } }, { kind: "text", id: "a", text: "Two checks passed." }])
const savedTick = saved([{ kind: "user", at: at(35), text: "Run the suite" },
  { kind: "assistant", blocks: [{ type: "tool", id: "b", name: "Bash", input: '{"command":"npm run build"}', output: "built" }] },
  { kind: "event", id: "l1", source: { harness: "claude", record: "l1" }, ...tickMarker }, say("Two checks passed.")])
const order = (exchanges: ExchangeData[]) => exchanges.flatMap((exchange) => exchange.response.map((message) => message.note ? `note:${message.note.label}:${message.note.source?.record}` : message.blocks.map((block) => block.type).join(",")))
assert.deepEqual(order(liveTick), order(savedTick), "live draws the monitor's event between the command and the reply, as saved history does, citing the same line")
// A cause the turn took in on its way is a phrase of the turn's one line, and its own line once that is opened.
assert.match(text(draw(liveTick)), /compute-local: pass/, "the turn's line says what the monitor printed")
setTurnFoldOpen(turnFoldKey(LIVE, liveTick.at(-1)!.id, 0), true)
assert.match(text(draw(liveTick)), /compute-local: pass PR #8 CI checks/, "and words it from what the monitor printed")
setTurnFoldOpen(turnFoldKey(LIVE, liveTick.at(-1)!.id, 0), false)
// A turn Claude ran on a notification cites the prompt line it ran on, live as saved.
const cited = entriesToMessages(reduceLiveUpdates([], [{ kind: "provider-turn", ...tick, source: { harness: "claude", record: "p1" }, at: 1 }]), { kind: "live", running: false, provider: "claude" }).messages
assert.deepEqual(cited[0]?.note?.source, { harness: "claude", record: "p1" }, "the live opener carries the line it was read from")
console.log("Markers: one quiet line each in the tool column; attention is the hue on the glyph, the words at full strength, red only for errors")

/* ------------------------------------------------------------------ */
/* setup notices                                                       */
/* ------------------------------------------------------------------ */

const setup = draw(streamed([...signIn.map(marker), go, { kind: "text", id: "a", text: "Going ahead." }]))
// A server that didn't start is said once, with its way in, in the rail and Settings › Integrations (`McpSignIns`): never in the conversation.
assert.doesNotMatch(text(setup), /MCP server/, "no MCP line in the conversation")
assert.equal(setup.match(/data-event-line/g)?.length ?? 0, 0, "three notices, none drawn")
const history = draw(saved([...signIn.map((note): ThreadEntry => ({ kind: "event", ...note })), { kind: "user", text: "Go" }, say("Going ahead.")]))
assert.doesNotMatch(text(history), /MCP server/, "nor read back from history")

// What a session said as it opened sits under the prompt it opened for, whichever side of it the harness reported it on.
const where = (exchanges: ExchangeData[]) => exchanges.map((exchange) => [exchange.prompt ? textOf(exchange.prompt.blocks) : exchange.id,
  exchange.system.map((note) => `${note.message.note?.label}@${note.after}`)])
const before = where(streamed([...signIn.map(marker), go, { kind: "text", id: "a", text: "Going ahead." }]))
const after = where(streamed([go, ...signIn.map(marker), { kind: "text", id: "a", text: "Going ahead." }]))
assert.deepEqual(before, after, "a notice before the first prompt reads as one after it does")
assert.deepEqual(before.map(([prompt]) => prompt), ["Run the suite"], "and leaves no exchange of its own above it")
const reopened = streamed([go, { kind: "text", id: "a", text: "Going ahead." }, ...signIn.map(marker), { kind: "user", text: "And QA?" }, { kind: "text", id: "b", text: "QA too." }])
assert.deepEqual(where(reopened), [["Run the suite", []], ["And QA?", signIn.map((note) => `${note.label}@0`)]],
  "a session that opens again (a fork, a reconnect) reports under the next prompt, not at the end of the answer before it")
assert.match(text(draw(reopened)), /And QA\? Y Claude Code QA too/, "the notes keep their place; the conversation draws none of them")
const midTurn = streamed([go, { kind: "text", id: "a", text: "Reading." }, marker(signIn[0]!), { kind: "text", id: "b", text: "Going ahead." }, { kind: "user", text: "And QA?" }])
assert.deepEqual(where(midTurn)[0], ["Run the suite", [`${signIn[0]!.label}@1`]], "one inside an answer keeps its place")
const unanswered = streamed([go, { kind: "text", id: "a", text: "Going ahead." }, marker(signIn[0]!)])
assert.deepEqual(where(unanswered), [["Run the suite", [`${signIn[0]!.label}@1`]]], "and one with no prompt after it yet stays where it arrived")
const notSetup = streamed([go, { kind: "text", id: "a", text: "Going ahead." }, marker({ label: "Interrupted" }), { kind: "user", text: "And QA?" }])
assert.deepEqual(where(notSetup), [["Run the suite", ["Interrupted@1"]], ["And QA?", []]], "only setup notices move")
const savedReopened = saved([{ kind: "user", text: "Run the suite" }, say("Going ahead."), ...signIn.map((note): ThreadEntry => ({ kind: "event", ...note })), { kind: "user", text: "And QA?" }, say("QA too.")])
assert.deepEqual(where(savedReopened), where(reopened), "saved history places them as live does")
console.log("Setup: notices that arrive together are one line naming what they hold, live and from history, under the prompt their session opened for")

/* ------------------------------------------------------------------ */
/* Mako's own lines, stops and errors                                  */
/* ------------------------------------------------------------------ */

const prompted = (id: string, words = continueTurnPrompt("connection-lost", "mako"), sent: number | undefined = Date.parse(at(40))): ExchangeData => ({
  id,
  prompt: { id, role: "user", requestId: id, ...sent !== undefined && { timestamp: sent }, blocks: [{ type: "text", text: words }] },
  response: [{ id: `${id}-a`, role: "assistant", timestamp: Date.parse(at(41)), blocks: [{ type: "text", text: "Picking up." }] }],
  system: [],
})
assert.match(text(draw([prompted("m", "You're on the Thread's own branch now.")], { mako: { m: { kind: "moved" } } })), /Mako moved this session onto its own branch/)
assert.match(text(draw([prompted("g", "Continue toward the goal.")], { mako: { g: { kind: "goal", step: { step: "continue", turn: 3 } } } })), /Mako continued toward the goal turn 3/)
// A wait's note, the one a move carries included, is Mako's line: never the person's prompt, with its actions.
{
  const note = "Mako: your wait \"CI on #412\" ended when this Thread moved here. If you still need it, call wait again."
  const drawn = draw([prompted("w", note)], { mako: { w: { kind: "wait", line: "Your wait \"CI on #412\" ended when this Thread moved here. If you still need it, call wait again." } } })
  assert.match(drawn, /data-turn-wait/)
  assert.doesNotMatch(drawn, /data-prompt-actions/, "no person's prompt block")
  const saved = draw([prompted("s", "Mako: the wait \"CI\" is over.\n- #412 checks: passed")])
  assert.match(saved, /data-turn-wait/, "read back from a store by its words")
  assert.doesNotMatch(saved, /data-prompt-actions/)
}

// A continuation is never a turn of its own, nor the person's words: the turn it continues goes on, as one turn,
// whether Mako sent it or the person pressed Continue turn, live with its requests or read back from a store.
const cutThenContinued = (continuation: string, extra: LiveUpdate[] = []): LiveUpdate[] => [
  { kind: "user", requestId: "cut", text: "Run the suite and fix what fails", at: Date.parse(at(30)) },
  { kind: "tool", id: "test", name: "Bash", title: "Bash", status: "completed", input: '{"command":"npm test"}', output: "Tests  2 failed | 512 passed (514)", at: Date.parse(at(31)) },
  { kind: "text", id: "a1", text: "Two footer tests fail. Fixing the stop label first." },
  ...extra,
  { kind: "user", requestId: "go-on", text: continuation, at: Date.parse(at(34)) },
  { kind: "tool", id: "retest", name: "Bash", title: "Bash", status: "completed", input: '{"command":"npm test"}', output: "Tests  514 passed (514)", at: Date.parse(at(35)) },
  { kind: "text", id: "a2", text: "Both footer tests pass now." },
]
for (const [who, words] of [["Mako", continueTurnPrompt("provider-exited", "mako")], ["the person", continueTurnPrompt("host-quit", "person")], ["no one named", legacyWords()]] as const) {
  const turn = streamed(cutThenContinued(words))
  assert.equal(turn.length, 1, `continued by ${who}: one turn`)
  assert.deepEqual(exchangeRequests(turn[0]!), ["cut", "go-on"], "both requests' work is the turn's")
  assert.equal(turnRequest(turn[0]!), "go-on", "how it ended is the continuation's")
  assert.equal(promptLabel(turn[0]!), "Run the suite and fix what fails", "the navigator names the person's words")
  const drawn = draw(turn)
  assert.doesNotMatch(drawn, /Continue where you left off|data-turn-continued|continued the turn|restarted/, `continued by ${who}: nothing where the continuation was sent`)
  assert.equal(drawn.match(/aria-label="Copy question"/g)?.length, 1, "one prompt, the person's")
  assert.match(text(drawn), /Worked for 2m ran 2 commands/, "one fold over both parts, timed without the wait before it went on")
  assert.match(text(drawn), /Both footer tests pass now\./)
}
// The provider's own stop marker where the turn went on said only that the part before it was cut short.
const markedCut = draw(streamed(cutThenContinued(continueTurnPrompt("provider-exited", "mako"), [marker({ label: "Interrupted" })])))
assert.doesNotMatch(text(markedCut), /Interrupted/, "the turn went on: its earlier part's stop is not said")
// Read back from a store, with no request to say whose: still one turn.
const savedTurn = saved([
  { kind: "user", at: at(30), text: "Run the suite and fix what fails" }, say("Two footer tests fail."),
  { kind: "user", at: at(34), text: continueTurnPrompt("connection-lost", "person") }, say("Both footer tests pass now."),
], "cursor")
assert.equal(savedTurn.length, 1, "saved: one turn")
// The history viewer's own builder draws it the same.
const viewedContinued = viewed([
  { kind: "user", at: at(30), text: "Run the suite and fix what fails" }, say("Two footer tests fail."),
  { kind: "user", at: at(34), text: continueTurnPrompt("provider-exited", "mako") }, say("Both footer tests pass now."),
])
assert.equal(viewedContinued.length, 1, "viewed: one turn")
assert.doesNotMatch(draw(viewedContinued), /Continue where you left off|data-turn-continued/)
assert.doesNotMatch(draw(savedTurn), /Continue where you left off|data-turn-continued/)
// A continuation whose turn is on an earlier page goes on in the exchange that stands in for it: no prompt, no bubble.
const leading = saved([{ kind: "user", at: at(34), text: continueTurnPrompt("provider-exited", "mako") }, say("Picking up.")], "cursor")
assert.deepEqual(leading.map((exchange) => [exchange.id, exchange.prompt === undefined]), [["lead", true]])
assert.doesNotMatch(draw(leading), /Continue where you left off|Copy question|data-turn-continued/)
// A step a lost machine undid changed the person's files: where it was picked up again stays said, folded or not.
const machine = draw(streamed(cutThenContinued(continueTurnPrompt("machine-lost", "mako"))))
assert.match(text(machine), /The last step was interrupted; Claude Code picked it up again/)
assert.doesNotMatch(machine, /Continue where you left off/, "its words are Mako's, not shown")
// With Diagnostics' originals on, the seam says why and who, and opens onto the exact words.
setPref("showOriginals", true)
const diagnosed = streamed(cutThenContinued(continueTurnPrompt("provider-exited", "mako")))
setTurnFoldOpen(turnFoldKey(LIVE, diagnosed[0]!.id, 0), true)
const debug = draw(diagnosed)
assert.match(debug, /data-turn-continued="provider-exited" data-continued-by="mako"/)
assert.match(text(debug), /Mako restarted Claude Code and continued the turn \d{1,2}:34 [AP]M/)
assert.match(debug, /<button[^>]*data-event-line[^>]*>[^]*Mako restarted Claude Code/, "the exact words open under its line, one switch away")
const personDebug = streamed(cutThenContinued(continueTurnPrompt("host-quit", "person")))
setTurnFoldOpen(turnFoldKey(LIVE, personDebug[0]!.id, 0), true)
assert.match(draw(personDebug), /data-continued-by="person"/)
assert.match(text(draw(personDebug)), /You continued the turn after Mako closed/)
setPref("showOriginals", false)
setTurnFoldOpen(turnFoldKey(LIVE, diagnosed[0]!.id, 0), false)
setTurnFoldOpen(turnFoldKey(LIVE, personDebug[0]!.id, 0), false)

// Who sent a continuation is in its words, so a saved one says who, as live does; one saved before the words said so claims no one.
for (const reason of ["connection-lost", "provider-exited", "signed-out", "host-quit", "not-saved", "goal-budget"] as const)
  for (const sender of ["mako", "person"] as const)
    assert.deepEqual(savedContinuation(continueTurnPrompt(reason, sender)), { reason, sender }, `${reason} by ${sender} reads back`)
assert.deepEqual(savedContinuation(`  ${continueTurnPrompt("signed-out", "mako")}\n`), { reason: "signed-out", sender: "mako" })
const legacy = continueTurnPrompt("connection-lost", "mako").replace(/ Mako sent this on its own;.*$/, "")
assert.deepEqual(savedContinuation(legacy), { reason: "connection-lost" }, "an older build's words name no sender")
// A failed turn's continuation names no cause (a limit, a 5xx or a model that stopped answering goes with the same
// words), and those that said the connection dropped, which saved conversations hold, still read back as Mako's.
assert.doesNotMatch(continueTurnPrompt("connection-lost", "mako"), /connection/i, "it doesn't tell the agent its connection dropped")
const dropped = "Continue where you left off. Your connection dropped before you finished the previous turn, and its last steps may not have been saved. Check the result of any command or edit you were in the middle of before repeating it."
assert.deepEqual(savedContinuation(`${dropped} Mako sent this on its own; nobody has asked for anything new.`), { reason: "connection-lost", sender: "mako" }, "an earlier build's words read back")
assert.deepEqual(savedContinuation(dropped), { reason: "connection-lost" })
assert.equal(savedContinuation(`${continueTurnPrompt("connection-lost", "person")} Also fix the footer.`), undefined, "an edited continuation is the person's own message")
assert.equal(savedContinuation("Continue where you left off."), undefined)
// What Mako's exit or a handoff stopped is named between the two, in words that still read back.
const stoppedWords = continueTurnPrompt("host-quit", "mako", ["npm run dev", "tail -f build.log"])
assert.match(stoppedWords, /Mako's exit stopped what you had left running in the background: `npm run dev`; `tail -f build.log`\. Start again whatever of it you still need\./)
assert.match(continueTurnPrompt("handed-off", "person", ["npm test"]), /The handoff stopped what you had left running in the background: `npm test`\./)
for (const [reason, words] of [["host-quit", stoppedWords], ["handed-off", continueTurnPrompt("handed-off", "mako", ["npm test"])], ["host-quit", continueTurnPrompt("host-quit", "person", ["npm run dev"])]] as const)
  assert.equal(savedContinuation(words)?.reason, reason, `a continuation naming stopped work reads back: ${words}`)

// A handoff's turn goes on where it ran next: in the cloud, a move, drawn as one where moves are watched (the phone);
// on the Mac, its move refused, the turn reads as one run, live and saved alike.
const stayedWords = continueTurnPrompt("handed-off", "mako", ["npm test"], { stayed: true })
assert.match(stayedWords, /it stayed on this one instead/, "the agent is told it didn't move")
assert.deepEqual(savedContinuation(stayedWords), { reason: "handed-off", stayed: true, sender: "mako" })
assert.deepEqual(savedContinuation(continueTurnPrompt("handed-off", "mako")), { reason: "handed-off", sender: "mako" })
const handedTurn = (words: string) => saved([{ kind: "user", at: at(50), text: "Run the suite" }, say("Running."), { kind: "user", at: at(51), text: words }, say("Done.")])
const watched = (exchanges: ExchangeData[]) =>
  renderToStaticMarkup(
    <MoveDividersContext value>
      <TranscriptSourceContext value={{ liveId: LIVE }}>
        {exchanges.map((exchange) => (
          <Exchange key={exchange.id} exchange={exchange} />
        ))}
      </TranscriptSourceContext>
    </MoveDividersContext>
  )
assert.match(watched(handedTurn(continueTurnPrompt("handed-off", "mako"))), /data-moved-divider/, "moved: the line across the turn")
assert.doesNotMatch(watched(handedTurn(stayedWords)), /data-moved-divider|Moved to the cloud/, "refused, it stayed: no line says it moved")
assert.match(watched(streamed([{ kind: "user", text: "Run the suite" }, { kind: "user", text: continueTurnPrompt("handed-off", "mako") }])), /data-moved-divider/, "live draws it as saved does")
assert.doesNotMatch(watched(streamed([{ kind: "user", text: "Run the suite" }, { kind: "user", text: stayedWords }])), /data-moved-divider/)

// Read back from a store, Mako's goal loop is known by its own words, whole.
const goalSaved = draw(saved([{ kind: "user", at: at(43), text: goalContinuePrompt("Ship the event lines") }, say("Next step.")]))
assert.match(goalSaved, /data-goal-step="continue"/)
assert.doesNotMatch(goalSaved, /Copy question|&lt;objective&gt;/, "Mako's instructions are not drawn as the user's words")
assert.match(draw(saved([{ kind: "user", text: goalStartPrompt("Ship the event lines") }, say("Starting.")])), /data-goal-step="set"/)
assert.match(draw(saved([{ kind: "user", text: `${goalContinuePrompt("Ship the event lines")}\nAlso fix the footer.` }, say("Ok.")])), /Copy question/, "an edited goal prompt is the user's")

// A live prompt carries the moment the host sent it, so it shows its time as a saved one does.
const sentLive = streamed([{ kind: "user", text: "Refactor the store", requestId: "r1", at: Date.parse(at(44)) }, { kind: "text", id: "t", text: "Picking up." }], "cursor")
assert.equal(sentLive[0]!.prompt?.timestamp, Date.parse(at(44)))
assert.match(text(draw(sentLive)), /Refactor the store Y \d{1,2}:44 [AP]M/)

const yours = draw([prompted("s", "Refactor the store")], { stops: { s: { reason: "stopped", continuable: false, automatic: false } } })
assert.match(yours, /data-turn-stopped="stopped"[^>]*>[^]*?lucide-circle-stop/)
assert.doesNotMatch(yours, /text-caution/, "your own Stop is not an alarm")
// A continuation handed to the transcript as a turn's prompt is still never the person's words.
const handed = draw([prompted("n", continueTurnPrompt("not-saved", "person"))])
assert.doesNotMatch(handed, /Continue where you left off|Copy question|data-turn-continued/)
assert.match(text(handed), /Picking up\./)
setPref("showOriginals", true)
assert.match(text(draw([prompted("n", continueTurnPrompt("not-saved", "person"))])), /You continued the turn Mako stopped when it couldn't save/, "with originals on, it says why and who")
setPref("showOriginals", false)
const quit = draw([prompted("q", "Refactor the store")], { stops: { q: { reason: "host-quit", continuable: true, automatic: false } } })
assert.match(quit, /data-turn-stopped="host-quit"[^>]*>[^]*?lucide-triangle-alert[^"]*text-caution/)
assert.match(quit, /Continue turn/)

const nativeError = "Request failed: 529 Overloaded\nTry again in a moment."
const errored = draw([{ id: "e", prompt: { id: "e", role: "user", blocks: [{ type: "text", text: "Summarize" }] },
  response: [{ id: "e-a", role: "assistant", blocks: [{ type: "text", text: "Reading." }], error: nativeError, failure: providerTextEvidence(nativeError).kind }], system: [] }])
assert.match(errored, /role="alert" data-event-error="provider-unavailable"/)
assert.match(text(errored), /Cursor.s service failed on its side/, "the native boundary's service verdict survives exchange splitting and rendering")
const unmarkedLimit = draw([{ id: "host-error", prompt: { id: "host-error", role: "user", blocks: [{ type: "text", text: "Summarize" }] },
  response: [{ id: "host-answer", role: "assistant", blocks: [], error: "You have hit your usage limit." }], system: [] }])
assert.match(unmarkedLimit, /data-event-error="unknown"/, "a renderer never promotes unmarked message prose to a quota")
const unnamed = draw([{ id: "u", prompt: { id: "u", role: "user", blocks: [{ type: "text", text: "Summarize" }] },
  response: [{ id: "u-a", role: "assistant", blocks: [{ type: "text", text: "Reading." }], error: "Tool schema mismatch in step 4\nat validate (schema.ts:12)" }], system: [] }])
assert.match(text(unnamed), /did not finish this turn\s*Details/, "a failure no rule knows is named, not shown as the provider's raw line")
assert.doesNotMatch(text(unnamed), /Tool schema mismatch/, "the provider's own words wait behind Details, closed")
assert.doesNotMatch(errored, /rounded-lg border border-negative/, "no tinted card")
// A typed live failure keeps main's one-row treatment: neither the native event nor the cut footer repeats it.
{
  const request: LiveRequest = { id: "one-typed-failure", text: "Summarize", attachments: [], status: "failed",
    error: nativeError, failure: "provider-unavailable", failureEvidence: providerTextEvidence(nativeError) }
  const exchanges = streamed([{ kind: "user", requestId: request.id, text: request.text },
    { kind: "event", label: "Turn failed", detail: nativeError, tone: "error" }], "cursor")
  const one = renderToStaticMarkup(
    <TranscriptSourceContext value={{ liveId: LIVE }}>
      <FailedRequestsContext value={new Map([[request.id, request]])}>
        {exchanges.map(exchange => <Exchange key={exchange.id} exchange={exchange}
          interrupted={{ reason: "connection-lost", continuable: true, automatic: false }} />)}
      </FailedRequestsContext>
    </TranscriptSourceContext>
  )
  assert.equal(one.match(/data-failure-row=/g)?.length, 1, "the typed live outcome has exactly one failure row")
  assert.match(one, /data-failure="provider-unavailable"/, "the native verdict reaches the one live recovery row")
  assert.match(text(one), /The provider.s service failed/)
  assert.doesNotMatch(one, /data-event="Turn failed"|data-turn-stopped/, "native marker and interruption footer do not duplicate its outcome")
  assert.doesNotMatch(text(one), /Request failed: 529 Overloaded/, "raw provider words remain behind Details")
}


const separator = draw([{ id: "x", prompt: { id: "x", role: "user", blocks: [{ type: "text", text: "Go" }] }, response: [],
  system: [{ after: 0, message: { id: "sys", role: "system", blocks: [{ type: "text", text: "Session resumed from a checkpoint" }] } }] }])
assert.match(separator, /data-system-note/)
assert.doesNotMatch(separator, /h-px flex-1 bg-hairline/, "a plain system line is the same quiet line, not a rule")
console.log("Mako's lines, stops, errors and system lines: one line where a prompt would be; Mako's and the provider's interruptions are attention, yours is not")

// Each message names the entries it was drawn from and their bytes; Original
// is offered where an entry names its record. An unread record draws nothing:
// Settings › Unread records counts it, with the record, once per kind.
{
  const path = "/sessions/rollout.jsonl"
  const entries: Entry[] = [
    { type: "user", id: "u1", text: "Read the config", record: { ranges: [[0, 40]] } },
    { type: "text", id: "a1", text: "Reading it.", record: { ranges: [[40, 90]] } },
    { type: "tool", id: "call_1", name: "exec_command", status: "completed", input: JSON.stringify({ cmd: "cat config.toml" }), output: "ok", record: { ranges: [[90, 140], [140, 190]] } },
    { type: "unread", id: "@190", kind: "response_item/telepathy", reason: "unknown", raw: { type: "telepathy", note: "```not a fence```" }, record: { ranges: [[190, 260]] } },
    { type: "text", id: "a2", text: "Done." },
  ]
  const { messages } = entriesToMessages(entries, { kind: "saved", provider: "codex", path })
  const prompt = messages.find((message) => message.role === "user")!
  assert.deepEqual(prompt.origin, { path, entries: [{ id: "u1", type: "user", record: { ranges: [[0, 40]] } }] })
  const drawn = messages.flatMap((message) => message.origin?.entries ?? [])
  assert.deepEqual(drawn.map((entry) => entry.id), ["u1", "a1", "call_1", "a2"], "every drawn entry is named by the message it is drawn in")
  assert.deepEqual(drawn.find((entry) => entry.id === "call_1"), { id: "call_1", type: "tool", label: "exec_command", record: { ranges: [[90, 140], [140, 190]] } })
  assert.equal(messages.some((message) => message.note?.label.startsWith("Unread record")), false, "an unread record is no notice: nothing the person can do follows from it")
  {
    // A stopped turn's eleven unread steps of one kind are not eleven notices, nor one.
    const steps: Entry[] = Array.from({ length: 11 }, (_, index): Entry => ({ type: "unread", id: `agy-step-${index}`, kind: "Antigravity step 132", reason: "undrawn" }))
    const drawnSteps = entriesToMessages([{ type: "user", id: "u", text: "Go" }, ...steps, { type: "provider-turn", id: "stop", reason: "Stopped" }], { kind: "saved", provider: "antigravity" }).messages
    assert.deepEqual(drawnSteps.filter((message) => message.note?.label.startsWith("Unread record")), [], "no unread notice under a stopped turn")
  }
  assert.equal(entriesToMessages(entries, { kind: "saved", provider: "codex" }).messages.some((message) => message.origin), false, "a source without a path names nothing")

  const before = draw(toExchanges(messages))
  assert.doesNotMatch(before, /data-show-original/, "a window without a host can't read originals, so it doesn't offer them")
  // SAFETY: the server render reads only `window.mako`'s presence; this fixture sets and deletes just that.
  const host = globalThis as { window?: unknown }
  host.window = { mako: {} }
  try {
    assert.doesNotMatch(draw(toExchanges(messages)), /data-show-original/, "a debugging aid: nothing offers Original until Settings › Diagnostics turns it on")
    setPref("showOriginals", true)
    // The record is a step of a settled turn, so it is drawn inside the turn's fold: opened, as a reader would.
    setTurnFoldOpen(turnFoldKey(LIVE, "native-user-u1", 0), true)
    const html = draw(toExchanges(messages))
    assert.equal(html.match(/data-show-original/g)?.length, 2, "the prompt's and the answer's footers offer Original")
    assert.doesNotMatch(html, /Unread record/, "the unread record draws no line")
    // SAFETY: dropping `record` leaves each entry valid, as `record` is optional on every entry type.
    const unrecorded = draw(toExchanges(entriesToMessages(entries.map(({ record: _record, ...entry }) => entry as Entry), { kind: "saved", provider: "codex", path }).messages))
    assert.doesNotMatch(unrecorded, /data-show-original/, "entries that name no record (Mako's older copies) offer nothing to open")
  } finally {
    delete host.window
  }
  console.log("Originals: each message names its entries and their bytes; Original only where a record is named; unread records draw nothing")

  // A live conversation's entries name the stream frames they came from, by their address in its view.
  const frames: RecordRef = { file: "mako-streams:codex/rollout.jsonl", ranges: [[0, 120]] }
  const blocks: Entry[] = [
    { type: "user", requestId: "r1", text: "Read the config", stream: frames },
    { type: "text", text: "Reading it.", stream: { ...frames, ranges: [[120, 300]] } },
  ]
  const streamedLive = entriesToMessages(blocks, { kind: "live", running: false, provider: "codex", cursor: { start: 0, turn: 0, plan: [], offset: 4, token: "view" } }).messages
  assert.deepEqual(streamedLive.map((message) => message.origin), [
    { entries: [{ type: "user", stream: frames, at: { kind: "live", index: 4 } }] },
    { entries: [{ type: "text", stream: { ...frames, ranges: [[120, 300]] }, at: { kind: "live", index: 5 } }] },
  ], "a live block names its frames at its place in the conversation")
  assert.equal(entriesToMessages(blocks, { kind: "live", running: false, provider: "codex" }).messages.some((message) => message.origin), false, "outside a view, a live block has no address to read it by")
  const mergedBase = entriesToMessages([{ ...entries[0]!, stream: frames }], { kind: "saved", provider: "codex", path, token: "view" }).messages
  assert.deepEqual(mergedBase[0]!.origin, { path, entries: [{ id: "u1", type: "user", record: { ranges: [[0, 40]] }, stream: frames, at: { kind: "base", id: "u1" } }] }, "a merged entry names its record and its frames")
  host.window = { mako: {} }
  try {
    assert.equal(draw(toExchanges(streamedLive)).match(/data-show-original/g)?.length, 2, "a live prompt and answer offer what they streamed")
  } finally {
    delete host.window
  }
  console.log("Live originals: live blocks and merged entries name their stream frames by their address in the view, and offer them")
}


// A stopped turn says so once: native history can place the provider's own "Interrupted" marker above the reply, and
// the turn's footer already says Stopped, so the marker isn't drawn again.
{
  const path = "/Users/me/.codex/sessions/stopped.jsonl"
  const entries: Entry[] = [
    { type: "user", id: "u1", text: "Run sleep 120 in the foreground and tell me the output." },
    { type: "event", id: "e1", label: "Interrupted" },
    { type: "text", id: "a1", text: "I will run the command in the foreground and report its output when it finishes." },
    { type: "tool", id: "t1", name: "exec", input: '{"command":"sleep 120"}', status: "canceled" },
  ]
  const [turn, ...rest] = toExchanges(entriesToMessages(entries, { kind: "saved", provider: "codex", path }).messages)
  assert.equal(rest.length, 0, "one turn")
  assert.equal(exchangeInterrupted(turn!), true, "the provider's marker says the turn stopped")
  const html = renderToStaticMarkup(
    <TranscriptSourceContext value={{ threadPath: path }}>
      <Exchange exchange={turn!} interrupted={exchangeInterrupted(turn!)} />
    </TranscriptSourceContext>
  )
  assert.equal(text(/<span data-turn-stopped="stopped"[^>]*>(.*?)<\/span><\/span>/.exec(html)?.[1] ?? "").trim(), "Stopped", "the footer says the turn stopped")
  assert.equal(text(html).match(/\bInterrupted\b/g)?.length ?? 0, 0, "the provider marker does not repeat the footer")
  const goneOn = toExchanges(entriesToMessages([...entries, { type: "user", id: "u2", text: "Go on" }, { type: "text", id: "a2", text: "Done." }], { kind: "saved", provider: "codex", path }).messages)
  assert.equal(exchangeInterrupted(goneOn.at(-1)!), false, "a turn after it isn't stopped")
  console.log("Stopped turn: the footer says Stopped and the provider's marker isn't drawn twice")
}

// A switch to another harness: the person's words keep their own bubble, and one quiet line above them says where the
// conversation came from and how much of it went. No message of Mako's stands in the transcript; the line's action
// opens the transcript the agent was given.
{
  const first = "Find out why the session rail re-renders on every token"
  const asked = "Now review what you found"
  const requests: LiveRequest[] = [
    { id: "r1", text: first, attachments: [], status: "completed" },
    {
      id: "r2", text: asked, attachments: [], status: "completed",
      context: [{ file: "/mock/transcripts/switched/transcript.md", digest: "fixture", sourceRevision: 3, fromBlock: 0, toBlock: 2, includesBase: true, losses: [], turns: 1, from: ["claude"] }],
    },
  ]
  const carried = carriedHistories(requests)
  assert.deepEqual([...carried.keys()], ["r2"], "only the switched prompt carried history: no line before a switch")
  const { exchanges } = projectLive({
    session: { status: "ready", harness: "codex" },
    requests,
    base: null,
    blocks: [
      { type: "user", requestId: "r1", text: first },
      { type: "text", text: "The rail selected the entire store object, so every token re-rendered it." },
      { type: "user", requestId: "r2", text: asked },
      { type: "text", text: "Reviewed: the selector is the fix." },
    ],
  })
  const html = renderToStaticMarkup(
    <TranscriptSourceContext value={{ liveId: LIVE }}>
      {exchanges.map((exchange) => <Exchange key={exchange.id} exchange={exchange} carried={carried.get(exchange.prompt?.requestId ?? "")} />)}
    </TranscriptSourceContext>
  )
  const said = text(html)
  assert.equal(html.match(/data-carried-history=""/g)?.length, 1, "once")
  assert.match(said, /Continued from Claude Code 1 turn\b/, "it names where the conversation came from, and how much of it went")
  assert.ok(said.indexOf(first) < said.indexOf("Continued from") && said.indexOf("Continued from") < said.lastIndexOf(asked), "between the first turn and the person's words")
  const last = renderToStaticMarkup(<TranscriptSourceContext value={{ liveId: LIVE }}><Exchange exchange={exchanges.at(-1)!} carried={carried.get("r2")} /></TranscriptSourceContext>)
  assert.ok(text(last).includes(asked), "the person's words are their own")
  assert.doesNotMatch(said, /Read the conversation|transcript\.md/, "no handoff text stands in the transcript")
  assert.match(html, /data-open-transcript=""[^>]*title="The transcript the agent was given"/, "the line's action opens the transcript the agent was given")
  console.log("Carried history: one quiet line above the switched prompt names where the conversation came from and how much, and opens the transcript the agent got")
}

// A fork's view: the parent's turns are its history, its own first prompt and answer under them, and what its own
// session said as it opened (MCP servers that failed) draws no line: those are the rail's and Settings › Integrations'.
{
  const first = "The rail selected the entire store object"
  const asked = "And what about the status bar?"
  const forked = "Finished: And what about the status bar?"
  const { exchanges } = projectLive({
    session: { status: "ready", harness: "claude" },
    requests: [{ id: "f1", text: asked, attachments: [], status: "completed" }],
    base: {
      ref: { harness: "claude", nativeId: "parent", path: "/Users/me/.claude/projects/flage/parent.jsonl" }, start: 0, total: 2, hasEarlier: false,
      entries: [{ type: "user", id: "p1", text: "Find out why the session rail re-renders on every token" }, { type: "text", id: "p2", text: `${first}, so every token re-rendered it.` }],
    },
    blocks: [
      ...["paper", "wisprflow"].map((server): Entry => ({ type: "event", ...mcpServerFailedEvent(server, "could not connect") })),
      { type: "user", requestId: "f1", text: asked },
      { type: "text", text: forked },
    ],
  })
  const html = renderToStaticMarkup(
    <TranscriptSourceContext value={{ liveId: LIVE }}>
      {exchanges.map((exchange) => <Exchange key={exchange.id} exchange={exchange} />)}
    </TranscriptSourceContext>
  )
  const said = text(html)
  const [history, prompt, reply] = [said.indexOf(first), said.indexOf(asked), said.indexOf(forked)]
  assert.ok(history >= 0 && history < prompt, `the fork shows its parent's turns above its own: ${JSON.stringify({ history, prompt, reply })}`)
  assert.ok(prompt < reply, "its answer under its prompt")
  assert.ok(!said.includes("MCP server"), "no MCP line in the conversation")
  assert.doesNotMatch(html, /data-event-line/, "and nothing else draws a note")
  console.log("Fork opening: the parent's turns above the fork's first prompt, and none of its session's MCP setup notices")
}

// "Original" on a live conversation: an answer still streaming shows the stream lines it came from and says the record
// hasn't written it yet; an answer whose record has landed shows the record's bytes and the stream lines beside them.
{
  /** A reading `use` takes as read already, as the dialog's is once the host has answered. */
  const read = (reading: OriginalReading): Promise<OriginalReading> => Object.assign(Promise.resolve(reading), { status: "fulfilled", value: reading })
  const first = "The rail selected the entire store object"
  const second = "Finished: Then look at the status bar"
  const record = "/Users/me/.codex/sessions/mock-rollout.jsonl"
  const streams = "/Users/me/.mako/records/streams/codex/mock-rollout.jsonl"
  const frames = (from: number, to: number): RecordRef => ({ file: "mako-streams:codex/mock-rollout.jsonl", ranges: [[from, to]] })
  const line = (words: string) => JSON.stringify({ method: "item/agentMessage/delta", params: { delta: words } })
  const range = (file: string, from: number, words: string) => ({ kind: "range" as const, file, from, to: from + line(words).length, text: line(words) })
  const base = entriesToMessages([{ type: "text", id: "m1", text: first, record: { ranges: [[0, 180]] }, stream: frames(0, 120) }], { kind: "saved", provider: "codex", path: record, token: "view" }).messages
  const live = entriesToMessages([{ type: "text", text: second, stream: frames(120, 260) }], { kind: "live", running: true, provider: "codex", cursor: { start: 0, turn: 0, plan: [], offset: 4, token: "view" } }).messages
  const body = (entry: (typeof recordedLive)[number], reading: OriginalReading) => renderToStaticMarkup(<OriginalBody reading={read(reading)} recorded={entry} />)
  const side = (html: string, name: string) => text(new RegExp(`<section data-original-side="${name}"[^]*?</section>`).exec(html)?.[0] ?? "")

  const recordedLive = recorded(live.map((message) => message.origin), LIVE)
  assert.equal(recordedLive.length, 1, "the live answer offers its original")
  assert.deepEqual(recordedLive[0], { live: LIVE, entry: { type: "text", stream: frames(120, 260), at: { kind: "live", index: 4 } } })
  const streaming = body(recordedLive[0]!, { state: "read", original: { kept: false, parts: [], stream: [range(streams, 120, second)] } })
  assert.match(side(streaming, "record"), /In the session's record Not in the record yet: the harness hasn't written this turn\./)
  const streamed = side(streaming, "stream")
  assert.match(streamed, /As it streamed/)
  assert.match(streamed, /~\/\.mako\/records\/streams\/\w+\/ mock-/, "the stream side names its file")
  assert.ok(streamed.includes(second), "the stream side holds the line the answer came from")

  const recordedBase = recorded(base.map((message) => message.origin), LIVE)
  assert.equal(recordedBase.length, 1, "the landed answer offers its original")
  const landed = body(recordedBase[0]!, { state: "read", original: { kept: false, parts: [{ ...range(record, 0, first), to: 180 }], stream: [range(streams, 0, first)] } })
  const recordSide = side(landed, "record")
  assert.match(recordSide, /In the session's record/)
  assert.match(recordSide, /bytes 0–180/, "the record side shows the record's bytes")
  assert.ok(recordSide.includes(first), "the record side holds the record's line")
  assert.doesNotMatch(recordSide, /Not in the record yet/)
  assert.ok(side(landed, "stream").includes(first), "the stream side still holds what streamed")
  assert.equal(homeRelative(recordFile(recordedBase[0]!)!), "~/.codex/sessions/mock-rollout.jsonl", "the header names the record file")
  assert.equal(recordFile(recordedLive[0]!), undefined, "a live answer has no record file to name yet")
  console.log("Stream originals: a streaming answer shows its stream lines and no record yet; a landed one shows both")
}


function legacyWords(): string {
  return continueTurnPrompt("connection-lost", "mako").replace(/ Mako sent this on its own;.*$/, "")
}

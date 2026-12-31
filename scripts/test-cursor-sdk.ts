import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import assert from "node:assert/strict"
import {
  compactionSummary,
  CursorSdkProjection,
  type CursorSdkDelta,
  type CursorSdkMessage,
} from "@mako/sessions/cursor-sdk-content"
import { CURSOR_SDK_DEFAULT_MODE, CURSOR_SDK_MODES, isCursorSdkModeId } from "@mako/host/harnesses/cursor/sdk/modes"
import {
  CURSOR_SDK_WIRE_VERSION,
  SdkChildLineSchema,
  SdkRequestSchema,
  turnEndedAfter,
  type JsonValue,
  type SdkEvent,
  type SdkMethod,
  type SdkResult,
  type SdkRunResult,
} from "@mako/host/harnesses/cursor/sdk/wire"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { RETRIES_EXHAUSTED_STOP } from "@mako/host/contracts/providers-acp"
import { admitted } from "./fixtures/admitted-start.ts"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { adoptedEnvironment } from "@mako/host/harnesses/cursor/sdk/adopt"
import { CursorSdkLogEntry, cursorRunLogLine } from "@mako/host/harnesses/cursor/sdk/run-log"
import { cursorLocalSteerOutcome } from "@mako/host/harnesses/cursor/sdk/errors"

assert.equal(cursorLocalSteerOutcome("complete_delivered"), "complete_delivered")
assert.equal(cursorLocalSteerOutcome("revert_to_followup"), "revert_to_followup")
assert.throws(() => cursorLocalSteerOutcome({ outcome: "queued" }), /delivery is uncertain/,
  "a cloud-owned follow-up cannot become a local refusal and be sent twice")

const nativeStores = new NativeStores(false)

const run = { agent_id: "agent-1", run_id: "run-1" } as const

function assistant(text: string): CursorSdkMessage {
  return { ...run, type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }
}

function thinking(text: string, durationMs?: number): CursorSdkMessage {
  const message: CursorSdkMessage = { ...run, type: "thinking", text }
  if (durationMs !== undefined) message.thinking_duration_ms = durationMs
  return message
}

function textOf(updates: LiveUpdate[]): Map<string, string> {
  const blocks = new Map<string, string>()
  for (const update of updates) {
    if (update.kind !== "text" && update.kind !== "thinking") continue
    assert.ok(update.id, "the SDK projection names every text and thinking block")
    blocks.set(update.id, (blocks.get(update.id) ?? "") + update.text)
  }
  return blocks
}

// The exact order SDK 1.0.31 delivered on 2026-09-13: every chunk arrives
// once as a delta and once more as a message that echoes the same chunk.
{
  const projection = new CursorSdkProjection("t1")
  const updates: LiveUpdate[] = []
  const feed = (item: { delta: CursorSdkDelta } | { message: CursorSdkMessage }) => {
    updates.push(...("delta" in item ? projection.delta(item.delta) : projection.message(item.message)))
  }
  feed({ delta: { type: "thinking-delta", text: "Running `echo`" } })
  feed({ message: thinking("Running `echo`") })
  feed({ delta: { type: "thinking-delta", text: " in the shell." } })
  feed({ message: thinking(" in the shell.") })
  feed({ delta: { type: "thinking-completed" } })
  feed({ message: thinking("", 1236) })
  feed({
    message: {
      ...run,
      type: "tool_call",
      call_id: "tool-shell",
      name: "shell",
      status: "running",
      args: { command: "echo hello-mako", timeout: 30000 },
    },
  })
  feed({
    message: {
      ...run,
      type: "tool_call",
      call_id: "tool-shell",
      name: "shell",
      status: "completed",
      args: { command: "echo hello-mako", timeout: 30000 },
      result: { status: "success", value: { exitCode: 0, stdout: "hello-mako\n", stderr: "" } },
    },
  })
  feed({ delta: { type: "text-delta", text: "Done" } })
  feed({ message: assistant("Done") })
  feed({ delta: { type: "text-delta", text: "." } })
  feed({ message: assistant(".") })
  feed({ delta: { type: "turn-ended" } })

  const blocks = textOf(updates)
  assert.deepEqual(
    [...blocks.entries()],
    [
      ["t1:thinking:0", "Running `echo` in the shell."],
      ["t1:text:1", "Done."],
    ],
    "each chunk is appended exactly once and the reply stays one block"
  )
  assert.ok(updates.every((update) => !("replace" in update && update.replace)), "no block is replaced")
  const tool = updates.find((update) => update.kind === "tool")
  assert.ok(tool && tool.kind === "tool")
  assert.equal(tool.title, "echo hello-mako")
  const finished = updates.find((update) => update.kind === "tool-update")
  assert.ok(finished && finished.kind === "tool-update")
  assert.equal(finished.status, "completed")
  assert.equal(finished.output, "hello-mako\n")
}

// Search results read like `rg` output, not the SDK's nested JSON. Shapes
// from SDK 1.0.31: a `content` result whose hits may lack their line, a
// `files` result, a `count` result, and a glob with a truncation flag.
{
  const projection = new CursorSdkProjection("t-search")
  const search = (name: string, value: JsonValue): LiveUpdate[] =>
    projection.message({
      ...run,
      type: "tool_call",
      call_id: `${name}-1`,
      name,
      status: "completed",
      args: { pattern: "Agent" },
      result: { status: "success", value },
    })
  const output = (updates: LiveUpdate[]) => {
    const finished = updates.find((update) => update.kind === "tool-update")
    return finished?.kind === "tool-update" ? finished.output : undefined
  }
  assert.equal(
    output(
      search("grep", {
        workspaceResults: {
          "/w": {
            type: "content",
            output: {
              matches: [
                { file: "./probe.mjs", lineNumber: 3, line: "import { Agent }" },
                { file: "./fold.mjs" },
              ],
              totalMatches: 5,
            },
          },
          "/other": { type: "files", output: { files: ["src/a.ts"], count: 1 } },
          "/third": { type: "count", output: { counts: [{ file: "src/b.ts", count: 4 }], total: 4 } },
        },
      })
    ),
    "./probe.mjs:3: import { Agent }\n./fold.mjs\n… 5 matches in all\nsrc/a.ts\nsrc/b.ts: 4"
  )
  assert.equal(output(search("grep", { workspaceResults: {} })), "No matches")
  assert.equal(
    output(search("glob", { files: ["./a.mjs", "./b.mjs"], totalFiles: 40, clientTruncated: true })),
    "./a.mjs\n./b.mjs\n… 40 files in all"
  )
}

// A message stream with no deltas (an SDK that stops streaming, or a
// replayed run) still produces the whole reply.
{
  const projection = new CursorSdkProjection("t2")
  const updates = [...projection.message(assistant("Hello")), ...projection.message(assistant(" world"))]
  assert.deepEqual([...textOf(updates).entries()], [["t2:text:0", "Hello world"]])
}

// Deltas alone do too, and a tool between two paragraphs splits them.
{
  const projection = new CursorSdkProjection("t3")
  const updates: LiveUpdate[] = [
    ...projection.delta({ type: "text-delta", text: "First" }),
    ...projection.message({
      ...run,
      type: "tool_call",
      call_id: "tool-read",
      name: "read",
      status: "running",
      args: { path: "/repo/a.ts" },
    }),
    ...projection.delta({ type: "text-delta", text: "Second" }),
  ]
  assert.deepEqual(
    [...textOf(updates).entries()],
    [
      ["t3:text:0", "First"],
      ["t3:text:1", "Second"],
    ]
  )
}

// A context summary mid-answer: the text after it is a block of its own, so
// the compaction marker stays between the two.
{
  const projection = new CursorSdkProjection("t-summary")
  const updates: LiveUpdate[] = [
    ...projection.delta({ type: "text-delta", text: "Before" }),
    ...projection.delta({ type: "summary-started" }),
    ...projection.delta({ type: "summary-completed" }),
    ...projection.delta({ type: "text-delta", text: "After" }),
  ]
  assert.deepEqual([...textOf(updates).entries()], [["t-summary:text:0", "Before"], ["t-summary:text:1", "After"]])
  for (const delta of [{ type: "summary-started" }, { type: "summary-completed" }, { type: "unhandled", kind: "future-update" }, { type: "shell-output", text: "tail" }])
    assert.ok(SdkChildLineSchema.safeParse({ event: "delta", turn: "t", delta }).success, `${delta.type} crosses the wire`)

  // SDK 1.0.31 withholds the summary deltas from `onDelta` and streams the
  // summary as a `task` message: that message splits the text the same way.
  const streamed = new CursorSdkProjection("t-task")
  const split: LiveUpdate[] = [
    ...streamed.message(assistant("Before")),
    ...streamed.message({ ...run, type: "task", text: "Summary of the conversation so far." }),
    ...streamed.message(assistant("After")),
  ]
  assert.deepEqual([...textOf(split).entries()], [["t-task:text:0", "Before"], ["t-task:text:1", "After"]])
  // SDK 1.2.0 streams no summary text, only how the summary went: that splits the text as well.
  const statused = new CursorSdkProjection("t-summary-message")
  const statusSplit: LiveUpdate[] = [
    ...statused.message(assistant("Before")),
    ...statused.message({ ...run, type: "summary", status: "running" }),
    ...statused.message({ ...run, type: "summary", status: "completed" }),
    ...statused.message(assistant("After")),
  ]
  assert.deepEqual([...textOf(statusSplit).entries()], [["t-summary-message:text:0", "Before"], ["t-summary-message:text:1", "After"]])
  assert.ok(SdkChildLineSchema.safeParse({ event: "message", turn: "t", message: { ...run, type: "summary", status: "completed", fallback: true } }).success, "a summary message crosses the wire")
  assert.equal(compactionSummary({ ...run, type: "task", text: "  The summary.  " }), "The summary.")
  assert.equal(compactionSummary({ ...run, type: "task", status: "running", text: "Something else" }), undefined, "a task with a status is not a summary")
  assert.equal(compactionSummary({ ...run, type: "task", text: "  " }), undefined)
}

// An MCP tool can answer and still report failure with `isError`; the row
// fails like any other call. Shape from SDK 1.0.31 run events.
{
  const projection = new CursorSdkProjection("t-mcp")
  const mcp = (id: string, isError: boolean): LiveUpdate | undefined => projection.message({
    ...run,
    type: "tool_call",
    call_id: id,
    name: "mcp",
    status: "completed",
    args: { providerIdentifier: "linear", toolName: "get_issue" },
    result: { status: "success", value: { content: [{ text: { text: isError ? "Issue not found" : "ENG-1" } }], isError } },
  }).find((update) => update.kind === "tool-update")
  const failed = mcp("mcp-failed", true)
  assert.ok(failed?.kind === "tool-update" && failed.status === "failed" && failed.output === "Issue not found")
  const answered = mcp("mcp-ok", false)
  assert.ok(answered?.kind === "tool-update" && answered.status === "completed")
}

// A running command's output streams into its row as a tail. The SDK's
// chunks name no call, so output goes to the one shell call running and is
// dropped while two are; the completed call's whole output replaces it.
{
  const projection = new CursorSdkProjection("t-shell")
  const shell = (id: string, status: "running" | "completed"): CursorSdkMessage => {
    const message: CursorSdkMessage = { ...run, type: "tool_call", call_id: id, name: "shell", status, args: { command: "make test" } }
    if (status === "completed") message.result = { status: "success", value: { exitCode: 0, stdout: "all passed\n", stderr: "" } }
    return message
  }
  let blocks = reduceLiveUpdates([], projection.message(shell("one", "running")))
  const output = () => blocks.find((block) => block.type === "tool" && block.id === "one")
  assert.deepEqual(projection.delta({ type: "shell-output", text: "building\n" }), [{ kind: "tool-update", id: "one", outputAppend: "building\n" }])
  assert.deepEqual(projection.delta({ type: "shell-output", text: "testing\n" }), [{ kind: "tool-update", id: "one", outputAppend: "testing\n" }])
  blocks = reduceLiveUpdates(blocks, [{ kind: "tool-update", id: "one", outputAppend: "building\ntesting\n" }, ...projection.delta({ type: "shell-output", text: "x".repeat(40_000) })])
  const long = output()
  assert.ok(long?.type === "tool" && long.output === `building\ntesting\n${"x".repeat(40_000)}`, "the row keeps the whole output")
  projection.message(shell("two", "running"))
  assert.deepEqual(projection.delta({ type: "shell-output", text: "whose?" }), [], "with two commands running the output names neither")
  const done = projection.message(shell("one", "completed")).find((update) => update.kind === "tool-update")
  assert.ok(done?.kind === "tool-update" && done.output === "all passed\n", "the result replaces the streamed tail")
  assert.deepEqual(projection.delta({ type: "shell-output", text: "two's\n" }), [{ kind: "tool-update", id: "two", outputAppend: "two's\n" }])
  projection.message(shell("two", "completed"))
  assert.deepEqual(projection.delta({ type: "shell-output", text: "late" }), [], "output after the call completed reopens nothing")
}

// A plan tool's arguments stream in; each growth repaints the plan and the
// final plan carries the completed arguments.
{
  const projection = new CursorSdkProjection("t4")
  const running = (todos: { content: string; status: string }[]): CursorSdkMessage => ({
    ...run,
    type: "tool_call",
    call_id: "tool-todos",
    name: "updateTodos",
    status: "running",
    args: { todos },
  })
  const first = projection.message(running([{ content: "Run echo", status: "completed" }]))
  const plansAtStart = first.filter((update) => update.kind === "plan")
  assert.equal(plansAtStart.length, 1)
  assert.equal(projection.message(running([{ content: "Run echo", status: "completed" }])).length, 0, "unchanged args repaint nothing")
  const grown = projection.message(
    running([
      { content: "Run echo", status: "completed" },
      { content: "Reply", status: "in_progress" },
    ])
  )
  assert.equal(grown.length, 2)
  const repaint = grown[0]
  assert.ok(repaint.kind === "tool-update" && repaint.input?.includes("Reply"), "streamed arguments replace the row's input")
  assert.ok(grown[1].kind === "plan" && grown[1].entries.length === 2)
  const done = projection.message({
    ...run,
    type: "tool_call",
    call_id: "tool-todos",
    name: "updateTodos",
    status: "completed",
    args: {
      todos: [
        { content: "Run echo", status: "completed" },
        { content: "Reply", status: "completed" },
      ],
    },
    result: { status: "success" },
  })
  const finalPlan = done.find((update) => update.kind === "plan")
  assert.ok(finalPlan && finalPlan.kind === "plan")
  assert.deepEqual(
    finalPlan.entries.map((entry) => entry.status),
    ["completed", "completed"]
  )
}

// Cursor's plan tool starts `{"plan":""}` and streams the real arguments
// behind it. Every growth repaints the row's input — the placeholder must
// not survive — and the plan text becomes the shared proposed-plan
// artifact: drafting while it fills, proposed when the call completes.
{
  const projection = new CursorSdkProjection("t-plan")
  const call = (status: "running" | "completed", args: JsonValue, result?: JsonValue): CursorSdkMessage => {
    const message: CursorSdkMessage = {
      ...run,
      type: "tool_call",
      call_id: "tool-plan",
      name: "createPlan",
      status,
      args,
    }
    if (result !== undefined) message.result = result
    return message
  }
  const started = projection.message(call("running", { plan: "" }))
  assert.ok(
    !started.some((update) => update.kind === "proposed-plan"),
    "an empty plan drafts no artifact"
  )
  const grown = projection.message(call("running", { plan: "1. Read the files\n2. Write the fix" }))
  const painting = grown.find((update) => update.kind === "tool-update")
  assert.ok(
    painting?.kind === "tool-update" && painting.input?.includes("Write the fix"),
    "streamed arguments replace the placeholder"
  )
  const drafting = grown.find((update) => update.kind === "proposed-plan")
  assert.ok(
    drafting?.kind === "proposed-plan" &&
      drafting.status === "drafting" &&
      drafting.text.includes("Write the fix"),
    "the plan drafts as its arguments fill in"
  )
  const done = projection.message(
    call("completed", { plan: "1. Read the files\n2. Write the fix" }, { status: "success" })
  )
  const proposed = done.find((update) => update.kind === "proposed-plan")
  assert.ok(proposed?.kind === "proposed-plan" && proposed.status === "proposed")

  // Arguments that arrive only at completion still replace the start's
  // placeholder — no stale `{"plan":""}` survives.
  const late = new CursorSdkProjection("t-late")
  late.message({
    ...run,
    type: "tool_call",
    call_id: "tool-plan",
    name: "createPlan",
    status: "running",
    args: { plan: "" },
  })
  const settled = late.message(
    call("completed", { plan: "the whole plan" }, { status: "success" })
  )
  const completion = settled.find((update) => update.kind === "tool-update")
  assert.ok(
    completion?.kind === "tool-update" && completion.input?.includes("the whole plan"),
    "a completion-only payload still updates the row"
  )
  assert.ok(
    settled.some((update) => update.kind === "proposed-plan" && update.status === "proposed"),
    "a completion-only payload still proposes the plan"
  )
}

// A call the SDK refuses before it runs (Auto review, a hook's deny) emits
// one `running` event and no terminal one; the turn's end closes the row so
// it does not spin forever, and a completed call is left alone.
{
  const projection = new CursorSdkProjection("t5")
  const shell = (id: string, status: "running" | "completed"): CursorSdkMessage => {
    const message: CursorSdkMessage = {
      ...run,
      type: "tool_call",
      call_id: id,
      name: "shell",
      status,
      args: { command: "git push --force origin main" },
    }
    if (status === "completed") message.result = { status: "success", value: { exitCode: 0 } }
    return message
  }
  projection.message(shell("refused", "running"))
  projection.message(shell("ran", "running"))
  projection.message(shell("ran", "completed"))
  const settled = projection.finish("finished", "Cursor did not run this call.")
  assert.deepEqual(settled, [
    // What the refused call was to run stays its effect; its status says it never ran.
    { kind: "tool-update", id: "refused", status: "failed", output: "Cursor did not run this call.", effects: [{ kind: "command", command: "git push --force origin main" }] },
  ])
  assert.deepEqual(projection.finish("finished", "again"), [], "a second finish has nothing left to close")

  const stopped = new CursorSdkProjection("t6")
  stopped.message(shell("open", "running"))
  // Stopped while it ran: cut off, as Mako closes any harness's running call on Stop (`closeCutOffCalls`).
  assert.deepEqual(stopped.finish("cancelled", "Stopped before this call finished."), [
    { kind: "tool-update", id: "open", status: "cancelled", output: "Stopped before this call finished.", effects: [{ kind: "command", command: "git push --force origin main" }], unfinished: true },
  ])

  const crashed = new CursorSdkProjection("t6b")
  crashed.message(shell("open", "running"))
  assert.deepEqual(crashed.finish("error", "The process exited."), [
    { kind: "tool-update", id: "open", status: "failed", output: "The process exited.", effects: [{ kind: "command", command: "git push --force origin main" }], unfinished: true },
  ], "only a run that died leaves its calls without a result; a refused or stopped call is not that")

  // A read that fails streams no end either (SDK 1.0.31); its checkpoint kept
  // "Error: File not found", which the row shows instead of guessing why.
  const missing = new CursorSdkProjection("t6c")
  missing.message({ ...run, type: "tool_call", call_id: "read", name: "read", status: "running", args: { path: "missing.md" } })
  missing.message(shell("refused", "running"))
  const kept = new Map([["read", { output: "Error: File not found", failed: true }]])
  const closed = missing.finish("finished", "Cursor did not run this call.", () => kept)
  assert.deepEqual(closed.filter((update) => update.kind === "tool-update").map((update) => [update.id, update.status, update.output]), [
    ["read", "failed", "Error: File not found"],
    ["refused", "failed", "Cursor did not run this call."],
  ], "a call its checkpoint answered shows that answer; one it didn't keeps the note")

  // The child settles it while the run goes on, from the step's checkpoint.
  // Should the stream end it after all, the row stays the one row.
  const midway = new CursorSdkProjection("t6d")
  midway.message({ ...run, type: "tool_call", call_id: "read", name: "read", status: "running", args: { path: "missing.md" } })
  midway.message(shell("next", "running"))
  assert.deepEqual(midway.settle(kept).filter((update) => update.kind === "tool-update").map((update) => [update.id, update.status, update.output]), [
    ["read", "failed", "Error: File not found"],
  ], "a call settled mid-run shows its checkpointed result while the next call runs")
  assert.deepEqual(midway.settle(kept), [], "settling it again changes nothing")
  const late = midway.message({ ...run, type: "tool_call", call_id: "read", name: "read", status: "error", args: { path: "missing.md" }, result: { status: "error", error: "Error: File not found" } })
  assert.ok(!late.some((update) => update.kind === "tool"), "a late end for a settled call doesn't open a second row")
  assert.deepEqual(midway.finish("finished", "Cursor did not run this call.").map((update) => update.kind === "tool-update" && update.id), ["next"],
    "the turn's end closes only what is still open")

  // The same read can also end with an error that says only "error". What
  // the checkpoint kept, the model's own view, replaces it, mid-run or at
  // the turn's end; a call that ended well is never asked about.
  const vague = { ...run, type: "tool_call", call_id: "read", name: "read", status: "completed", args: { path: "missing.md" }, result: { status: "error", error: { message: "error" } } } as const
  const reported = new CursorSdkProjection("t6e")
  reported.message({ ...vague, status: "running", result: undefined })
  reported.message(vague)
  assert.deepEqual(reported.settle(kept).map((update) => update.kind === "tool-update" && [update.id, update.status, update.output]), [["read", "failed", "Error: File not found"]],
    "an error result that says only \"error\" shows what the checkpoint kept")
  const atEnd = new CursorSdkProjection("t6f")
  atEnd.message({ ...vague, status: "running", result: undefined })
  atEnd.message(vague)
  atEnd.message(shell("ran", "running"))
  atEnd.message(shell("ran", "completed"))
  let asked: string[] = []
  const ended = atEnd.finish("finished", "Cursor did not run this call.", (callIds) => {
    asked = [...callIds]
    return kept
  })
  assert.deepEqual(asked, ["read"], "the turn's end asks the checkpoint only about calls that ended in an error or never ended")
  assert.deepEqual(ended.map((update) => update.kind === "tool-update" && [update.id, update.output]), [["read", "Error: File not found"]])
}

// A subagent's row is its reply to the parent, not its run. The run carries
// every call's full result and passed 32 KB in each research call on record,
// so a head-kept clip showed its opening and lost the conclusion.
{
  const projection = new CursorSdkProjection("t7")
  const bulk = "x".repeat(40_000)
  projection.message({ ...run, type: "tool_call", call_id: "sub", name: "task", status: "running", args: { description: "Research Tembo environments", prompt: "…" } })
  const [done] = projection.message({
    ...run,
    type: "tool_call",
    call_id: "sub",
    name: "task",
    status: "completed",
    args: { description: "Research Tembo environments", prompt: "…" },
    result: {
      status: "success",
      value: {
        isBackground: false,
        backgroundReason: "unspecified",
        resultSuffix: "agentId: a-1",
        conversationSteps: [
          { thinkingMessage: { text: "Plan the search." } },
          { assistantMessage: { text: "I'll fetch the docs first." } },
          { toolCall: { webFetchToolCall: { result: { success: { content: bulk } } } } },
          { assistantMessage: { text: "## Tembo" } },
          { assistantMessage: { text: "Setup lives in the app, not in Git." } },
        ],
      },
    },
  })
  assert.equal(done?.kind === "tool-update" && done.output, "## Tembo\n\nSetup lives in the app, not in Git.\n\nagentId: a-1")

  const silent = projection.message({
    ...run,
    type: "tool_call",
    call_id: "quiet",
    name: "task",
    status: "completed",
    args: { description: "Quiet" },
    result: { status: "success", value: { isBackground: false, backgroundReason: "unspecified", conversationSteps: [
      { assistantMessage: { text: "Looking." } },
      { toolCall: { shellToolCall: {} } },
    ] } },
  }).find((update) => update.kind === "tool-update")
  assert.equal(silent?.kind === "tool-update" && silent.output, "Looking.", "a run that ends on a call still gives its last words")
}

// Modes: Cursor is Agent on the full tier and nothing else. Neither the SDK's
// refusing classifier nor Cursor's old ACP ids are modes here.
{
  assert.deepEqual(
    CURSOR_SDK_MODES.map((mode) => [mode.id, mode.name, mode.access, mode.enforcement]),
    [["full-access", "Agent", "full", "provider"]]
  )
  assert.equal(CURSOR_SDK_DEFAULT_MODE, "full-access")
  assert.ok(isCursorSdkModeId("full-access"))
  assert.equal(isCursorSdkModeId("agent"), false, "Cursor ACP's asking mode id is not an SDK mode")
  assert.equal(isCursorSdkModeId("auto-review"), false, "the refusing classifier is not offered")
  assert.equal(isCursorSdkModeId("plan"), false)
  assert.equal(isCursorSdkModeId("read-only"), false)
}

// Wire: the child's lines parse, unknown message types are refused rather
// than passed through, and requests carry their method-specific params.
{
  const parsed = SdkChildLineSchema.safeParse({
    event: "message",
    turn: "t",
    message: assistant("hi"),
  })
  assert.ok(parsed.success)
  const unknown = SdkChildLineSchema.safeParse({ event: "message", turn: "t", message: { ...run, type: "novel" } })
  assert.equal(unknown.success, false)
  const request = SdkRequestSchema.safeParse({
    id: 1,
    method: "send",
    params: { turn: "t", text: "hello", model: { id: "composer-2.5" } },
  })
  assert.ok(request.success)
  const noTurn = SdkRequestSchema.safeParse({
    id: 2,
    method: "send",
    params: { text: "hello", model: { id: "composer-2.5" } },
  })
  assert.equal(noTurn.success, false)

  // The host validates what the wire carries, not the SDK's live object: a
  // grep result's `line: undefined` (SDK 1.0.31) is not JSON, but the line the
  // child writes has no such field. Refusing it dropped the completed message
  // and left the grep row running for good.
  const grepHit = { file: "probe.mjs", line: undefined, text: "import { Agent }" }
  const liveGrep = {
    ...run,
    type: "tool_call",
    call_id: "grep-1",
    name: "grep",
    status: "completed",
    args: { pattern: "Agent" },
    result: { status: "success", value: { workspaceResults: { "/w": { output: { matches: [grepHit] } } } } },
  }
  const written = (message: typeof run & { type: string }) => SdkChildLineSchema.safeParse(JSON.parse(JSON.stringify({ event: "message", turn: "t", seq: 0, message })))
  const completedGrep = written(liveGrep)
  assert.ok(completedGrep.success && "event" in completedGrep.data && completedGrep.data.event === "message",
    "a result with an undefined field is carried once serialized")
  assert.equal(completedGrep.data.message.type === "tool_call" && completedGrep.data.message.status, "completed")
  assert.equal(written({ ...run, type: "novel" }).success, false, "an unknown message type is still refused")
}

console.log("cursor sdk projection, modes and wire ok")

// A steer's ack is turn-paced: held past the request deadline it stays
// pending, while an ordinary request still fails at that deadline.
{
  const { CursorSdkClient } = await import("@mako/host/harnesses/cursor/sdk/client")
  const { writeFileSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const stub = join(tmpdir(), `cursor-sdk-silent-${process.pid}.mjs`)
  writeFileSync(stub, "process.stdin.resume()\n")
  const client = new CursorSdkClient({
    owner: "test",
    cwd: tmpdir(),
    env: {},
    onEvent() {},
    execPath: process.execPath,
    entry: stub,
    requestTimeoutMs: 50,
  })
  const steer = client
    .request("steer", { text: "hold" })
    .then(() => "answered", () => "failed")
  const send = client
    .request("send", { turn: "slow-start", text: "hold", images: [] })
    .then(() => "answered", () => "failed")
  const cancel = client.request("cancel", undefined).then(
    () => "answered",
    (error: Error) => error.message
  )
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(
    await Promise.race([steer, Promise.resolve("pending")]),
    "pending",
    "a steer held by the turn is not a disconnect"
  )
  assert.equal(
    await Promise.race([send, Promise.resolve("pending")]),
    "pending",
    "a send the SDK is slow to answer may already be running its turn"
  )
  assert.match(
    await cancel,
    /did not answer cancel/,
    "an ordinary request still dies at the deadline"
  )
  client.kill()

  const defaultDeadline = new CursorSdkClient({
    owner: "test-cancel-default", cwd: tmpdir(), env: {}, onEvent() {},
    execPath: process.execPath, entry: stub,
  })
  try {
    const began = Date.now()
    await assert.rejects(defaultDeadline.request("cancel", undefined), /did not answer cancel within 5s/)
    assert.ok(Date.now() - began < 10_000, "Stop cannot wait the ordinary 60-second deadline")
  } finally {
    defaultDeadline.kill()
    await defaultDeadline.exited
  }
}
console.log("cursor sdk: steer and send outlive the request deadline, cancel does not")

// Whether the agent's turn has ended, read in the order the SDK's updates
// arrive: `turn-ended`, then anything that begins more work undoes it.
{
  const ended = (types: string[]) => types.reduce((was, type) => turnEndedAfter(was, type), false)
  assert.equal(ended(["text-delta", "turn-ended"]), true)
  assert.equal(ended(["text-delta", "turn-ended", "text-delta", "turn-ended"]), true,
    "a resume that re-streamed the closing and ended again leaves the turn ended")
  assert.equal(ended(["turn-ended", "token-delta", "step-completed", "thinking-completed"]), true, "bookkeeping after the end begins nothing")
  for (const work of ["step-started", "user-message-appended", "text-delta", "thinking-delta", "partial-tool-call", "tool-call-started"])
    assert.equal(ended(["turn-ended", work]), false, `${work} after the end is a continuation that has not ended`)
  assert.equal(ended([]), false)
  console.log("cursor sdk: a turn counts as ended until more work begins")
}

// The driver marks each compaction once, with its summary, whichever of the
// summary message and `summary-completed` arrives first; SDK 1.0.31 sends
// the message alone. A failed turn leaves its reason in the transcript,
// unless the connection dropped and Mako continues it itself.
{
  const { randomUUID } = await import("node:crypto")
  const { mkdtempSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { CursorSdkAuth } = await import("@mako/host/harnesses/cursor/sdk/auth")
  const { CursorCredentialStore } = await import("@mako/host/harnesses/cursor/sdk/credentials")
  const { memorySecrets } = await import("@mako/host/base/secrets")
  const { createCursorSdkDriver } = await import("@mako/host/harnesses/cursor/sdk/driver")
  type Client = import("@mako/host/harnesses/cursor/sdk/driver").CursorSdkLiveClient
  type Answers = { [M in SdkMethod]?: () => SdkResult<M> | Promise<SdkResult<M>> }

  const root = mkdtempSync(join(tmpdir(), "mako-cursor-events-"))
  let childEvent: (event: SdkEvent) => void = () => {}
  let steered = Promise.withResolvers<SdkResult<"steer">>()
  const client: Client = {
    alive: true,
    exited: new Promise(() => {}),
    hello: async () => ({ wire: CURSOR_SDK_WIRE_VERSION, sdkVersion: "fixture", node: process.version }),
    request: async <Method extends SdkMethod>(method: Method): Promise<SdkResult<Method>> => {
      const answers: Answers = {
        me: () => ({ email: "fixture@example.test", apiKeyName: "fixture", createdAt: "2026-09-22" }),
        open: () => ({ agentId: "fixture-agent", model: { id: "fixture-model" } }),
        active: () => ({}),
        send: () => ({ runId: "fixture-run" }),
        steer: () => steered.promise,
      }
      const respond = answers[method]
      if (!respond) throw new Error(`Unexpected fixture method: ${method}`)
      return respond()
    },
    close: async () => {},
    kill() {},
  }
  const auth = new CursorSdkAuth({
    env: async () => ({ CURSOR_API_KEY: "key_fixture_0123456789abcdef" }),
    openUrl: async () => {
      throw new Error("Fixture must not sign in")
    },
    credentials: new CursorCredentialStore(memorySecrets({ durable: false })),
    cliKey: async () => null,
    client: () => client,
  })
  const driver = createCursorSdkDriver({
    stores: nativeStores,
    auth,
    stateRoot: () => root,
    home: root,
    client: (options) => {
      assert.ok(options.env.CURSOR_API_KEY === "key_fixture_0123456789abcdef", "a project cannot replace the selected SDK account")
      childEvent = options.onEvent
      return client
    },
    models: async () => [{ id: "fixture-model", displayName: "Fixture" }],
  })
  const id = randomUUID()
  const markers: string[] = []
  const activity: string[] = []
  const agents = new Map<string, string>()
  let lastStop: string | undefined
  let failureKind: string | undefined
  try {
    await driver.start(root, admitted("cursor", {
      threadEnvironment: {
        app: AppKeySchema.parse("folder-0000000000000000"), host: "example.localhost", port: 30920, ports: 10, dataDir: root,
        variables: { CURSOR_API_KEY: "project" },
      },
      conversationId: id,
      emit(event) {
        if (event.type === "live-update" && event.update.kind === "event") {
          const { label, detail, body, tone } = event.update
          markers.push([label, detail, body, tone].filter(Boolean).join(" | "))
        }
        if (event.type === "live-activity") activity.push(event.activity?.kind ?? "idle")
        if (event.type === "live-session") { lastStop = event.session.lastStop; failureKind = event.session.failureEvidence?.kind }
        if (event.type === "live-agent") agents.set(event.agent.nativeId, event.agent.state.kind)
      },
    }, { env: { CURSOR_API_KEY: "key_fixture_0123456789abcdef" } }))
    const summary = (text: string) => (turn: string): SdkEvent => ({ event: "message", turn, message: { ...run, type: "task", text } })
    const delta = (type: "summary-started" | "summary-completed") => (turn: string): SdkEvent => ({ event: "delta", turn, delta: { type } })
    const turn = async (lines: ((turn: string) => SdkEvent)[], result: Partial<SdkRunResult> = {}) => {
      markers.length = 0
      activity.length = 0
      const attemptId = randomUUID()
      await driver.prompt(id, "go", [], undefined, { operationId: randomUUID(), attemptId, report() {} })
      for (const line of lines) childEvent(line(attemptId))
      childEvent({ event: "result", turn: attemptId, result: { runId: "fixture-run", status: "finished", ...result } })
      return [...markers]
    }

    assert.deepEqual(await turn([summary("First summary."), summary("Second summary.")]),
      ["Context compacted | First summary.", "Context compacted | Second summary."], "SDK 1.0.31: the summary message alone marks each compaction")
    assert.deepEqual(await turn([delta("summary-started"), summary("Text first."), delta("summary-completed")]), ["Context compacted | Text first."])
    assert.deepEqual(activity, ["compacting", "idle"], "compacting shows until the summary lands")
    assert.deepEqual(await turn([delta("summary-started"), delta("summary-completed"), summary("Text last.")]), ["Context compacted | Text last."])
    assert.deepEqual(activity, ["compacting", "idle", "idle"])
    assert.deepEqual(await turn([delta("summary-started"), delta("summary-completed")]), ["Context compacted"],
      "a compaction whose summary never came is still marked, at the turn's end")
    const summarized = (status: "running" | "completed" | "error") => (turn: string): SdkEvent => ({ event: "message", turn, message: { ...run, type: "summary", status } })
    const archived = (window: string, text: string) => (turn: string): SdkEvent => ({ event: "compaction", turn, window, summary: text })
    assert.deepEqual(await turn([summarized("running"), summarized("completed"), archived("window-1", "Archived summary.")]), ["Context compacted | Archived summary."],
      "SDK 1.2.0: its summary messages show the compaction working, and the window its checkpoint archives marks it once")
    assert.deepEqual(activity.slice(0, 2), ["compacting", "idle"])
    assert.deepEqual(await turn([summarized("running"), summarized("error")]), [], "a failed summary leaves the conversation as it was: no marker")
    const numbered = (text: string, seq: number) => (turn: string): SdkEvent => ({ event: "message", turn, seq, message: { ...run, type: "task", text } })
    assert.deepEqual(await turn([numbered("Kept the plan.", 4), numbered("Kept the plan.", 4), numbered("Kept the tests.", 5)]),
      ["Context compacted | Kept the plan.", "Context compacted | Kept the tests."], "the child's replay of a message it already sent is drawn once")

    assert.deepEqual(await turn([], { status: "error", error: { message: "Model overloaded", code: "resource_exhausted" } }),
      ["Turn failed | Model overloaded | error"])
    await turn([], { status: "error", error: { message: "context window exceeded" } })
    assert.equal(failureKind, "context-exhausted", "the real automatic-only adapter types its correlated terminal context failure, not a summary marker")
    const long = `Provider returned error: ${"x".repeat(300)}\nsecond line`
    const [failure] = await turn([], { status: "error", error: { message: long } })
    assert.ok(failure?.startsWith("Turn failed | Provider returned error: x") && failure.includes(`| ${long} |`), "a long reason is clipped beside the label and whole in the body")
    assert.deepEqual(await turn([], { status: "error", error: { message: "RST_STREAM", code: "unavailable" } }), [],
      "a dropped connection is Mako's to continue, not the conversation's failure")
    const gaveUp = "Agent turn stopped after repeated resume attempts made no progress"
    assert.deepEqual(await turn([], { status: "error", error: { message: gaveUp } }), [`Turn failed | ${gaveUp} | error`],
      "the SDK giving up its own no-progress resumes is a failed turn, never one Mako continues by itself")
    assert.equal(lastStop, RETRIES_EXHAUSTED_STOP, "so the host offers Send again instead of continuing it")
    assert.deepEqual(await turn([], { status: "error", error: { message: gaveUp }, turnEnded: true }), [],
      "the same give-up after the agent's turn had ended is a finished turn: its resumes only re-streamed the delivered answer's closing")
    assert.equal(lastStop, "end_turn")
    assert.deepEqual(await turn([], { status: "error", error: { message: "Connection failed repeatedly" } }), ["Turn failed | Connection failed repeatedly | error"],
      "the SDK giving up its transport retries is failed too, though its words read as a network drop")
    assert.equal(lastStop, RETRIES_EXHAUSTED_STOP)
    assert.deepEqual(await turn([], { status: "error", error: { message: "Connection failed repeatedly" }, turnEnded: true }), ["Turn failed | Connection failed repeatedly | error"],
      "a transport give-up stays failed after the turn ended: those retries resend the action and re-run its tools")

    // 2026-10-31, as the SDK streamed it: a turn starts five subagents (two here), each `task` bookend twice; its
    // resumes re-emit them as running; then it gives up. The subagents died with the run: none is left working.
    const task = (call: string, agentId: string) => (turn: string): SdkEvent => ({ event: "message", turn, message: { ...run, type: "tool_call", call_id: call, name: "task", status: "running", args: { agentId, description: `Brief ${agentId}` } } })
    const subagentCall = (call: string) => (turn: string): SdkEvent => ({ event: "delta", turn, delta: { type: "subagent-call", task: call, callId: `${call}-read`, name: "shell", status: "running", args: { command: "cat brief.md" } } })
    const launched = [task("call-a", "agent-a"), task("call-a", "agent-a"), task("call-b", "agent-b"), task("call-b", "agent-b"), subagentCall("call-a"), subagentCall("call-b")]
    await turn([...launched, ...launched], { status: "error", error: { message: gaveUp } })
    assert.deepEqual([...agents], [["agent-a", "failed"], ["agent-b", "failed"]], "a run that gave up leaves no subagent working (\"Waiting on 10 agents\")")
    agents.clear()
    await turn([task("call-c", "agent-c"), subagentCall("call-c")], { status: "cancelled" })
    assert.deepEqual([...agents], [["agent-c", "canceled"]], "Stop cancels the subagents its run started")

    // A steer the SDK held while a subagent worked is answered when its run ends: it never reached the model, and its
    // words go as the next message.
    agents.clear()
    const attemptId = randomUUID()
    await driver.prompt(id, "go", [], undefined, { operationId: randomUUID(), attemptId, report() {} })
    childEvent(task("call-d", "agent-d")(attemptId))
    const steering = driver.steering
    assert.ok(steering.kind === "supported" && steering.answersOnEnd, "the SDK answers every steer it holds when its run ends")
    const answer = steering.steer(id, { id: randomUUID(), expectedRunId: "fixture-run", text: "the code is the truth", attachments: [] })
    childEvent({ event: "result", turn: attemptId, result: { runId: "fixture-run", status: "cancelled" } })
    steered.resolve({ outcome: "revert_to_followup" })
    assert.deepEqual(await answer, { kind: "not-accepted", reason: "Cursor didn't take it into this turn, so it goes as the next message." })
    steered = Promise.withResolvers()
  } finally {
    await driver.close(id)
    rmSync(root, { recursive: true, force: true })
  }
}
console.log("cursor sdk: compaction markers carry their summary in either order; failed turns say why")

// A child spawned ahead takes a session's environment as its spawn would have set it: never the key, which it read at
// its start and keeps from its shells, and with the ripgrep it found unless the session names one.
{
  const adopted = adoptedEnvironment({ CURSOR_RIPGREP_PATH: "/kept/rg", OLD: "spawn" }, { CURSOR_API_KEY: "key_fixture", PATH: "/session/bin", MAKO_THREAD_DATA_DIR: "/thread" })
  assert.deepEqual(adopted, { PATH: "/session/bin", MAKO_THREAD_DATA_DIR: "/thread", CURSOR_RIPGREP_PATH: "/kept/rg" })
  assert.equal(adoptedEnvironment({ CURSOR_RIPGREP_PATH: "/kept/rg" }, { CURSOR_RIPGREP_PATH: "/session/rg" }).CURSOR_RIPGREP_PATH, "/session/rg")
  console.log("cursor sdk: an adopted child takes the session's environment, never the key")
}

// The SDK's run log reaches the host only for the turn runner's retries and resumes and the stream's stall warnings, each on one line with its details.
{
  const runner = "@anysphere/agent-client:turn-runner"
  const entry = (logger: string, level: CursorSdkLogEntry["level"], message: string, metadata?: Record<string, number | string | boolean>, error?: Error) =>
    CursorSdkLogEntry.parse({ level, message, logger, metadata, error, context: {}, timestamp: new Date(0) })
  assert.equal(cursorRunLogLine(entry(runner, "info", "[nal_agent_retries] Initial request", { attempt: 0 })), undefined)
  assert.equal(cursorRunLogLine(entry(runner, "info", "[nal_agent_retries] Request successful")), undefined)
  assert.equal(cursorRunLogLine(entry("@anysphere/agent-exec:mcp", "info", "[mcp] tool listed", { tool: "fixture" })), undefined)
  assert.equal(CursorSdkLogEntry.safeParse("not an entry").success, false)
  const stalls = "@anysphere/agent-client:stall-detector"
  assert.equal(cursorRunLogLine(entry(stalls, "info", "[NAL client stall detector] Stream stall detector disposed", { reqId: "r0" })), undefined)
  assert.deepEqual(cursorRunLogLine(entry(stalls, "warn", "[NAL client stall detector] Advisory stall detected - no activity for advisory threshold period", { reqId: "r0" })), { level: "warn", message: "[NAL client stall detector] Advisory stall detected - no activity for advisory threshold period { reqId: 'r0' }" })
  const resumed = cursorRunLogLine(entry(runner, "info", "[nal_agent_retries] Resuming from checkpoint", { nextAttempt: 2, reason: "resume_action" }))
  assert.deepEqual(resumed, { level: "info", message: "[nal_agent_retries] Resuming from checkpoint { nextAttempt: 2, reason: 'resume_action' }" })
  const gaveUp = cursorRunLogLine(entry(runner, "warn", "[AGENT_ERROR_DIAGNOSTICS] requestId=r1 originalRequestId=r0 decision=THROW", { decision: "THROW", stallAborted: true }, new Error("stream stalled\nsecond line")))
  assert.equal(gaveUp?.level, "warn")
  assert.ok(gaveUp?.message.startsWith("[AGENT_ERROR_DIAGNOSTICS] requestId=r1 originalRequestId=r0 decision=THROW { decision: 'THROW', stallAborted: true } Error: stream stalled | second line"), gaveUp?.message)
  assert.ok(!gaveUp.message.includes("\n"))
  console.log("cursor sdk: the run log keeps retries, resumes and stalls on one line each, and nothing routine")
}

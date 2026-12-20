// Explicit fixture page: /scripts/console-browser.html. Never imported by Mako.
/*
 * One long Thread drawn by the desk's own pane and composer on the mock bridge, for the chat styles side by side:
 * a prompt, a thought, reads and searches, a plan, edits with their diffs, a command that failed and the one that
 * passed, two Fins started and their reports, a proposed plan, and a turn still running at the end.
 *
 * `?style=console|reader` picks the chat style, `?theme=light`, `?repeat=N` draws the Thread N times over (a long
 * Thread for timing a scroll), `?settled` leaves the last turn finished. `consoleCheck.setStyle("reader")` switches
 * the style in place, as the Settings row does, to check the reading position survives it.
 */
import { createRoot } from "react-dom/client"
import { AcpPanel } from "@/components/viewer/acp-panel"
import { Composer } from "@/components/composer/composer"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import { installComposerNotices } from "@/desk/notices"
import { installBuiltins } from "@/desk/builtins"
import { applyLiveSnapshot } from "@/state/live-recovery"
import { acpStore } from "@/state/acp"
import { threadsStore } from "@/state/thread-store"
import { store } from "@/state/session"
import { prefsStore, type ChatStyle } from "@/state/prefs"
import type { LiveRequest, LiveSnapshot } from "@/lib/types"
import { applyTheme } from "@/web-client/theme"
import { appendFinReports, type FinReportCard } from "@mako/host/contracts/fin-reports"
import { fromAgent, YOUR_FINS } from "@mako/host/contracts/children"
import { fixtureHarnesses } from "./harness-fixtures"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

const search = new URLSearchParams(location.search)
const chatStyle: ChatStyle = search.get("style") === "console" ? "console" : "reader"
const repeat = Math.max(1, Number(search.get("repeat") ?? 1))
const settled = search.has("settled")
applyTheme(search.get("theme") === "light" ? "light" : "dark")
prefsStore.set({ chatStyle })
Reflect.set(window, "consoleCheck", { setStyle: (style: ChatStyle) => prefsStore.set({ chatStyle: style }) })

const mock = installMockBridge()
installBuiltins()
installComposerNotices()

const conversation = "c0450000-0000-4000-8000-00000000c0de"
const cwd = "/Users/someone/src/harbor"
type Block = LiveSnapshot["blocks"][number]
const start = Date.now() - 31 * 60_000
let clock = start
/** Moves the Thread's clock on and returns when it now stands. */
const after = (seconds: number) => (clock += seconds * 1000)

let ids = 0
/** A call's arguments as the fixture writes them. */
type Input = { [key: string]: string | readonly string[] | Input }
function tool(name: string, input: Input, output: string, took: number, extra: Partial<Extract<Block, { type: "tool" }>> = {}): Block {
  const at = after(1)
  return { type: "tool", id: `call-${(ids += 1)}`, name, input: JSON.stringify(input), output, status: "completed", at, endedAt: after(took), ...extra }
}
const user = (text: string, requestId?: string): Block => ({ type: "user", text, at: after(40), ...(requestId && { requestId }) })
const text = (words: string): Block => ({ type: "text", text: words, at: after(2) })
const thought = (words: string): Block => ({ type: "thinking", text: words, at: after(3) })

const RETRY_BEFORE = `export async function send(batch: Batch) {
  const response = await fetch(endpoint, { method: "POST", body: encode(batch) })
  if (!response.ok) throw new SyncError(response.status)
}
`
const RETRY_AFTER = `export async function send(batch: Batch, signal?: AbortSignal) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(endpoint, { method: "POST", body: encode(batch), signal })
    if (response.ok) return
    if (!retryable(response.status) || attempt >= MAX_ATTEMPTS) throw new SyncError(response.status)
    await wait(backoff(attempt, response.headers.get("retry-after")), signal)
  }
}
`
const BACKOFF = `/** How long the attempt after \`attempt\` waits: doubling from 500 ms, capped, with up to a fifth of jitter. */
export function backoff(attempt: number, retryAfter: string | null): number {
  const asked = retryAfter ? Number(retryAfter) * 1000 : 0
  const doubled = Math.min(CAP_MS, 500 * 2 ** attempt)
  return Math.max(asked, doubled + Math.random() * doubled * 0.2)
}
`

function thread(round: number): Block[] {
  const suffix = round ? ` (${round + 1})` : ""
  const wake = appendFinReports(`${fromAgent(YOUR_FINS)}\nTwo Fins reported.`, [
    {
      report: `report-resume-${round}`, fin: `fin-resume-${round}`, name: "resume-uploads", harness: "codex", status: "done",
      line: "Uploads resume from the last acknowledged chunk now: the client keeps the server's offset and sends only what's after it. A 40 MB upload cut at 60% finished from there in the test, with no duplicated bytes.",
      artifacts: [{ kind: "pull-request", ref: "https://github.com/example/harbor/pull/318", label: "#318" }],
    },
    {
      report: `report-docs-${round}`, fin: `fin-docs-${round}`, name: "sync-docs", harness: "claude", status: "needs-input",
      line: "Should the docs promise that a sync survives a server restart, or only a dropped connection? The client handles both, but the server loses half-written batches on restart.",
      options: [{ label: "Promise both" }, { label: "Only a dropped connection" }],
      recommended: 1,
    },
  ] satisfies FinReportCard[])
  return [
    user(`The sync client hammers the server when it's down: every failed batch is sent again at once, forever. Add retry with exponential backoff, honour Retry-After, and keep uploads resumable${suffix}.`),
    thought("**Finding where batches are sent**\n\nThe client posts batches from `src/sync/client.ts`; a failure throws and the queue puts the batch straight back. So the loop is in the queue, and the fix belongs in `send`: wait between attempts there, and let the queue see a final failure only once retries are spent."),
    tool("Grep", { pattern: "retry|requeue", path: "src/sync" }, "src/sync/queue.ts:41:    this.requeue(batch)\nsrc/sync/queue.ts:58:  private requeue(batch: Batch) {\nsrc/sync/client.ts:12:// TODO retry", 1),
    tool("Read", { file_path: `${cwd}/src/sync/client.ts` }, RETRY_BEFORE, 1),
    tool("Read", { file_path: `${cwd}/src/sync/queue.ts` }, "export class Queue {\n  // …\n}", 1),
    tool("Bash", { command: "npm test -- src/sync", description: "Run the sync tests" }, " PASS  src/sync/queue.test.ts (14 tests)\n PASS  src/sync/client.test.ts (9 tests)\n\nTests: 23 passed, 23 total\nTime:  3.18 s", 6),
    text("The queue puts a failed batch straight back, so a server that's down gets every batch again at once. I'll make `send` retry with backoff itself and only throw once its attempts are spent."),
    { type: "plan", entries: [
      { content: "Retry `send` with doubling backoff and jitter", status: "completed" },
      { content: "Honour `Retry-After` when the server sends it", status: "completed" },
      { content: "Stop retrying on 4xx other than 408 and 429", status: "completed" },
      { content: "Cover it with tests on a fake clock", status: "in_progress" },
    ], at: after(1) },
    tool("Write", { file_path: `${cwd}/src/sync/backoff.ts`, content: BACKOFF }, "File created", 1, { details: [{ type: "diff", path: `${cwd}/src/sync/backoff.ts`, oldText: "", newText: BACKOFF }] }),
    tool("Edit", { file_path: `${cwd}/src/sync/client.ts` }, "Applied 1 edit", 1, { details: [{ type: "diff", path: `${cwd}/src/sync/client.ts`, oldText: RETRY_BEFORE, newText: RETRY_AFTER }] }),
    tool("Edit", { file_path: `${cwd}/src/sync/queue.ts` }, "Applied 1 edit", 1, { details: [{ type: "diff", path: `${cwd}/src/sync/queue.ts`, oldText: "    this.requeue(batch)\n", newText: "    this.fail(batch, error)\n" }] }),
    tool("Bash", { command: "npm test -- src/sync" }, " FAIL  src/sync/client.test.ts\n  ● send › gives up after the last attempt\n\n    Expected: 5 attempts\n    Received: 6 attempts\n\nTests: 1 failed, 25 passed, 26 total", 7, { status: "failed" }),
    thought("Off by one: `attempt >= MAX_ATTEMPTS` lets a sixth attempt through because the count starts at 0. Compare with `MAX_ATTEMPTS - 1`."),
    tool("Edit", { file_path: `${cwd}/src/sync/client.ts` }, "Applied 1 edit", 1, { details: [{ type: "diff", path: `${cwd}/src/sync/client.ts`, oldText: "attempt >= MAX_ATTEMPTS", newText: "attempt >= MAX_ATTEMPTS - 1" }] }),
    tool("Bash", { command: "npm test -- src/sync" }, " PASS  src/sync/backoff.test.ts (6 tests)\n PASS  src/sync/client.test.ts (12 tests)\n PASS  src/sync/queue.test.ts (14 tests)\n\nTests: 32 passed, 32 total\nTime:  3.62 s", 6),
    text([
      "## Retry with backoff",
      "",
      "`send` now retries a failed batch itself instead of the queue throwing it straight back:",
      "",
      "- waits **500 ms, 1 s, 2 s, 4 s**, doubling to a cap of 10 s, with up to 20% jitter so clients don't retry in step;",
      "- honours `Retry-After` when the server sends one, waiting the longer of the two;",
      "- gives up after 5 attempts, or at once on a 4xx other than 408 and 429, and only then does the queue mark the batch failed.",
      "",
      "| File | Change |",
      "| --- | --- |",
      "| `src/sync/backoff.ts` | new: the wait for each attempt |",
      "| `src/sync/client.ts` | `send` retries, takes an `AbortSignal` |",
      "| `src/sync/queue.ts` | a spent batch fails instead of requeueing |",
      "",
      "```ts",
      "await wait(backoff(attempt, response.headers.get(\"retry-after\")), signal)",
      "```",
      "",
      "All 32 sync tests pass, including two new ones on a fake clock.",
    ].join("\n")),
    user("Good. Start two Fins: one to make uploads resume from the last chunk the server acknowledged, one to write the sync docs."),
    tool("mcp__tracker__create_issue", { project: "HB", title: "Server loses half-written batches on restart", labels: ["sync", "server"] }, "Created HB-412: Server loses half-written batches on restart\nhttps://tracker.example.com/HB-412", 1),
    tool("mcp__mako__agents_start", { name: "resume-uploads", brief: { objective: "Make uploads resume from the last acknowledged chunk." } }, "Started fin:resume-uploads on Codex.", 2),
    tool("mcp__mako__agents_start", { name: "sync-docs", brief: { objective: "Write docs/sync.md for retry and resume." } }, "Started fin:sync-docs on Claude Code.", 2),
    text("Started **resume-uploads** on Codex and **sync-docs** on Claude Code. Their reports will come back here."),
    user(wake),
    text("**resume-uploads** finished: uploads pick up from the server's offset, in #318. **sync-docs** asks whether to promise surviving a server restart. I'd only promise a dropped connection until the server keeps half-written batches."),
    user("Only a dropped connection. Then plan the next step: the server side of restarts."),
    { type: "proposed-plan", id: `plan-${round}`, status: "proposed", text: [
      "# Keep half-written batches across a server restart",
      "",
      "1. Write each batch to the journal before acknowledging it, with its client offset.",
      "2. On start, replay unacknowledged batches and drop the ones a client already resent.",
      "3. Return `409` with the journal's offset to a client whose offset is behind, so it resumes from there.",
      "4. Test a restart mid-batch with three clients sending at once.",
    ].join("\n"), at: after(20) },
    text("That's the plan for the server. Say go and I'll start on the journal."),
  ]
}

const request = "00000000-0000-4000-8000-0000000c0de1"
const last = "Go. And add a short note to the changelog."
const blocks: Block[] = Array.from({ length: repeat }, (_, round) => thread(round)).flat()
const requests: LiveRequest[] = []
if (!settled) {
  blocks.push(
    user(last, request),
    thought("**Starting with the journal**\n\nThe journal already fsyncs on every write; an acknowledgement has to wait for that, not just for the append."),
    tool("Read", { file_path: `${cwd}/server/journal.ts` }, "export class Journal {\n  append(entry: Entry) { … }\n}", 1),
    { type: "tool", id: "call-live", name: "Bash", input: JSON.stringify({ command: "npm test -- server/journal" }), status: "in_progress", at: after(1) },
  )
  requests.push({ id: request, text: last, attachments: [], status: "dispatching" })
}

const snapshot: LiveSnapshot = {
  session: {
    id: conversation, harness: "claude", nativeId: "native-console-check", cwd, title: "Retry the sync client with backoff",
    connection: "connected", status: settled ? "ready" : "running",
    modes: [{ id: "agent", name: "Agent", access: "ask" }], currentMode: "agent", configOptions: [],
    settings: { model: "claude-opus-5-5", options: {} },
  },
  revision: 1, epoch: "console-check", createdAt: start, base: null, permissions: [], requests, blocks,
  control: { activeBindingId: conversation, bindings: [], merges: [], transfers: [], actions: [] },
}

threadsStore.set({ composerHarness: "claude", descriptors: fixtureHarnesses })
store.set({ messages: [], stream: null })
mock.setLiveSnapshot(snapshot)
applyLiveSnapshot(snapshot)
acpStore.set({ activeKey: conversation })

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <WorkspaceFocusContext value={{ identity: `live:${conversation}`, cwd, title: snapshot.session.title, ready: true }}>
      <main className="agent-surface relative isolate flex h-screen min-w-0 flex-col overflow-hidden bg-surface text-foreground">
        <AcpPanel />
        <Composer />
      </main>
    </WorkspaceFocusContext>
  </TooltipProvider>,
)

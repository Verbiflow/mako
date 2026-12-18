import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { PrincipalIdSchema, SessionIdSchema, type Actor } from "@mako/host/contracts/thread-identity"
import type { HelperRun } from "@mako/host/contracts/usage-ledger"
import { HELPER_PURPOSE_LABELS } from "@mako/host/contracts/usage-ledger"
import {
  SUGGESTION_INSTRUCTIONS, SUGGESTION_MAX_CHARS, SUGGESTION_PROMPT_CHARS, SUGGESTION_REPLY_CHARS, suggestionPrompt, suggestionText, suggestionTurn,
  type PromptSuggestion,
} from "@mako/host/contracts/prompt-suggestions"
import { echoesMako, lastExchange, offerable, PromptSuggestions, type SuggestedConversation } from "@mako/host/conversations/prompt-suggestions"
import { BRIEF_AGAIN, DIGEST_AGAIN, FROM_AGENTS, apexNote, fromAgent } from "@mako/host/contracts/children"
import { threadSample } from "@mako/host/harnesses/codex-app-protocol"
import type { HelperModel } from "@mako/host/harnesses/one-shot-routes"
import type { PromptSuggestionsCapability } from "@mako/host/harnesses/live-driver"

/**
 * Next-prompt suggestions (`conversations/prompt-suggestions.ts`), with a one-shot model that answers from a script and
 * never a network. Claude Code's own `prompt_suggestion` is replayed through its driver in `test-claude-sdk.ts`; here,
 * Codex's `thread/sample` answer, which turn a suggestion follows and which it never does (a Fin, a failed or stopped
 * turn, an agent's message, a queued one), the reply's way to a suggestion, one utility call a turn however many
 * windows ask, the re-check that drops an answer whose turn is no longer the latest, the switch, the spend, the
 * replies that only echo Mako's own words, Codex asked as a shown Thread's turn ends, and an ask a newer turn drops.
 * Claude Code (`pushed`) and Codex (`asked`) suggest their own; Cursor, OpenCode, Grok, Devin and Antigravity declare
 * none, with why, and a one-shot call (`OneShotRoutes`, `test-one-shot.ts`) suggests for them.
 */

const person: Actor = { kind: "person", principal: PrincipalIdSchema.parse(randomUUID()) }
const agent: Actor = { kind: "agent", session: SessionIdSchema.parse(randomUUID()) }
/** A turn of Mako's goal loop, which the person didn't send. */
const GOAL_TURN: Request["goal"] = { step: "continue", turn: 2 }
const PROMPT = "Retry failed charges with exponential backoff, and cover it with a test."
const REPLY = "Charges now retry five times with backoff; `charges.test.ts` covers the schedule."

type Request = SuggestedConversation["requests"][number]

function request(overrides: Partial<Request> = {}): Request {
  return { id: randomUUID(), status: "completed", actor: person, text: PROMPT, ...overrides }
}

function conversation(requests: Request[] = [request()], overrides: Partial<SuggestedConversation> = {}): SuggestedConversation {
  const last = requests.at(-1)
  return {
    session: { status: "ready", harness: "opencode", cwd: "/work/payments" },
    requests,
    blocks: last ? [{ type: "user", requestId: last.id, text: last.text ?? PROMPT }, { type: "thinking", text: "Thinking." }, { type: "text", text: REPLY }] : [],
    ...overrides,
  }
}

// --- Which turn a suggestion follows ---------------------------------------------------------------------------
{
  const done = request()
  assert.equal(suggestionTurn(conversation([done])), done.id, "a completed turn the person sent")
  assert.equal(suggestionTurn(conversation([request({ status: "failed" })])), undefined, "never after a failed turn")
  assert.equal(suggestionTurn(conversation([request({ status: "canceled" })])), undefined, "nor a stopped one")
  assert.equal(suggestionTurn(conversation([done, request({ status: "queued" })])), undefined, "nor while another message is queued")
  assert.equal(suggestionTurn(conversation([done, request({ status: "held" })])), undefined, "or held")
  assert.equal(suggestionTurn(conversation([done, request({ status: "dispatching" })])), undefined, "or on its way")
  assert.equal(suggestionTurn(conversation([done], { session: { status: "running", harness: "codex", cwd: "/w" } })), undefined, "nor while a turn runs")
  assert.equal(suggestionTurn(conversation([request({ actor: agent })])), undefined, "an agent's message is no turn of the person's to follow up")
  assert.equal(suggestionTurn(conversation([request({ actor: undefined })])), undefined, "nor one an older journal can't say who sent")
  assert.equal(suggestionTurn(conversation([request({ goal: GOAL_TURN })])), undefined, "nor a turn of Mako's goal loop")
  assert.equal(suggestionTurn(conversation([])), undefined, "nothing before a first message")
}

// --- A reply's way to a suggestion -----------------------------------------------------------------------------
{
  assert.equal(suggestionText("Run the full suite"), "Run the full suite")
  assert.equal(suggestionText("\n  \"Run the full suite\"\nand then more"), "Run the full suite", "its first line, unquoted")
  assert.equal(suggestionText("Next prompt: open a pull request"), "open a pull request", "a label goes")
  assert.equal(suggestionText("Add   a    test"), "Add a test", "spaces collapse")
  for (const nothing of ["", "   ", null, undefined, "none", "N/A", "No suggestion.", "null", "-"])
    assert.equal(suggestionText(nothing), undefined, `${JSON.stringify(nothing)} is no suggestion`)
  assert.equal(suggestionText("x".repeat(SUGGESTION_MAX_CHARS + 1)), undefined, "one too long to be a prompt is none")
}

// --- Replies that only echo Mako's own words -------------------------------------------------------------------
{
  const echoes = [
    FROM_AGENTS, `${fromAgent("fin:tests")} The suite passes.`, "[mako · from your Fins, not the person] tests: done",
    apexNote("Payments"), "<mako-note>Local Control is on</mako-note>", "<system-reminder>be brief</system-reminder>",
    BRIEF_AGAIN, DIGEST_AGAIN, "Attached files, read their content before answering:",
    "screenshot.png: /Users/someone/Desktop/screenshot.png", "diagram.png: inline image/png attachment",
    "[mako · automation run] Nightly sweep",
  ]
  for (const text of echoes) {
    assert.equal(echoesMako(text), true, `${JSON.stringify(text)} echoes Mako`)
    assert.equal(offerable(text), undefined, `and isn't offered: ${JSON.stringify(text)}`)
  }
  for (const text of ["Run the full suite", "Fix the failing test in charges.test.ts", "Open a pull request: title it Retry charges", "Merge it"])
    assert.equal(offerable(text), text, `${JSON.stringify(text)} is the person's kind of message`)
  assert.ok(SUGGESTION_INSTRUCTIONS.includes("Never mimic automatic notifications"), "the one-shot prompt says it")
}

// --- Codex's own: `thread/sample` (0.173.0) --------------------------------------------------------------------
{
  // Its tokens as Codex counts them (input includes what the cache supplied), in Mako's terms.
  assert.deepEqual(threadSample({ sourceTurnId: "t1", responseId: "r1", text: "Open a pull request", inputTokens: 1_000, cachedInputTokens: 900, outputTokens: 12 }),
    { text: "Open a pull request", tokens: { input: 100, cacheRead: 900, cacheWrite: 0, output: 12 } })
  assert.deepEqual(threadSample({ sourceTurnId: "t1", responseId: "r1", text: null }), { text: null }, "a sample that tried a tool or wrote nothing")
  assert.deepEqual(threadSample({ sourceTurnId: "t1" }), { text: null }, "an older answer without the fields")
  assert.equal(threadSample("nope"), undefined, "not that shape")
}

// --- What a one-shot call carries -------------------------------------------------------------------------------
{
  const held = conversation()
  const after = held.requests[0]!.id
  assert.deepEqual(lastExchange(held, after), { prompt: PROMPT, reply: REPLY })
  const long = conversation([request({ text: "p".repeat(5_000) })])
  long.blocks = [{ type: "user", requestId: long.requests[0]!.id, text: "p".repeat(5_000) }, { type: "text", text: "a".repeat(5_000) + "THE END" }]
  const cut = lastExchange(long, long.requests[0]!.id)!
  assert.equal(cut.prompt.length, SUGGESTION_PROMPT_CHARS, "the person's message is cut short")
  assert.equal(cut.reply.length, SUGGESTION_REPLY_CHARS, "and the reply keeps its end")
  assert.ok(cut.reply.endsWith("THE END"))
  const silent = conversation()
  silent.blocks = silent.blocks.filter((block) => block.type !== "text")
  assert.equal(lastExchange(silent, silent.requests[0]!.id), undefined, "a reply with no words leaves nothing to follow up")
  assert.ok(suggestionPrompt(cut).includes("THE END"))
}

// --- The service ------------------------------------------------------------------------------------------------
interface Desk {
  suggestions: PromptSuggestions
  held: Map<string, SuggestedConversation>
  offered: Map<string, PromptSuggestion>
  asked: string[]
  sampled: { id: string; run: string }[]
  runs: HelperRun[]
  state: { on: boolean; connected: boolean; shown: boolean; fins: Set<string>; native?: PromptSuggestionsCapability; reply: string | Error; gate?: Promise<void> }
}

function desk(): Desk {
  const held = new Map<string, SuggestedConversation>()
  const offered = new Map<string, PromptSuggestion>()
  const asked: string[] = []
  const sampled: Desk["sampled"] = []
  const runs: HelperRun[] = []
  const state: Desk["state"] = { on: true, connected: true, shown: false, fins: new Set(), reply: "Run the full suite" }
  const model: HelperModel = {
    id: "openai/gpt-utility",
    async complete(request, signal) {
      asked.push(request.prompt)
      await state.gate
      signal.throwIfAborted()
      if (state.reply instanceof Error) throw state.reply
      return state.reply
    },
  }
  const suggestions = new PromptSuggestions({
    held: (id) => held.get(id),
    personal: (id) => !state.fins.has(id),
    enabled: async () => state.on,
    native: () => state.native,
    shown: () => state.shown,
    model: async (onUsage) => {
      if (!state.connected) return undefined
      return { id: model.id, complete: async (request, signal) => {
        const reply = await model.complete(request, signal)
        onUsage({ input: 120, cacheRead: 0, cacheWrite: 0, output: 8 })
        return reply
      } }
    },
    record: (run) => runs.push(run),
    // As `LiveConversations.offerSuggestion` does: only while the turn it follows still stands.
    offer: (id, suggestion) => {
      const now = held.get(id)
      if (!now || suggestionTurn(now) !== suggestion.after) return false
      offered.set(id, suggestion)
      held.set(id, { ...now, suggestion })
      return true
    },
  })
  return { suggestions, held, offered, asked, sampled, runs, state }
}

{
  // A shown Thread's finished turn: one one-shot call, however many windows ask, at once or later.
  const d = desk()
  d.held.set("c1", conversation())
  const after = d.held.get("c1")!.requests[0]!.id
  const [first, second] = await Promise.all([d.suggestions.ask("c1"), d.suggestions.ask("c1")])
  assert.deepEqual(first, { text: "Run the full suite", after, by: "utility" })
  assert.deepEqual(second, first, "a second window's ask shares the one answer")
  assert.equal(d.asked.length, 1, "one call a turn")
  assert.deepEqual(await d.suggestions.ask("c1"), first, "a later ask is answered with the one already offered")
  assert.equal(d.asked.length, 1)
  assert.ok(d.asked[0]!.includes(PROMPT) && d.asked[0]!.includes(REPLY), "the call carries the last exchange")
  assert.equal(d.runs.length, 1)
  const [run] = d.runs
  assert.equal(run!.purpose, "prompt-suggestion")
  assert.equal(HELPER_PURPOSE_LABELS["prompt-suggestion"], "Next-prompt suggestions", "spend shows as Mako: Next-prompt suggestions")
  assert.equal(run!.outcome, "completed")
  assert.equal(run!.connection, "openai/gpt-utility")
  assert.ok(!JSON.stringify(run).includes("Run the full suite") && !JSON.stringify(run).includes(PROMPT), "the record keeps neither the excerpt nor the reply")

  // A failed call is asked once all the same; its spend is still recorded.
  const failed = desk()
  failed.held.set("c2", conversation())
  failed.state.reply = new Error("rate limited")
  assert.equal(await failed.suggestions.ask("c2"), null)
  assert.equal(await failed.suggestions.ask("c2"), null)
  assert.equal(failed.asked.length, 1, "a failure is not asked again for that turn")
  assert.equal(failed.runs[0]?.outcome, "failed")

  // A model's way of saying nothing offers nothing.
  const none = desk()
  none.held.set("c3", conversation())
  none.state.reply = "none"
  assert.equal(await none.suggestions.ask("c3"), null)
  assert.equal(none.offered.size, 0)
}

{
  // Never for a Fin: not asked by a window, not asked of its harness as it launches, and a harness's own dropped.
  const d = desk()
  d.held.set("fin", conversation())
  d.state.fins.add("fin")
  assert.equal(await d.suggestions.ask("fin"), null)
  assert.equal(await d.suggestions.launches("fin"), false, "a Fin's Claude Code is never asked for suggestions")
  d.suggestions.harnessSuggested("fin", "Merge it")
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(d.asked.length, 0, "no one-shot call for a Fin")
  assert.equal(d.offered.size, 0, "and nothing offered")
  assert.equal(await d.suggestions.launches("person"), true, "the person's own Thread is")
}

{
  // The switch off: nothing asked, nothing taken, no launch asks.
  const d = desk()
  d.state.on = false
  d.held.set("c", conversation())
  assert.equal(await d.suggestions.ask("c"), null)
  assert.equal(await d.suggestions.launches("c"), false)
  d.suggestions.harnessSuggested("c", "Merge it")
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(d.asked.length + d.offered.size, 0)

  // Nothing that can answer: nothing, quietly.
  const bare = desk()
  bare.state.connected = false
  bare.held.set("c", conversation())
  assert.equal(await bare.suggestions.ask("c"), null)
  assert.equal(bare.runs.length, 0, "no call, no spend")
}

{
  // Failed, stopped, an agent's message, or one queued behind: nothing is asked.
  const d = desk()
  d.held.set("failed", conversation([request({ status: "failed" })]))
  d.held.set("stopped", conversation([request({ status: "canceled" })]))
  d.held.set("agent", conversation([request({ actor: agent })]))
  d.held.set("queued", conversation([request(), request({ status: "queued" })]))
  for (const id of ["failed", "stopped", "agent", "queued"]) assert.equal(await d.suggestions.ask(id), null, id)
  assert.equal(d.asked.length, 0)
}

{
  // The re-check: a message sent while the model was asked drops its late answer.
  const d = desk()
  const first = request()
  d.held.set("c", conversation([first]))
  let release!: () => void
  d.state.gate = new Promise((done) => (release = done))
  const asking = d.suggestions.ask("c")
  await new Promise((done) => setTimeout(done, 5))
  d.held.set("c", conversation([first, request({ status: "dispatching" })]))
  release()
  assert.equal(await asking, null, "the turn it followed is no longer the latest")
  assert.equal(d.offered.size, 0, "so it's never offered")

  // And one turn later, a new suggestion follows the new turn.
  const second = request()
  d.state.gate = undefined
  d.held.set("c", conversation([first, second]))
  assert.equal((await d.suggestions.ask("c"))?.after, second.id)
}

{
  // A harness that suggests by itself (Claude Code, `pushed`): what it sends is offered, and no one-shot call is made.
  const d = desk()
  d.state.native = { kind: "pushed", via: "test" }
  const turn = request()
  d.held.set("c", conversation([turn], { session: { status: "ready", harness: "claude", cwd: "/w" } }))
  assert.equal(await d.suggestions.ask("c"), null, "a window's ask waits for Claude Code's own")
  d.suggestions.harnessSuggested("c", "  \"Add a test for the backoff\"  ")
  await new Promise((done) => setTimeout(done, 5))
  assert.deepEqual(d.offered.get("c"), { text: "Add a test for the backoff", after: turn.id, by: "harness" })
  assert.equal(d.asked.length, 0, "no one-shot call is made")

  // One that arrives for a turn no longer the latest is dropped.
  const late = desk()
  late.state.native = { kind: "pushed", via: "test" }
  late.held.set("c", conversation([request(), request({ status: "queued" })]))
  late.suggestions.harnessSuggested("c", "Merge it")
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(late.offered.size, 0)
}

{
  // A harness Mako asks (Codex's `thread/sample`, `asked`): asked for the turn's own run, once, never a one-shot call;
  // what it spent is a helper run on the Thread's model.
  const d = desk()
  d.state.native = {
    kind: "asked", via: "test",
    ask: async (id, run) => {
      d.sampled.push({ id, run })
      return { text: "Open a pull request", model: "gpt-6-sol", tokens: { input: 40, cacheRead: 9_000, cacheWrite: 0, output: 9 } }
    },
  }
  const turn = request({ nativeRun: { bindingId: "b", runId: "turn-7" } })
  d.held.set("c", conversation([turn], { session: { status: "ready", harness: "codex", cwd: "/w" } }))
  assert.deepEqual(await d.suggestions.ask("c"), { text: "Open a pull request", after: turn.id, by: "harness" })
  await d.suggestions.ask("c")
  assert.deepEqual(d.sampled, [{ id: "b", run: "turn-7" }], "one sample, of the turn that finished, on the process that ran it")
  assert.equal(d.asked.length, 0, "no one-shot call")
  assert.equal(d.runs.length, 1, "the sample is a helper run")
  assert.deepEqual({ ...d.runs[0], id: "", at: 0, durationMs: 0 }, {
    id: "", at: 0, durationMs: 0, purpose: "prompt-suggestion", trigger: "A turn's end, its Thread on screen", connection: "codex/gpt-6-sol",
    cwd: "/w", outcome: "completed", calls: 1, tokens: { input: 40, cacheRead: 9_000, cacheWrite: 0, output: 9 },
  })

  // An echo of Mako's own words from the harness is dropped, and still counted.
  const echo = desk()
  echo.state.native = { kind: "asked", via: "test", ask: async () => ({ text: FROM_AGENTS }) }
  echo.held.set("c", conversation([request({ nativeRun: { bindingId: "b", runId: "t" } })], { session: { status: "ready", harness: "codex", cwd: "/w" } }))
  assert.equal(await echo.suggestions.ask("c"), null)
  assert.equal(echo.offered.size, 0)
  assert.equal(echo.runs[0]?.connection, "codex", "a harness that didn't name its model is named alone")
}

{
  // Asked as the turn ends while a window shows the Thread, so it's there when the person looks; not when none does.
  const sampler = (d: Desk): PromptSuggestionsCapability => ({ kind: "asked", via: "test", ask: async (id, run) => {
    d.sampled.push({ id, run })
    return { text: "Open a pull request" }
  } })
  const codex = { session: { status: "ready", harness: "codex", cwd: "/w" } }
  const shown = desk()
  shown.state.native = sampler(shown)
  shown.state.shown = true
  const turn = request({ nativeRun: { bindingId: "b", runId: "turn-1" } })
  shown.held.set("c", conversation([turn], codex))
  shown.suggestions.turnEnded("c")
  await new Promise((done) => setTimeout(done, 5))
  assert.deepEqual(shown.offered.get("c"), { text: "Open a pull request", after: turn.id, by: "harness" }, "ready before any window asks")
  assert.deepEqual(await shown.suggestions.ask("c"), shown.offered.get("c"), "and the window's ask is answered without a second sample")
  assert.equal(shown.sampled.length, 1)

  const hidden = desk()
  hidden.state.native = sampler(hidden)
  hidden.held.set("c", conversation([request({ nativeRun: { bindingId: "b", runId: "turn-1" } })], codex))
  hidden.suggestions.turnEnded("c")
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(hidden.sampled.length, 0, "nobody looking: left for the lazy ask")
  assert.ok(await hidden.suggestions.ask("c"), "which a window showing it makes")

  // A one-shot harness isn't asked eagerly: its call waits for a window.
  const oneShot = desk()
  oneShot.state.shown = true
  oneShot.held.set("c", conversation())
  oneShot.suggestions.turnEnded("c")
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(oneShot.asked.length, 0)
}

{
  // A newer turn's start drops an ask still out for the turn before: its late answer never lands, and it's cancelled.
  const d = desk()
  const first = request()
  d.held.set("c", conversation([first]))
  let release!: () => void
  d.state.gate = new Promise((done) => (release = done))
  const asking = d.suggestions.ask("c")
  await new Promise((done) => setTimeout(done, 5))
  d.suggestions.turnStarted("c")
  release()
  assert.equal(await asking, null)
  assert.equal(d.offered.size, 0)
  assert.equal(d.runs[0]?.outcome, "cancelled", "the dropped ask is recorded as cancelled")
}

console.log("PASS: next-prompt suggestions: which turn, never a Fin, one call a turn, the re-check, the switch, echoes, Claude's and Codex's own, eager and stale samples")

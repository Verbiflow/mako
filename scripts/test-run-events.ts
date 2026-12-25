/**
 * A run's public events (`@mako/protocol/run-events`) against every harness's recorded native streams, and a lead with
 * two Fins.
 *
 *   npm run test:run-events                 check every golden fixture
 *   npx tsx --tsconfig tsconfig.app.json scripts/test-run-events.ts --update   accept what the projection makes now
 *
 * Each kept capture (`fixtures/native-decoding/<harness>/pairs/<scenario>/capture.jsonl`, as Mako records a launch's
 * stream) goes through its harness's decoder and the live engine, as on a host, then into a conversation's batches as an
 * owner writes them (`ownerLog`: the host's reduction, its request settlement and its compact form), then into the
 * lines a cloud Thread's log keeps, whole and compact, and through the projection. What each must hold:
 * - the events match the golden fixture (`fixtures/run-events/<harness>/<scenario>.json`), and the schema;
 * - the same events from the log written whole, compact, or mixed, with other conversations' and the host's own lines
 *   between them, which are dropped;
 * - the sequence every harness gives: a turn starts, its message streams, its calls start and end, its ask opens and
 *   closes, and it ends with its spend; each message's last `message.completed` is the text the host's own reduction
 *   holds;
 * - a reader resuming at any event's cursor reads the rest, nothing missed and nothing twice;
 * - each call's kind agrees with Mako's harness vocabularies (`identifyTool`) where both name one.
 *
 * Approvals and questions reach a host through its driver, never its decoder, so the owner here opens an approval
 * before the turn's first call that changes something, and closes it as the call runs, as a host in ask mode does.
 */
import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { createLiveEngine, type EngineLive } from "@mako/host/harnesses/live-engine"
import { deliverDecoded } from "@mako/host/contracts/native-decoding"
import type { LivePermissionRequest, LiveSessionState } from "@mako/host/contracts/providers-acp"
import { compactLiveBatch, requestsDelta, sessionDelta, type LiveBatch, type LiveRequest } from "@mako/host/contracts/live-conversations"
import { encodeRuntimeEvent, runtimeEventLine } from "@mako/host/contracts/runtime-value"
import type { NativeAgent, NativeAgentRoster } from "@mako/host/contracts/native-agents"
import type { Notice } from "@mako/host/contracts/agents"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { settleRequest, usageMark } from "@mako/host/conversations/live-settlement"
import { digestLine } from "@mako/protocol/digest-line"
import { deliverLiveUpdates, drawnWhileOpening, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { identifyTool } from "@mako/sessions/tool-identity"
import {
  RUN_EVENT_TYPES,
  RunEventSchema,
  describeTool,
  eventsWithCursors,
  projectRunEvents,
  readRunEventCursor,
  runEventsAfter,
  RunProjection,
  type RunEvent,
  type RunLogEntry,
} from "@mako/protocol/run-events"
import { decoderFor, FIXTURE_ROOT, promptedTurn, readRecording, type Recording } from "./native-decoding.ts"

const { values: options } = parseArgs({ options: { update: { type: "boolean", default: false } } })
const GOLDEN = join(import.meta.dirname, "fixtures", "run-events")
/** Each harness's recordings of these: a reply, calls that change files, a question, a stopped call, two turns. */
const SCENARIOS = ["read-and-answer", "shell-and-edit", "question", "stopped-shell", "plan-mode"]
const RUN = "thread-run"
const CONVERSATION = "conversation-run"
const OTHER = "conversation-other"
const START = Date.parse("2026-12-07T12:00:00.000Z")

const failures: string[] = []
const fail = (where: string, problem: string) => failures.push(`✗ ${where}: ${problem}`)

/** A conversation's owner: the host's flush, reduced to what a batch carries (`LiveConversations.flush`). */
class Owner {
  readonly lines: Array<{ whole: string; compact: string }> = []
  blocks: Entry[] = []
  requests: LiveRequest[] = []
  permissions: LivePermissionRequest[] = []
  nativeAgents: NativeAgentRoster | undefined
  session: LiveSessionState
  #sentSession: LiveSessionState
  #sentPermissions: LivePermissionRequest[] = []
  #sentRoster: NativeAgentRoster | undefined
  #pending: LiveUpdate[] = []
  #revision = 0
  readonly #id: string

  constructor(id: string, harness: string) {
    this.#id = id
    this.session = { id, harness, nativeId: id, cwd: "/work", title: "", status: "starting", connection: "connected", modes: [], currentMode: null, configOptions: [] }
    this.#sentSession = { ...this.session, status: "closed" }
  }

  updates(updates: LiveUpdate[]): void {
    this.#pending.push(...updates)
  }

  setRequest(request: LiveRequest): void {
    const index = this.requests.findIndex((each) => each.id === request.id)
    this.requests = index < 0 ? [...this.requests, request] : this.requests.map((each) => (each.id === request.id ? request : each))
  }

  flush(): void {
    const delivered = deliverLiveUpdates(this.blocks, this.#pending)
    const batch: LiveBatch = {
      id: this.#id,
      revision: ++this.#revision,
      epoch: "epoch",
      updates: delivered.updates,
      blockCount: delivered.blocks.length,
      ...sessionDelta(this.#sentSession, this.session),
      ...requestsDelta(this.#heldRequests, this.requests),
    }
    if (this.permissions !== this.#sentPermissions) batch.permissions = this.permissions
    if (this.nativeAgents !== this.#sentRoster) batch.nativeAgents = this.nativeAgents
    const compact = compactLiveBatch(batch, { blocks: this.blocks, requests: this.#heldRequests })
    this.lines.push({
      whole: runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch })).slice(0, -1),
      compact: JSON.stringify({ type: "live-batch", batch: compact }),
    })
    this.blocks = delivered.blocks
    this.#heldRequests = this.requests
    this.#sentSession = this.session
    this.#sentPermissions = this.permissions
    this.#sentRoster = this.nativeAgents
    this.#pending = []
  }

  #heldRequests: LiveRequest[] = []
}

/** What the owner said, as a cloud Thread's log keeps it: one form throughout or both, with lines of the Thread's other conversation and its host's own events between. */
function logOf(owner: Owner, form: "whole" | "compact" | "mixed"): RunLogEntry[] {
  const other = new Owner(OTHER, owner.session.harness)
  other.updates([{ kind: "user", text: "another tab", requestId: "other-1" }, { kind: "text", text: "not this run's" }])
  other.flush()
  const noise = [other.lines[0]!.whole, '{"channel":"event","type":"agents-changed","conversation":null,"payload":{"type":"agents-changed"}}', '{"channel":"terminal","type":"output","payload":{"type":"output","data":"$ ls"}}']
  const texts: string[] = []
  owner.lines.forEach((line, index) => {
    if (index % 4 === 2) texts.push(noise[(index / 4) % noise.length | 0]!)
    texts.push(form === "whole" || (form === "mixed" && index % 2 === 0) ? line.whole : line.compact)
  })
  return texts.map((text, index) => ({ seq: index + 1, at: new Date(START + index * 1_000).toISOString(), text }))
}

/** Whether a call changes something, which an approval in ask mode would hold back (`identifyTool`'s kinds). */
const CHANGES = new Set(["shell", "edit", "write", "delete", "move", "question"])

/** A recording as its owner writes it: each prompt a request, each message's decoded updates a batch. */
function ownerOf(harness: string, recording: Recording): Owner {
  const owner = new Owner(CONVERSATION, harness)
  const source = decoderFor(harness)
  let decoder = source.open(recording.session)
  let live: LiveSessionState = { ...owner.session, status: "running" }
  let request: LiveRequest | undefined
  let asked: { call: string; permission: LivePermissionRequest } | undefined
  const approved = new Set<string>()
  let count = 0
  let replaying = false
  const sink = () => createLiveEngine<EngineLive>().sink({ state: live, emit: (event) => {
    if (event.type === "live-session") live = event.session
    else if (event.type === "live-update" || event.type === "live-updates") {
      const updates = event.type === "live-update" ? [event.update] : event.updates
      for (const update of replaying ? updates.filter(drawnWhileOpening) : updates) {
        // A call that changes something waits on the person's approval in ask mode, and runs once it's answered.
        if (request && !asked && update.kind === "tool" && !approved.has(update.id) && CHANGES.has(identifyTool({ harness, name: update.name, title: update.title, acpKind: update.toolKind, input: update.input }).kind)) {
          approved.add(update.id)
          asked = { call: update.id, permission: { id: `approval-${update.id}`, sessionId: owner.session.id, title: update.title || update.name || "Run a tool", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] } }
          owner.permissions = [asked.permission]
          owner.flush()
          owner.permissions = []
        }
        owner.updates([update])
      }
    }
  } }, { effect: () => undefined })
  let engine = sink()
  const settle = () => {
    if (!request) return
    owner.session = { ...owner.session, ...live, id: owner.session.id, status: live.status === "running" ? "ready" : live.status }
    request = settleRequest(request, owner.session, false)
    owner.setRequest(request)
    owner.flush()
    request = undefined
  }
  const prompts = recording.prompts ?? []
  let next = 0
  const prompt = (index: number) => {
    for (; prompts[next]?.at === index; next++) {
      const prompted = prompts[next]!
      if (prompted.steered) {
        owner.updates([{ kind: "user", text: prompted.text ?? "", steeringFor: request?.id ?? "running" }])
        continue
      }
      settle()
      decoder.prompted?.(promptedTurn(prompted))
      if (prompted.turn) {
        owner.updates([{ kind: "provider-turn", ...prompted.turn }])
        continue
      }
      count += 1
      owner.session = { ...owner.session, ...live, id: owner.session.id, status: "running" }
      request = { id: `request-${count}`, text: prompted.text ?? "", attachments: [], status: "dispatching", createdAt: START, dispatchedAt: START }
      const from = usageMark(owner.session.usage)
      if (from) request.usageFrom = from
      owner.setRequest(request)
      owner.updates([{ kind: "user", text: prompted.text ?? "", requestId: request.id }])
      owner.flush()
    }
  }
  recording.messages.slice(0, recording.closed ?? recording.messages.length).forEach((message, index) => {
    prompt(index)
    if ((recording.openings ?? []).some((opening) => opening.at === index)) {
      decoder = source.open(recording.session)
      engine = sink()
    }
    // What a resumed harness replays while its session opens is history the host already shows (`drawnWhileOpening`).
    replaying = (recording.openings ?? []).some((opening) => index >= opening.at && index < (opening.opened ?? Infinity))
    deliverDecoded(decoder.decode(message), engine)
    owner.session = { ...owner.session, ...live, id: owner.session.id, status: request ? "running" : live.status }
    if (asked && owner.blocks.some((block) => block.type === "tool" && block.id === asked!.call)) asked = undefined
    owner.flush()
  })
  prompt(recording.messages.length)
  settle()
  return owner
}

/** The lead's log with two Fins: it starts them, one asks the person, both report, the digest wakes it, it settles. */
/** The two Fins' Threads. */
const FIN_A = "7b1e4c2a-3d5f-4a6b-9c8d-1e2f3a4b5c6d"
const FIN_B = "8c2f5d3b-4e6a-4b7c-8d9e-2f3a4b5c6d7e"

/** The note Mako keeps on a Fin whose start passed over a model its harness doesn't list (`resolveFinTuning`). */
const TUNED = "The model of the Thread that started it, claude-sonnet-9, isn't listed by Claude Code anymore: it runs on Claude Opus 5.5 instead."

function leadWithTwoFins(): Owner {
  const owner = new Owner(CONVERSATION, "claude")
  const fin = (thread: string, name: string, state: NonNullable<NativeAgent["child"]>["state"]): NativeAgent => ({
    nativeId: `fin:${thread}`, title: name, model: "claude-opus-5-5", state: { kind: "working" }, bindingId: "binding-1", provider: "claude", observedAt: START,
    child: { thread, name, origin: "started", state },
    // ui-test was started for its lead's model, which Claude Code doesn't list: it runs on the next layer's.
    ...(thread === FIN_B && { runsOn: { model: "Claude Opus 5.5", note: TUNED } }),
  })
  const roster = (agents: NativeAgent[]) => {
    owner.nativeAgents = { agents, limited: false }
  }
  const report = (child: string, name: string, summary: string): Notice => ({
    id: `notice:${child}:1`, label: `"${name}" (Claude)`, fin: { name, harness: "claude" }, from: `session-${child}`,
    report: { id: `report:${child}:1`, child: ThreadIdSchema.parse(child), status: "done", summary, ownerGeneration: 1, at: START },
  })
  owner.session = { ...owner.session, status: "running", usage: { tokens: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, cost: { amount: 0.01, currency: "USD" } } }
  let request: LiveRequest = { id: "request-1", text: "Fix the two flaky tests, one Fin each", attachments: [], status: "dispatching", usageFrom: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: { amount: 0, currency: "USD" } } }
  owner.setRequest(request)
  owner.updates([{ kind: "user", text: request.text, requestId: request.id }, { kind: "text", text: "I'll start a Fin for each test." }])
  owner.flush()
  owner.updates([{ kind: "tool", id: "call-1", name: "mcp__mako__agents_start", title: "Start Fins", status: "in_progress", input: '{"agents":[{"name":"api-test"},{"name":"ui-test"}]}' }])
  owner.flush()
  roster([fin(FIN_A, "api-test", { kind: "starting", step: "launching" }), fin(FIN_B, "ui-test", { kind: "starting", step: "launching" })])
  owner.updates([{ kind: "tool-update", id: "call-1", status: "completed", output: "Started api-test and ui-test" }, { kind: "text", text: "Both Fins are at work; I'll hear from them." }])
  owner.flush()
  owner.session = { ...owner.session, status: "ready", usage: { tokens: { input: 3000, output: 300, cacheRead: 0, cacheWrite: 0 }, cost: { amount: 0.03, currency: "USD" } } }
  request = settleRequest(request, owner.session, false)
  owner.setRequest(request)
  roster([fin(FIN_A, "api-test", { kind: "working" }), fin(FIN_B, "ui-test", { kind: "working" })])
  owner.flush()
  roster([fin(FIN_A, "api-test", { kind: "blocked", question: "Delete the stale fixture, or rewrite it?", on: "person", ask: { kind: "question", id: "ask-fin-a-1", options: [{ label: "Delete it" }, { label: "Rewrite it" }] } }), fin(FIN_B, "ui-test", { kind: "working" })])
  owner.flush()
  roster([fin(FIN_A, "api-test", { kind: "working" }), fin(FIN_B, "ui-test", { kind: "working" })])
  owner.flush()
  const digest: LiveRequest = { id: "request-digest", text: "Your Fins reported: api-test finished; ui-test finished.", attachments: [], status: "queued", actor: { kind: "agent", session: SessionIdSchema.parse("0f3c1a52-7d4e-4b9a-8c21-5e6f7a8b9c0d") }, digest: { notices: [report(FIN_A, "api-test", "## Done\n\nThe API test waited on a fixed port; it takes a free one now.\n\nDetails follow."), report(FIN_B, "ui-test", "The UI test raced the toast; it waits for it now.")] } }
  owner.setRequest(digest)
  roster([fin(FIN_A, "api-test", { kind: "ended", outcome: "done" }), fin(FIN_B, "ui-test", { kind: "ended", outcome: "done" })])
  owner.flush()
  let woke: LiveRequest = { ...digest, status: "dispatching", usageFrom: { tokens: { input: 3000, output: 300, cacheRead: 0, cacheWrite: 0 }, cost: { amount: 0.03, currency: "USD" } } }
  owner.session = { ...owner.session, status: "running" }
  owner.setRequest(woke)
  owner.updates([{ kind: "user", text: woke.text, requestId: woke.id }])
  owner.flush()
  owner.updates([{ kind: "text", text: "Both tests are fixed: the API test takes a free port, the UI test waits for the toast.", phase: "final_answer" }])
  owner.flush()
  owner.session = { ...owner.session, status: "ready", usage: { tokens: { input: 4000, output: 400, cacheRead: 0, cacheWrite: 0 }, cost: { amount: 0.045, currency: "USD" } } }
  woke = settleRequest(woke, owner.session, false)
  owner.setRequest(woke)
  owner.updates([{ kind: "user", text: woke.text, requestId: woke.id }])
  owner.flush()
  return owner
}

async function golden(where: string, file: string, events: RunEvent[]): Promise<void> {
  const text = `${JSON.stringify({ about: where, events }, null, 1)}\n`
  if (options.update || !existsSync(file)) {
    if (!options.update) fail(where, `has no golden fixture; run with --update and review ${file}`)
    else {
      await mkdir(join(file, ".."), { recursive: true })
      await writeFile(file, text)
    }
    return
  }
  const expected = JSON.parse(await readFile(file, "utf8")).events
  if (!isDeepStrictEqual(expected, JSON.parse(JSON.stringify(events)))) fail(where, `differs from ${file}; run with --update and review the diff`)
}

/** What every run's events hold, whatever made them. */
function checkCommon(where: string, log: RunLogEntry[], events: RunEvent[]): void {
  for (const event of events) {
    const parsed = RunEventSchema.safeParse(event)
    if (!parsed.success) fail(where, `event ${event.type} at ${event.seq} isn't the schema's: ${parsed.error.message.slice(0, 300)}`)
    if (!RUN_EVENT_TYPES.includes(event.type)) fail(where, `${event.type} isn't a listed type`)
    if (event.run !== RUN) fail(where, `event ${event.type} names run ${event.run}`)
  }
  // Whole, compact, mixed: one stream.
  for (const [index, event] of events.entries()) if (index && event.seq < events[index - 1]!.seq) fail(where, "events go back in the log")
  // A reader resuming at any event's cursor reads the rest: nothing missed, nothing twice.
  const projection = new RunProjection({ run: RUN })
  const all = log.flatMap((entry) => eventsWithCursors(projection.project(entry), undefined))
  for (const [index, { id }] of all.entries()) {
    const cursor = readRunEventCursor(id)
    assert.ok(cursor, `${id} reads as a cursor`)
    const rest = runEventsAfter(log, cursor, { run: RUN })
    if (!isDeepStrictEqual(rest, all.slice(index + 1))) {
      fail(where, `resuming after ${id} reads ${rest.length} events, not the ${all.length - index - 1} after it`)
      break
    }
  }
  const head = runEventsAfter(log, { after: 0, taken: 0 }, { run: RUN })
  if (head.length !== all.length) fail(where, "a reader from the start misses events")
}

const tally = new Map<string, number>()
const kindDisagreements: string[] = []
/** Calls the projection reads as `other` that Mako's vocabularies name: said, not failed, since `other` is never wrong. */
const unread: string[] = []

for (const harness of (await readdir(FIXTURE_ROOT)).sort()) {
  for (const scenario of SCENARIOS) {
    const folder = join(FIXTURE_ROOT, harness, "pairs", scenario)
    if (!existsSync(join(folder, "capture.jsonl"))) continue
    const where = `${harness}/${scenario}`
    const recording = await readRecording(join(folder, "capture.jsonl"))
    const owner = ownerOf(harness, recording)
    const logs = (["whole", "compact", "mixed"] as const).map((form) => logOf(owner, form))
    const events = projectRunEvents(logs[0]!, { run: RUN, conversations: (id) => id === CONVERSATION })
    const thread = projectRunEvents(logs[0]!, { run: RUN })
    for (const [index, form] of (["compact", "mixed"] as const).entries())
      if (!isDeepStrictEqual(projectRunEvents(logs[index + 1]!, { run: RUN, conversations: (id) => id === CONVERSATION }), events)) fail(where, `the log written ${form} reads otherwise than written whole`)
    // The Thread's other conversation is its own; following every conversation adds only its turn.
    if (thread.filter((event) => event.turn === "other-1").length === 0) fail(where, "following the whole Thread drops its other conversation")
    checkCommon(where, logs[0]!, events)
    await golden(where, join(GOLDEN, harness, `${scenario}.json`), events)
    for (const event of events) tally.set(event.type, (tally.get(event.type) ?? 0) + 1)

    // The sequence every harness gives.
    const types = events.map((event) => event.type)
    const starts = events.filter((event) => event.type === "turn.started")
    const ends = events.filter((event) => event.type === "turn.completed")
    if (types[0] !== "turn.started") fail(where, `begins with ${types[0]}, not turn.started`)
    if (!starts.length || starts.length !== ends.length) fail(where, `${starts.length} turns start and ${ends.length} end`)
    // A harness that reported no tokens or cost (Cursor's stopped call reads only its context) leaves a turn's spend unknown.
    const metered = owner.session.usage?.tokens !== undefined || owner.session.usage?.cost !== undefined
    for (const end of ends) if (end.type === "turn.completed" && metered && end.spend.usd === null && !end.spend.tokens) fail(where, "a turn ends with no spend")
    const calls = owner.blocks.filter((block) => block.type === "tool")
    const started = events.filter((event) => event.type === "tool.started")
    const completed = events.filter((event) => event.type === "tool.completed")
    if (calls.length && !started.length) fail(where, `the host drew ${calls.length} calls and no tool.started came`)
    if (new Set(started.map((event) => event.type === "tool.started" && event.tool)).size !== new Set(completed.map((event) => event.type === "tool.completed" && event.tool)).size) fail(where, "a started call never ends")
    if (owner.lines.some((line) => line.whole.includes('"permissions":[{')) && (!types.includes("ask.opened") || !types.includes("ask.closed"))) fail(where, "an approval opened and the events don't say it opened and closed")
    for (const [index, type] of types.entries()) if (type === "tool.completed" && !types.slice(0, index).includes("tool.started")) fail(where, "a call ends before it starts")
    if (types.at(-1) !== "run.status") fail(where, `ends with ${types.at(-1)}, not the run's status`)
    // Each message's last whole text is what the host's own reduction holds.
    const finals = new Map<string, string>()
    for (const event of events) if (event.type === "message.completed") finals.set(event.message, event.text)
    const deltas = new Map<string, string>()
    for (const event of events) if (event.type === "message.delta") deltas.set(event.message, event.replace ? event.text : (deltas.get(event.message) ?? "") + event.text)
    const texts = owner.blocks.filter((block) => block.type === "text" && block.text.trim()).map((block) => block.type === "text" ? block.text : "")
    // A turn stopped before its model said anything (Cursor 1.7.0's stopped-shell on claude-haiku-5-5 calls the shell
    // first, in every take) has nothing to stream; one the host holds words of streams them.
    if (texts.length && !types.includes("message.delta")) fail(where, "no message streams")
    const said = [...finals.values()]
    if (!isDeepStrictEqual(said, texts)) fail(where, `messages read ${JSON.stringify(said).slice(0, 300)}, the host holds ${JSON.stringify(texts).slice(0, 300)}`)
    for (const [message, text] of deltas) if (finals.has(message) && finals.get(message) !== text) fail(where, `message ${message}'s deltas add up to other text than its completion`)
    // Each call's kind, as the projection reads it from the call alone, against Mako's vocabularies.
    for (const block of calls) {
      if (block.type !== "tool") continue
      const ours = describeTool({ harness, name: block.name, title: block.title, toolKind: block.toolKind, input: block.input }).kind
      const theirs = identifyTool({ harness, name: block.name, title: block.title, acpKind: block.toolKind, input: block.input }).kind
      if (ours === "other" && theirs !== "other") unread.push(`${where}: ${block.name ?? block.title} (${theirs})`)
      if (ours !== theirs && ours !== "other" && !(ours === "edit" && theirs === "write") && !(ours === "plan" && theirs === "plan-exit") && !(ours === "search" && theirs === "find")) kindDisagreements.push(`${where}: ${block.name ?? block.title} reads ${ours}, Mako's vocabulary says ${theirs}`)
    }
  }
}

// A lead with two Fins, on its own Thread's log.
{
  const where = "fins/lead-with-two-fins"
  const owner = leadWithTwoFins()
  const log = logOf(owner, "mixed")
  const events = projectRunEvents(log, { run: RUN, conversations: (id) => id === CONVERSATION })
  checkCommon(where, log, events)
  await golden(where, join(GOLDEN, "fins", "lead-with-two-fins.json"), events)
  const types = events.map((event) => event.type)
  const want = ["turn.started", "fin.started", "fin.started", "turn.completed", "fin.asked", "fin.reported", "fin.reported", "fin.ended", "fin.ended", "turn.started", "turn.completed"]
  let at = 0
  for (const type of types) if (type === want[at]) at++
  if (at !== want.length) fail(where, `reads ${types.join(", ")}; wants ${want.join(", ")} in order`)
  const woke = events.filter((event) => event.type === "turn.started")
  if (woke.length !== 2 || woke[0]!.type !== "turn.started" || woke[0]!.cause !== "message" || woke[1]!.type !== "turn.started" || woke[1]!.cause !== "fins") fail(where, "the digest's turn isn't the Fins'")
  const reported = events.filter((event) => event.type === "fin.reported")
  const lines = reported.map((event) => (event.type === "fin.reported" ? event.line : ""))
  const notices = owner.requests.flatMap((request) => request.digest?.notices ?? [])
  if (!isDeepStrictEqual(lines, notices.map((notice) => digestLine(notice.report.summary, notice.report.status)))) fail(where, `reports read ${JSON.stringify(lines)}, not their reports' lines`)
  const statuses = events.filter((event) => event.type === "run.status").map((event) => (event.type === "run.status" ? `${event.status}${event.waiting ? `:${event.waiting.on}` : ""}` : ""))
  const wantStatus = ["running", "running:fins", "needs_input:answer", "running:fins", "running", "completed"]
  if (!isDeepStrictEqual(statuses, wantStatus)) fail(where, `statuses read ${statuses.join(" > ")}; want ${wantStatus.join(" > ")}`)
  // A Fin that runs on another model than it was started for says so, as it starts and on the projection's Fins.
  const tuned = events.flatMap((event) => (event.type === "fin.started" ? [[event.name, event.tuned ?? null]] : []))
  if (!isDeepStrictEqual(tuned, [["api-test", null], ["ui-test", TUNED]])) fail(where, `fin.started reads ${JSON.stringify(tuned)}`)
  const projection = new RunProjection({ run: RUN, conversations: (id) => id === CONVERSATION })
  for (const entry of log) projection.project(entry)
  const facts = Object.fromEntries(projection.fins())
  if (!isDeepStrictEqual(facts, { [FIN_A]: { name: "api-test", model: "claude-opus-5-5" }, [FIN_B]: { name: "ui-test", model: "claude-opus-5-5", tuned: TUNED } })) fail(where, `its Fins read ${JSON.stringify(facts)}`)
}

// A gap in the log, a batch too large to carry, and the projection's own masking of a call's input.
{
  const where = "lost-and-masked"
  const owner = new Owner(CONVERSATION, "codex")
  owner.session = { ...owner.session, status: "running" }
  owner.setRequest({ id: "request-1", text: "deploy", attachments: [], status: "dispatching" })
  owner.updates([{ kind: "user", text: "deploy", requestId: "request-1" }, { kind: "tool", id: "c1", name: "exec_command", title: "Run curl", status: "in_progress", input: JSON.stringify({ cmd: ["bash", "-lc", "curl -H 'Authorization: Bearer abcdef0123456789' https://example.com/deploy?token=s3cr3t"] }) }])
  owner.flush()
  const log = logOf(owner, "whole")
  log.push({ seq: log.length + 1, at: new Date(START).toISOString(), text: '{"type":"lost","reason":"The Thread object stopped before this event was stored"}' })
  log.push({ seq: log.length + 1, at: new Date(START).toISOString(), text: runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: CONVERSATION, revision: 9, epoch: "epoch", updates: [], historyChanged: true } })).slice(0, -1) })
  const events = projectRunEvents(log, { run: RUN })
  const lost = events.filter((event) => event.type === "lost").map((event) => (event.type === "lost" ? event.reason : ""))
  if (!isDeepStrictEqual(lost, ["not-stored", "too-large"])) fail(where, `lost reads ${lost.join(", ")}`)
  const call = events.find((event) => event.type === "tool.started")
  if (call?.type !== "tool.started" || call.kind !== "shell" || /abcdef0123456789|s3cr3t/.test(JSON.stringify(call))) fail(where, `the call reads ${JSON.stringify(call)}`)
  checkCommon(where, log, events)
}

if (kindDisagreements.length) fail("tool kinds", `the projection's kinds disagree with Mako's vocabularies:\n    ${kindDisagreements.join("\n    ")}`)
if (unread.length) console.log(`Read as other, which Mako's vocabularies name: ${unread.join("; ")}`)
if (failures.length) {
  console.error(`\n${failures.join("\n\n")}\n`)
  process.exit(1)
}
console.log(`PASS: ${[...tally.values()].reduce((sum, count) => sum + count, 0)} events from every harness's recordings (${[...tally].map(([type, count]) => `${type} ${count}`).join(", ")}) read the same whole, compact and mixed, resume at every cursor, and match their golden fixtures; a lead with two Fins reads its Fins' starts, question, reports and ends, and the digest's turn`)

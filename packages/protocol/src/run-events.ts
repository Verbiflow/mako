import { z } from "zod"
import { RunStatusSchema, type RunStatus, type Waiting, WaitingSchema } from "./public-api.js"

/**
 * A run's public event stream (v1): what a program that started a run through Mako's API reads of it, as Server-Sent
 * Events or a long poll's page, the same whichever harness ran it.
 *
 * It's projected from the run's Thread log, whose entries are Mako's own live batches (`LiveBatch` in the host, written
 * whole or in the compact live form, `live-form.ts`). Those change between Mako's builds; this doesn't, apart from
 * adding: a field or an event type is only ever added within a version, and a reader skips what it doesn't know.
 * Whatever of the log isn't one of these events (another conversation's batch, a roster, a goal, a host's own event, a
 * field this build doesn't read) is dropped, never passed through.
 *
 * Every event carries `seq`, the log entry it was projected from, `at`, when the log took that entry, `run`, and
 * `turn`, the turn it belongs to (the request Mako sent its harness, or null outside any turn). One log entry can make
 * several events, so the place a reader resumes from is a cursor (`runEventCursor`): the entry's number on its last
 * event, and `<seq>:<index>` on those before it.
 *
 * What a tool call's input says is summarized (`ToolSummary`), never passed whole: a title and one short line, with
 * file contents left out and anything that looks like a credential masked. The model's reasoning is sent only when the
 * reader may read it (`reasoning`).
 */
export const RUN_EVENTS_VERSION = 1


/** The kinds a tool call is read as, the same for every harness. */
export const RUN_TOOL_KINDS = ["shell", "read", "edit", "write", "delete", "move", "search", "web-fetch", "web-search", "agent", "todo", "plan", "question", "think", "mcp", "other"] as const
export const RunToolKindSchema = z.enum(RUN_TOOL_KINDS)
export type RunToolKind = z.infer<typeof RunToolKindSchema>

/** What a turn spent: USD where its harness reported it or Mako priced it (`estimated`), and its tokens where known. */
export const RunSpendSchema = z.lazy(() => z.object({
  usd: z.number().nonnegative().nullable(),
  estimated: z.boolean(),
  harness: z.string().optional(),
  model: z.string().optional(),
  tokens: z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cache_read: z.number().nonnegative(),
    cache_write: z.number().nonnegative(),
    reasoning: z.number().nonnegative().optional(),
  }).optional(),
}))
export type RunSpend = z.infer<typeof RunSpendSchema>

export const RunAskOptionSchema = z.lazy(() => z.object({ id: z.string(), label: z.string(), kind: z.string().optional() }))
export const RunAskQuestionSchema = z.lazy(() => z.object({
  id: z.string(),
  header: z.string(),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string() })),
  /** The answer may be words of the reader's own besides the options. */
  other: z.boolean(),
  /** The answer is a secret, which the person types; a program never sees one. */
  secret: z.boolean(),
}))

const common = {
  v: z.literal(RUN_EVENTS_VERSION),
  seq: z.number().int().positive(),
  at: z.iso.datetime(),
  run: z.string(),
  turn: z.string().nullable(),
}

export const RunEventSchema = z.lazy(() => z.discriminatedUnion("type", [
  z.object({ ...common, type: z.literal("run.status"), status: RunStatusSchema, waiting: WaitingSchema.optional() }),
  /**
   * A turn began: for a message (the run's prompt, or one sent on), for its Fins (a digest of their reports woke the
   * lead), or by its harness on its own (`harness`).
   */
  z.object({ ...common, type: z.literal("turn.started"), cause: z.enum(["message", "fins", "harness"]), harness: z.string().optional(), model: z.string().optional() }),
  /** More of a message's text. `replace`: the harness restated it, and `text` is the whole of it now. */
  z.object({ ...common, type: z.literal("message.delta"), message: z.string(), text: z.string(), replace: z.literal(true).optional() }),
  /**
   * A message's whole text, once the next thing the agent did began, or its turn ended. A harness that restates a
   * message after can send it again; the last one holds. `phase`: `final` for the turn's answer, `commentary` for a note
   * on its progress, where the harness says which.
   */
  z.object({ ...common, type: z.literal("message.completed"), message: z.string(), text: z.string(), phase: z.enum(["commentary", "final"]).optional() }),
  z.object({ ...common, type: z.literal("reasoning.delta"), message: z.string(), text: z.string(), replace: z.literal(true).optional() }),
  z.object({ ...common, type: z.literal("tool.started"), tool: z.string(), name: z.string(), kind: RunToolKindSchema, title: z.string(), input: z.string() }),
  z.object({
    ...common,
    type: z.literal("tool.completed"),
    tool: z.string(),
    name: z.string(),
    kind: RunToolKindSchema,
    title: z.string(),
    input: z.string(),
    outcome: z.enum(["completed", "failed", "canceled"]),
  }),
  z.object({
    ...common,
    type: z.literal("ask.opened"),
    ask: z.string(),
    kind: z.enum(["approval", "question"]),
    title: z.string(),
    detail: z.string().optional(),
    options: z.array(RunAskOptionSchema),
    questions: z.array(RunAskQuestionSchema),
  }),
  /** `answered`: someone answered it; `withdrawn`: it went without an answer (the turn ended, its process went). */
  z.object({ ...common, type: z.literal("ask.closed"), ask: z.string(), outcome: z.enum(["answered", "withdrawn"]) }),
  /** A file the agent sent or a call made, by name and type; the run's result holds where to fetch it. */
  z.object({ ...common, type: z.literal("artifact.added"), name: z.string(), mime: z.string(), tool: z.string().optional() }),
  z.object({
    ...common,
    type: z.literal("turn.completed"),
    outcome: z.enum(["completed", "failed", "stopped", "limited"]),
    error: z.object({ code: z.string(), detail: z.string() }).optional(),
    spend: RunSpendSchema,
  }),
  /** Where the run stands after a turn: how it went, its last answer, and what all its turns spent so far. */
  z.object({
    ...common,
    type: z.literal("run.result"),
    outcome: z.enum(["completed", "failed", "stopped", "limited"]),
    reply: z.string().nullable(),
    spend: RunSpendSchema,
  }),
  /**
   * A Fin the run's agent started, by its own run ID (its Thread), under which `GET /v1/runs/:fin/events` streams it:
   * the lead's stream says only its start, its reports, its questions and its end.
   */
  z.object({
    ...common, type: z.literal("fin.started"), fin: z.string(), name: z.string(), model: z.string().optional(), place: z.string().optional(),
    /**
     * Why it runs on another model than the one it was started for, as Mako said when it started it: a choice its
     * harness no longer lists was passed over for the next (`resolveFinTuning`). Absent where it runs on what it was
     * asked to, and from a stream recorded before it was said.
     */
    tuned: z.string().optional(),
  }),
  /** A Fin's report as it reached its lead, in the words of the line its lead's digest gives it. */
  z.object({ ...common, type: z.literal("fin.reported"), fin: z.string(), name: z.string(), status: z.enum(["progress", "done", "blocked", "needs-input", "failed"]), line: z.string() }),
  /**
   * A Fin waits on a question, by its `ask` ID, which `POST /v1/runs/:run/answer` answers where `decides` is `person` or
   * `approval`; its lead answers one it decides (`lead`).
   */
  z.object({ ...common, type: z.literal("fin.asked"), fin: z.string(), name: z.string(), ask: z.string(), question: z.string(), decides: z.enum(["lead", "person", "approval"]) }),
  z.object({ ...common, type: z.literal("fin.ended"), fin: z.string(), name: z.string(), outcome: z.enum(["done", "failed", "stopped"]) }),
  /** Something of the run can't be read from its log: entries that were never stored, or one too large to carry. */
  z.object({ ...common, type: z.literal("lost"), reason: z.enum(["not-stored", "too-large"]) }),
  z.object({ ...common, type: z.literal("error"), code: z.string(), detail: z.string() }),
]))
export type RunEvent = z.infer<typeof RunEventSchema>
export type RunEventType = RunEvent["type"]
export const RUN_EVENT_TYPES = ["run.status", "turn.started", "message.delta", "message.completed", "reasoning.delta", "tool.started", "tool.completed", "ask.opened", "ask.closed", "artifact.added", "turn.completed", "run.result", "fin.started", "fin.reported", "fin.asked", "fin.ended", "lost", "error"] as const satisfies readonly RunEventType[]

/** One entry of a Thread's log as the projection reads it: its number, when it was taken, and its text as written. */
export type RunLogEntry = { seq: number; at: string; text: string }

/** What a tool call is, as a reader sees it: its kind, a title, and one short line of what it was given. */
export type ToolSummary = { kind: RunToolKind; title: string; input: string }

/** A call as the log has it so far, for a `ToolDescriber`: the harness's name and title for it, ACP's kind, its input as text. */
export type ToolCallSeen = { harness: string | undefined; name: string | undefined; title: string | undefined; toolKind: string | undefined; input: string | undefined }

/**
 * Says what a call is. The default reads only what the call itself says (ACP's kind, its arguments' usual names); a
 * reader that has Mako's harness vocabularies (`identifyTool`) can pass its own, whose kind and title it maps here.
 */
export type ToolDescriber = (call: ToolCallSeen) => ToolSummary

export type RunProjectionOptions = {
  /** The run's ID, its Thread's, which every event carries. */
  run: string
  /**
   * Which of the Thread's conversations the run follows: every one by default, since a harness switch, a move or a
   * continue can go on in another.
   */
  conversations?: (conversation: string) => boolean
  /** Whether the reader may read the model's reasoning (`reasoning.delta`). */
  reasoning?: boolean
  describeTool?: ToolDescriber
}

// What the projection reads of a log entry. Every schema keeps only the fields it names, so whatever else a batch carries
// is dropped as it's read, and a field written in a shape this build doesn't know drops the entry's part that holds it.

/** Each list a batch carries is read item by item: an item this build can't read is left out, never the whole batch. */
function itemsOf<Item extends z.ZodType>(item: Item) {
  return z.array(z.unknown()).transform((values) => values.flatMap((value) => {
    const read = item.safeParse(value)
    return read.success ? [read.data] : []
  }))
}

const Str = z.string()
const OptStr = z.string().optional().catch(undefined)
const OptNum = z.number().optional().catch(undefined)

const AttachmentRead = z.lazy(() => z.object({ name: z.string(), mimeType: z.string() }))
const UpdateRead = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), requestId: OptStr, steeringFor: OptStr, messageId: OptStr }),
  z.object({ kind: z.enum(["text", "thinking"]), text: Str, id: OptStr, replace: z.boolean().optional().catch(undefined), phase: OptStr }),
  z.object({ kind: z.literal("more"), text: Str }),
  z.object({ kind: z.literal("attachment"), attachment: AttachmentRead }),
  z.object({
    kind: z.literal("tool"),
    id: Str,
    title: OptStr,
    name: OptStr,
    toolKind: OptStr,
    status: OptStr,
    input: OptStr,
    attachments: z.array(AttachmentRead).optional().catch(undefined),
  }),
  z.object({
    kind: z.literal("tool-update"),
    id: Str,
    title: OptStr,
    status: OptStr,
    input: OptStr,
    inputAppend: OptStr,
    attachments: z.array(AttachmentRead).optional().catch(undefined),
  }),
  z.object({ kind: z.literal("provider-turn") }),
  z.object({ kind: z.literal("event"), limit: z.object({ resetsAt: OptNum }).optional().catch(undefined) }),
  z.object({ kind: z.literal("retract"), ids: z.array(Str) }),
  z.object({ kind: z.enum(["plan", "proposed-plan"]) }),
]))
type UpdateRead = z.infer<typeof UpdateRead>

const SpendRead = z.lazy(() => z.object({
  provider: OptStr,
  model: OptStr,
  cost: OptNum,
  estimate: z.object({ amount: z.number() }).optional().catch(undefined),
  tokens: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number(), reasoning: OptNum }).optional().catch(undefined),
}))
type SpendRead = z.infer<typeof SpendRead>

const NoticeRead = z.lazy(() => z.object({
  id: Str,
  fin: z.object({ name: Str }),
  report: z.object({ child: Str, status: z.enum(["progress", "done", "blocked", "needs-input", "failed"]), summary: Str }),
  quiet: z.unknown().optional(),
  unanswered: z.unknown().optional(),
  collision: z.unknown().optional(),
  scopeDrift: z.unknown().optional(),
}))
const RequestFields = {
  status: OptStr,
  error: OptStr,
  failure: OptStr,
  spend: SpendRead.optional().catch(undefined),
  wake: z.object({ at: z.number() }).optional().catch(undefined),
  digest: z.object({ notices: itemsOf(NoticeRead) }).optional().catch(undefined),
}
const RequestRead = z.lazy(() => z.object({ id: Str, ...RequestFields }))
type RequestRead = z.infer<typeof RequestRead>
const RequestPatchRead = z.lazy(() => z.object({ id: Str, set: z.object(RequestFields).partial().optional().catch(undefined), unset: z.array(Str).optional().catch(undefined) }))

const SessionRead = z.lazy(() => z.object({ status: OptStr, harness: OptStr, error: OptStr, lastStop: OptStr, settings: z.object({ model: z.string().nullable().optional().catch(undefined) }).optional().catch(undefined) }).partial())
type SessionRead = z.infer<typeof SessionRead>

const OptionRead = z.lazy(() => z.object({ optionId: Str, name: Str, kind: OptStr }))
const QuestionRead = z.lazy(() => z.object({
  id: Str,
  header: Str,
  question: Str,
  isSecret: z.boolean(),
  allowOther: z.boolean(),
  options: z.array(z.object({ label: Str, description: Str })),
}))
const PermissionRead = z.lazy(() => z.object({ id: Str, title: Str, detail: OptStr, options: z.array(OptionRead), questions: z.array(QuestionRead).optional().catch(undefined) }))
const NativeQuestionRead = z.lazy(() => z.object({
  id: Str,
  dismissed: z.boolean().optional().catch(undefined),
  retired: z.boolean().optional().catch(undefined),
  answered: z.array(Str).optional().catch(undefined),
  native: z.object({ questions: z.array(QuestionRead) }),
}))
const AgentAskRead = z.lazy(() => z.object({ id: Str, want: z.object({ kind: Str }) }))
/** A Fin as its lead's roster lists it (`NativeAgent.child`); the roster's other entries are the harness's own subagents. */
const FinRead = z.object({
  title: Str,
  model: OptStr,
  /** What it runs on in words, and why where it isn't what it was started for (`FinTuningWords` and its `note`). */
  runsOn: z.object({ note: OptStr }).optional().catch(undefined),
  child: z.object({
    thread: Str,
    name: OptStr,
    place: OptStr,
    state: z.object({
      kind: Str,
      outcome: z.enum(["done", "failed", "stopped"]).optional().catch(undefined),
      question: OptStr,
      on: z.enum(["lead", "person", "approval"]).optional().catch(undefined),
      ask: z.object({ id: Str }).optional().catch(undefined),
    }).optional().catch(undefined),
  }),
})
type FinRead = z.infer<typeof FinRead>
const ControlRead = z.lazy(() => z.object({ questions: z.array(NativeQuestionRead).optional().catch(undefined), asks: z.array(AgentAskRead).optional().catch(undefined) }))

const BatchRead = z.object({
  id: Str,
  form: OptNum,
  historyChanged: z.boolean().optional().catch(undefined),
  updates: itemsOf(UpdateRead).catch([]),
  session: SessionRead.optional().catch(undefined),
  sessionChanges: SessionRead.optional().catch(undefined),
  sessionCleared: z.array(Str).optional().catch(undefined),
  requests: itemsOf(RequestRead).optional().catch(undefined),
  requestChanges: itemsOf(RequestRead).optional().catch(undefined),
  requestPatches: itemsOf(RequestPatchRead).optional().catch(undefined),
  permissions: itemsOf(PermissionRead).optional().catch(undefined),
  control: ControlRead.optional().catch(undefined),
  harnessTurns: itemsOf(z.object({ kind: Str, spend: SpendRead })).optional().catch(undefined),
  nativeAgents: z.object({ agents: itemsOf(FinRead) }).optional().catch(undefined),
})
type BatchRead = z.infer<typeof BatchRead>

/** The keys of the notice that stands for a batch too large to carry (`historyChangedNotice`): nothing else. */
const NOTICE_KEYS = new Set(["id", "revision", "epoch", "updates", "historyChanged"])

/** A log entry as the projection reads it, by how it begins, so a batch of a conversation it doesn't follow is never parsed. */
type EntryRead = { kind: "batch"; batch: BatchRead; notice: boolean } | { kind: "lost" } | { kind: "other" }

const LOST_START = '{"type":"lost"'
const COMPACT_START = '{"type":"live-batch","batch":{"id":"'
const WHOLE_START = '{"channel":"event","type":"live-batch","conversation":"'

const LineRead = z.lazy(() => z.object({ payload: z.object({ batch: z.record(z.string(), z.unknown()) }) }))
const CompactRead = z.lazy(() => z.object({ batch: z.record(z.string(), z.unknown()) }))

type RawBatch = z.infer<typeof CompactRead>["batch"]

/** The entry's batch, before it's read: undefined for text that isn't JSON of the form it began as. */
function rawBatch(text: string, whole: boolean): RawBatch | undefined {
  try {
    const json = JSON.parse(text)
    return whole ? LineRead.safeParse(json).data?.payload.batch : CompactRead.safeParse(json).data?.batch
  } catch {
    return undefined
  }
}

function readEntry(text: string, follows: (conversation: string) => boolean): EntryRead {
  if (text.startsWith(LOST_START)) return { kind: "lost" }
  const whole = text.startsWith(WHOLE_START)
  if (!whole && !text.startsWith(COMPACT_START)) return { kind: "other" }
  const start = whole ? WHOLE_START.length : COMPACT_START.length
  const end = text.indexOf('"', start)
  if (end < 0 || !follows(text.slice(start, end))) return { kind: "other" }
  const raw = rawBatch(text, whole)
  const batch = raw && BatchRead.safeParse(raw).data
  if (!raw || !batch) return { kind: "other" }
  const notice = batch.historyChanged === true && batch.updates.length === 0 && Object.keys(raw).every((key) => NOTICE_KEYS.has(key))
  return { kind: "batch", batch, notice }
}

/** A message of the turn as the projection holds it: its public id, its text so far, and whether it was sent whole. */
type HeldMessage = { message: string; kind: "text" | "thinking"; text: string; phase: string | undefined; completed: string | undefined }
type HeldTool = {
  tool: string
  name: string | undefined
  title: string | undefined
  toolKind: string | undefined
  input: string
  status: string | undefined
  started: boolean
  done: boolean
  /** The files its result attached that were said, by name and type: a later update restates the list whole. */
  artifacts: Set<string>
}
type ToolEvent = Extract<RunEvent, { type: "tool.started" | "tool.completed" }>
/** The last block of the conversation, which a compact `more` and an update without an id go on. */
type LastBlock = { kind: "text" | "thinking"; held: HeldMessage } | { kind: "user"; messageId: string | undefined } | { kind: "other" }
type OpenAsk = { kind: "approval" | "question"; title: string }
type Turn = { id: string; cause: "message" | "harness" | "fins"; conversation: string; limitedUntil: number | undefined; open: boolean }
type AskSeen = OpenAsk & { detail?: string; options: z.infer<typeof RunAskOptionSchema>[]; questions: z.infer<typeof RunAskQuestionSchema>[] }
type Outcome = "completed" | "failed" | "stopped" | "limited"

const TERMINAL = new Set(["completed", "failed", "interrupted", "uncertain", "canceled"])

/** A call has ended once its status says so, however its harness spells it (`liveToolFinished`). */
function finished(status: string | undefined): boolean {
  return status !== undefined && (status === "failed" || /cancel|complete|done/i.test(status))
}

/** One conversation of the Thread as the projection holds it; a harness switch, a move or a continue can start another. */
type Conversation = {
  id: string
  session: SessionRead
  requests: Map<string, RequestRead>
  named: Map<string, HeldMessage>
  messages: HeldMessage[]
  tools: Map<string, HeldTool>
  last: LastBlock
  error: string | undefined
}

/** A Fin of the run as its lead's roster last said it. */
type HeldFin = { name: string; state: string; ask: string | undefined; ended: boolean; model?: string; tuned?: string }

/** A Fin's model and why it runs on it, as its lead's roster says them last (`RunProjection.fins`). */
export interface RunFinFacts {
  name: string
  model?: string
  tuned?: string
}

/**
 * A run's events from its Thread's log, one entry at a time, in order. Deterministic: the same entries give the same
 * events, so a reader resuming at any cursor reads what it would have read had it never left (`runEventsAfter`).
 */
export class RunProjection {
  readonly #run: string
  readonly #follows: (conversation: string) => boolean
  readonly #reasoning: boolean
  readonly #describe: ToolDescriber
  #seq = 0
  #at = ""
  #events: RunEvent[] = []
  /** This entry's call events, each with its call, said as of the entry's end (`#finishTools`). */
  #toolEvents: Array<[ToolEvent, HeldTool]> = []
  #conversations = new Map<string, Conversation>()
  #conv!: Conversation
  #turn: Turn | undefined
  #lastTurn: string | null = null
  #lastOutcome: Outcome | undefined
  #limitedUntil: number | undefined
  /** Open asks, by conversation and kind (`<conversation>\n<permission|control>\n<id>`). */
  #asks = new Map<string, OpenAsk>()
  #fins = new Map<string, HeldFin>()
  #reported = new Set<string>()
  #status: string | undefined
  #reply: string | null = null
  #spent = { usd: 0, estimated: false, known: false }

  constructor(options: RunProjectionOptions) {
    this.#run = options.run
    this.#follows = options.conversations ?? (() => true)
    this.#reasoning = options.reasoning === true
    this.#describe = options.describeTool ?? describeTool
  }

  /** Each Fin of the run's agent so far, by its run ID (its Thread): its name, its model and why it runs on it. */
  fins(): Map<string, RunFinFacts> {
    return new Map([...this.#fins].map(([thread, fin]) => [thread, { name: fin.name, ...(fin.model && { model: fin.model }), ...(fin.tuned && { tuned: fin.tuned }) }]))
  }

  /** The events `entry` makes, in order; none for an entry that isn't about this run. */
  project(entry: RunLogEntry): RunEvent[] {
    this.#seq = entry.seq
    this.#at = entry.at
    this.#events = []
    this.#toolEvents = []
    const read = readEntry(entry.text, this.#follows)
    if (read.kind === "lost") this.#emit({ type: "lost", reason: "not-stored" })
    else if (read.kind === "batch") {
      if (read.notice) this.#emit({ type: "lost", reason: "too-large" })
      else this.#batch(read.batch)
    }
    return this.#events
  }

  #batch(batch: BatchRead): void {
    let conv = this.#conversations.get(batch.id)
    if (!conv) {
      conv = { id: batch.id, session: {}, requests: new Map(), named: new Map(), messages: [], tools: new Map(), last: { kind: "other" }, error: undefined }
      this.#conversations.set(batch.id, conv)
    }
    this.#conv = conv
    const statusBefore = conv.session.status
    if (batch.session) conv.session = { ...batch.session }
    if (batch.sessionChanges) conv.session = { ...conv.session, ...batch.sessionChanges }
    for (const key of batch.sessionCleared ?? []) if (key === "status" || key === "harness" || key === "error" || key === "lastStop" || key === "settings") delete conv.session[key]
    const dispatched = this.#readRequests(batch)
    this.#readDigests()
    // A request sent with no words of its own (a compaction's) draws no prompt: its turn begins with the request.
    const prompted = new Set(batch.updates.flatMap((update) => (update.kind === "user" && update.requestId ? [update.requestId] : [])))
    for (const id of dispatched) if (!prompted.has(id) && !this.#turn?.open) this.#open(id, "message")
    for (const update of batch.updates) this.#update(update, batch.harnessTurns)
    for (const id of dispatched) if (!prompted.has(id) && this.#turn?.id !== id) this.#open(id, "message")
    this.#settle(statusBefore, batch.harnessTurns)
    if (batch.permissions !== undefined || batch.control !== undefined) this.#readAsks(batch)
    if (batch.nativeAgents) this.#readFins(batch.nativeAgents.agents)
    this.#readError()
    this.#finishTools()
    this.#readStatus()
  }

  /** Takes in the batch's requests; returns those it moved to `dispatching`, which begins a turn. */
  #readRequests(batch: BatchRead): string[] {
    const conv = this.#conv
    const before = new Map([...conv.requests].map(([id, request]) => [id, request.status]))
    if (batch.requests) conv.requests = new Map(batch.requests.map((request) => [request.id, request]))
    for (const request of batch.requestChanges ?? []) conv.requests.set(request.id, request)
    for (const patch of batch.requestPatches ?? []) {
      const held = conv.requests.get(patch.id)
      if (!held) continue
      const next: RequestRead = { ...held, ...patch.set }
      for (const key of patch.unset ?? []) if (key === "status" || key === "error" || key === "failure" || key === "spend" || key === "wake" || key === "digest") delete next[key]
      conv.requests.set(patch.id, next)
    }
    return [...conv.requests.values()].filter((request) => request.status === "dispatching" && before.get(request.id) !== "dispatching").map((request) => request.id)
  }

  /** Each Fin's report as its lead's queue took it, once: what woke the lead, or will, as the digest says it. */
  #readDigests(): void {
    for (const request of this.#conv.requests.values()) {
      for (const notice of request.digest?.notices ?? []) {
        if (this.#reported.has(notice.id) || notice.quiet || notice.unanswered || notice.collision || notice.scopeDrift) continue
        this.#reported.add(notice.id)
        this.#emit({ type: "fin.reported", fin: notice.report.child, name: notice.fin.name, status: notice.report.status, line: masked(digestLine(notice.report.summary, notice.report.status)) })
      }
    }
  }

  /** The lead's Fins as its roster says them: each one's start, its question to whoever decides, and its end. */
  #readFins(agents: FinRead[]): void {
    for (const agent of agents) {
      const child = agent.child
      const name = child.name ?? agent.title
      let fin = this.#fins.get(child.thread)
      if (!fin) {
        fin = { name, state: "", ask: undefined, ended: false }
        this.#fins.set(child.thread, fin)
        const started = this.#emit({ type: "fin.started", fin: child.thread, name })
        if (started.type === "fin.started") {
          if (agent.model) started.model = agent.model
          if (child.place) started.place = child.place
          if (agent.runsOn?.note) started.tuned = agent.runsOn.note
        }
      }
      // Its model as the roster says it last: the one asked for first, the one it runs on once it's started.
      if (agent.model) fin.model = agent.model
      if (agent.runsOn?.note) fin.tuned = agent.runsOn.note
      const state = child.state
      if (!state) continue
      fin.state = state.kind === "blocked" ? `blocked:${state.on ?? "lead"}` : state.kind
      if (state.kind === "blocked" && state.ask?.id !== undefined && state.ask.id !== fin.ask) {
        fin.ask = state.ask.id
        this.#emit({ type: "fin.asked", fin: child.thread, name, ask: state.ask.id, question: masked(clip(state.question ?? "", 500)), decides: state.on ?? "lead" })
      }
      if (state.kind !== "blocked") fin.ask = undefined
      if (state.kind === "ended" && !fin.ended) {
        fin.ended = true
        this.#emit({ type: "fin.ended", fin: child.thread, name, outcome: state.outcome ?? "done" })
      }
      if (state.kind !== "ended") fin.ended = false
    }
  }

  #update(update: UpdateRead, harnessTurns: BatchRead["harnessTurns"]): void {
    const conv = this.#conv
    switch (update.kind) {
      case "user": {
        const last = conv.last
        if (update.messageId && last.kind === "user" && last.messageId === update.messageId) return
        conv.last = { kind: "user", messageId: update.messageId }
        if (update.steeringFor) return
        this.#open(update.requestId ?? `${this.#seq}`, "message")
        conv.last = { kind: "user", messageId: update.messageId }
        return
      }
      case "provider-turn":
        this.#open(`${this.#seq}`, "harness", harnessTurns)
        conv.last = { kind: "other" }
        return
      case "text":
      case "thinking":
        return this.#text(update.kind, update.text, update.id, update.replace === true, update.phase)
      case "more": {
        const last = conv.last
        if (last.kind === "text" || last.kind === "thinking") return this.#text(last.kind, update.text, undefined, false, undefined)
        // Nothing to go on, which a log read whole never leaves: read as a message of its own.
        return this.#text("text", update.text, undefined, false, undefined)
      }
      case "attachment":
        this.#completeLast()
        conv.last = { kind: "other" }
        this.#emit({ type: "artifact.added", name: update.attachment.name, mime: update.attachment.mimeType })
        return
      case "tool":
        return this.#tool(update)
      case "tool-update":
        return this.#toolUpdate(update)
      case "event":
        if (update.limit && this.#turn?.open) this.#turn.limitedUntil = update.limit.resetsAt ?? this.#turn.limitedUntil ?? 0
        this.#completeLast()
        conv.last = { kind: "other" }
        return
      case "retract": {
        const ids = new Set(update.ids)
        for (const [key, held] of conv.named) if (ids.has(key.slice(key.indexOf(":") + 1))) {
          conv.named.delete(key)
          conv.messages = conv.messages.filter((message) => message !== held)
          if ((conv.last.kind === "text" || conv.last.kind === "thinking") && conv.last.held === held) conv.last = { kind: "other" }
        }
        for (const id of ids) conv.tools.delete(id)
        return
      }
      case "plan":
      case "proposed-plan":
        this.#completeLast()
        conv.last = { kind: "other" }
        return
    }
  }

  #text(kind: "text" | "thinking", text: string, id: string | undefined, replace: boolean, phase: string | undefined): void {
    const conv = this.#conv
    const last = conv.last
    let held = id !== undefined ? conv.named.get(`${kind}:${id}`) : last.kind === kind ? last.held : undefined
    if (!held) {
      this.#completeLast()
      held = { message: `${this.#seq}.${conv.messages.length}`, kind, text: "", phase: undefined, completed: undefined }
      conv.messages.push(held)
      if (id !== undefined) conv.named.set(`${kind}:${id}`, held)
      conv.last = { kind, held }
    }
    if (phase !== undefined) held.phase = phase
    const before = held.text
    held.text = replace ? text : before + text
    if (held.text === before) return
    const type = kind === "text" ? "message.delta" : "reasoning.delta"
    if (kind === "thinking" && !this.#reasoning) return
    const grows = held.text.startsWith(before)
    const previous = this.#events.at(-1)
    // A batch's updates to one message go as one delta: what it added, or, restated, the whole of it.
    if (previous?.type === type && previous.message === held.message) {
      if (grows && !previous.replace) previous.text += held.text.slice(before.length)
      else {
        previous.text = held.text
        previous.replace = true
      }
      return
    }
    const event = this.#emit({ type, message: held.message, text: grows ? held.text.slice(before.length) : held.text })
    if (!grows && (event.type === "message.delta" || event.type === "reasoning.delta")) event.replace = true
  }

  /** The message that was last, once something else follows it: its whole text, for a reader that takes only that. */
  #completeLast(): void {
    const last = this.#conv.last
    if (last.kind === "text") this.#complete(last.held)
  }

  #complete(held: HeldMessage): void {
    if (held.kind !== "text" || held.completed === held.text || held.text.trim() === "") return
    held.completed = held.text
    const phase = held.phase === "final_answer" ? "final" : held.phase === "commentary" ? "commentary" : undefined
    const event = this.#emit({ type: "message.completed", message: held.message, text: held.text })
    if (phase && event.type === "message.completed") event.phase = phase
    if (phase !== "commentary") this.#reply = held.text
  }

  #tool(update: Extract<UpdateRead, { kind: "tool" }>): void {
    const conv = this.#conv
    let held = conv.tools.get(update.id)
    if (!held) {
      this.#completeLast()
      held = { tool: update.id, name: update.name, title: update.title, toolKind: update.toolKind, input: "", status: undefined, started: false, done: false, artifacts: new Set() }
      conv.tools.set(update.id, held)
      conv.last = { kind: "other" }
    }
    held.name = update.name ?? held.name
    held.title = update.title ?? held.title
    held.toolKind = update.toolKind ?? held.toolKind
    held.input = update.input ?? ""
    held.status = update.status
    this.#toolSeen(held, update.attachments)
  }

  #toolUpdate(update: Extract<UpdateRead, { kind: "tool-update" }>): void {
    const held = this.#conv.tools.get(update.id)
    if (!held) return
    held.title = update.title ?? held.title
    held.status = update.status ?? held.status
    if (update.input !== undefined) held.input = update.input
    else if (update.inputAppend !== undefined) held.input += update.inputAppend
    this.#toolSeen(held, update.attachments)
  }

  /** A call's start goes once, as it's first seen; what it was given is said as the entry ends (`#finishTools`). */
  #toolSeen(held: HeldTool, attachments: { name: string; mimeType: string }[] | undefined): void {
    if (!held.started) {
      held.started = true
      this.#toolEvent(held, { type: "tool.started", tool: held.tool, name: "", kind: "other", title: "", input: "" })
    }
    for (const attachment of attachments ?? []) {
      const key = `${attachment.name}\n${attachment.mimeType}`
      if (held.artifacts.has(key)) continue
      held.artifacts.add(key)
      this.#emit({ type: "artifact.added", name: attachment.name, mime: attachment.mimeType, tool: held.tool })
    }
    if (!held.done && finished(held.status)) {
      held.done = true
      this.#toolEvent(held, { type: "tool.completed", tool: held.tool, name: "", kind: "other", title: "", input: "", outcome: "completed" })
    }
  }

  #toolEvent(held: HeldTool, event: DistributiveOmit<ToolEvent, "v" | "seq" | "at" | "run" | "turn">): void {
    const emitted = this.#emit(event)
    if (emitted.type === "tool.started" || emitted.type === "tool.completed") this.#toolEvents.push([emitted, held])
  }

  /** Every call event of this entry says what its call is as of the entry's end, when all its input has come. */
  #finishTools(): void {
    for (const [event, held] of this.#toolEvents) {
      const summary = this.#summary(held)
      event.name = held.name ?? held.toolKind ?? ""
      event.kind = summary.kind
      event.title = summary.title
      event.input = summary.input
      if (event.type === "tool.completed" && held.done && finished(held.status)) event.outcome = held.status === "failed" ? "failed" : /cancel/i.test(held.status ?? "") ? "canceled" : "completed"
    }
  }

  #summary(held: HeldTool): ToolSummary {
    const described = this.#describe({ harness: this.#conv.session.harness, name: held.name, title: held.title, toolKind: held.toolKind, input: held.input })
    return { kind: described.kind, title: masked(clip(described.title, 120)), input: masked(clip(described.input, 200)) }
  }

  #forgetTurnBlocks(): void {
    const conv = this.#conv
    this.#completeLast()
    conv.named.clear()
    conv.messages = []
    conv.tools.clear()
    // A turn's text is its own: a turn with no prompt drawn (a compaction's) never goes on with the last turn's message.
    if (conv.last.kind !== "user") conv.last = { kind: "other" }
  }

  #open(id: string, cause: Turn["cause"], harnessTurns?: BatchRead["harnessTurns"]): void {
    if (this.#turn?.open && this.#turn.id === id) return
    if (this.#turn?.open) this.#close(harnessTurns)
    this.#forgetTurnBlocks()
    const conv = this.#conv
    // A digest of its Fins' reports wakes the lead: the turn is the Fins', not a message's.
    const by = cause === "message" && conv.requests.get(id)?.digest ? "fins" : cause
    this.#turn = { id, cause: by, conversation: conv.id, limitedUntil: undefined, open: true }
    this.#lastTurn = id
    const event = this.#emit({ type: "turn.started", cause: by })
    if (event.type !== "turn.started") return
    if (conv.session.harness) event.harness = conv.session.harness
    const model = conv.session.settings?.model
    if (model) event.model = model
  }

  /** A turn's end: its request settled, or the harness's own turn ended with its session's run. */
  #settle(statusBefore: string | undefined, harnessTurns: BatchRead["harnessTurns"]): void {
    const turn = this.#turn
    if (!turn?.open || turn.conversation !== this.#conv.id) return
    const request = this.#conv.requests.get(turn.id)
    if (request?.status !== undefined && TERMINAL.has(request.status)) return this.#close(harnessTurns)
    const session = this.#conv.session
    const ran = statusBefore === "running" && session.status !== undefined && session.status !== "running"
    if (turn.cause === "harness" && ran) this.#close(harnessTurns)
  }

  #close(harnessTurns: BatchRead["harnessTurns"]): void {
    const turn = this.#turn
    if (!turn?.open) return
    turn.open = false
    const conv = this.#conversations.get(turn.conversation) ?? this.#conv
    for (const held of conv.messages) this.#complete(held)
    // A call its turn ended without a result for never finished; it's said as canceled.
    for (const held of conv.tools.values()) if (held.started && !held.done) {
      held.done = true
      this.#toolEvent(held, { type: "tool.completed", tool: held.tool, name: "", kind: "other", title: "", input: "", outcome: "canceled" })
    }
    const request = conv.requests.get(turn.id)
    let outcome = outcomeOf(request?.status, conv.session)
    if (turn.limitedUntil !== undefined && outcome !== "completed") outcome = "limited"
    this.#limitedUntil = outcome === "limited" ? turn.limitedUntil : undefined
    const spent = request ? request.spend : harnessTurns?.find((each) => each.kind === "turn")?.spend
    const spend = spendOf(spent, conv.session.harness)
    this.#spent = {
      usd: this.#spent.usd + (spend.usd ?? 0),
      estimated: this.#spent.estimated || spend.estimated,
      known: this.#spent.known || spend.usd !== null,
    }
    const event = this.#emit({ type: "turn.completed", outcome, spend })
    const detail = request?.error ?? (outcome === "failed" ? conv.session.error : undefined)
    if (detail && outcome !== "completed" && event.type === "turn.completed") event.error = { code: request?.failure ?? (outcome === "limited" ? "usage-limit" : "harness"), detail: masked(clip(detail, 500)) }
    this.#lastOutcome = outcome
    const total: RunSpend = { usd: this.#spent.known ? round(this.#spent.usd) : null, estimated: this.#spent.estimated }
    this.#emit({ type: "run.result", outcome, reply: this.#reply, spend: total })
    this.#reply = null
  }

  #readAsks(batch: BatchRead): void {
    const conv = this.#conv.id
    const open = new Map<string, AskSeen>()
    // A batch that changed only the control leaves the approvals as they were, and the reverse.
    const keep = (kind: "permission" | "control") => {
      for (const [key, ask] of this.#asks) if (key.startsWith(`${conv}\n${kind}\n`)) open.set(key, { ...ask, options: [], questions: [] })
    }
    if (batch.permissions) {
      for (const permission of batch.permissions) {
        const ask = { kind: permission.questions?.length ? "question" as const : "approval" as const, title: masked(clip(permission.title, 200)), options: permission.options.map((option) => optionOf(option)), questions: (permission.questions ?? []).map(questionOf) }
        open.set(`${conv}\npermission\n${permission.id}`, permission.detail ? { ...ask, detail: masked(clip(permission.detail, 500)) } : ask)
      }
    } else keep("permission")
    if (batch.control) {
      for (const question of batch.control.questions ?? []) {
        if (question.dismissed || question.retired) continue
        const waiting = question.native.questions.filter((item) => !question.answered?.includes(item.id))
        if (waiting.length) open.set(`${conv}\ncontrol\n${question.id}`, { kind: "question", title: waiting[0]!.header || waiting[0]!.question, options: [], questions: waiting.map(questionOf) })
      }
      for (const ask of batch.control.asks ?? [])
        open.set(`${conv}\ncontrol\n${ask.id}`, { kind: "approval", title: `Mako action: ${ask.want.kind}`, options: [{ id: "allow", label: "Allow" }, { id: "keep", label: "Keep as is" }], questions: [] })
    } else keep("control")
    const idOf = (key: string) => key.slice(key.lastIndexOf("\n") + 1)
    for (const [key] of this.#asks) if (key.startsWith(`${conv}\n`) && !open.has(key)) {
      this.#asks.delete(key)
      this.#emit({ type: "ask.closed", ask: idOf(key), outcome: this.#turn?.open ? "answered" : "withdrawn" })
    }
    for (const [key, ask] of open) {
      if (this.#asks.has(key)) continue
      this.#asks.set(key, { kind: ask.kind, title: ask.title })
      const event = this.#emit({ type: "ask.opened", ask: idOf(key), kind: ask.kind, title: ask.title, options: ask.options, questions: ask.questions })
      if (ask.detail && event.type === "ask.opened") event.detail = ask.detail
    }
  }

  /** A harness's error said outside a turn's end, once each. */
  #readError(): void {
    const conv = this.#conv
    const error = conv.session.error
    if (error === conv.error) return
    conv.error = error
    if (!error || this.#turn?.open === false) return
    if (this.#events.some((event) => event.type === "turn.completed" && event.error)) return
    this.#emit({ type: "error", code: "harness", detail: masked(clip(error, 500)) })
  }

  #readStatus(): void {
    let status: RunStatus | undefined
    let waiting: Waiting | undefined
    const requests = [...this.#conversations.values()].flatMap((conv) => [...conv.requests.values()])
    const wake = requests.find((request) => request.status === "held" && request.wake)?.wake
    const fins = [...this.#fins.values()]
    const finAsk = [...this.#fins].find(([, fin]) => fin.state === "blocked:person" || fin.state === "blocked:approval")
    const atWork = fins.filter((fin) => /^(?:queued|starting|working|blocked:lead)$/.test(fin.state)).length
    const queued = requests.some((request) => request.status === "queued" || request.status === "dispatching")
    if (this.#asks.size) {
      status = "needs_input"
      const [key, ask] = [...this.#asks][0]!
      waiting = { on: "answer", detail: ask.title, ask: key.slice(key.lastIndexOf("\n") + 1) }
    } else if (finAsk) {
      status = "needs_input"
      const [thread, fin] = finAsk
      waiting = { on: "answer", detail: `${fin.name} asks`, fin: thread }
      if (fin.ask !== undefined) waiting.ask = fin.ask
    } else if (this.#turn?.open || queued) status = "running"
    else if (atWork) {
      status = "running"
      waiting = { on: "fins", detail: `${atWork} ${atWork === 1 ? "Fin" : "Fins"} at work` }
    } else if (wake) {
      status = "limited"
      waiting = { on: "limit-reset", until: new Date(wake.at).toISOString(), detail: "A usage limit was reached; the message goes again when it resets" }
    } else if (this.#lastOutcome === "limited") {
      status = "limited"
      waiting = { on: "limit-reset", detail: "A usage limit was reached" }
      if (this.#limitedUntil) waiting.until = new Date(this.#limitedUntil).toISOString()
    } else if (this.#lastOutcome) status = this.#lastOutcome
    else if (this.#conv.session.status === "starting") status = "starting"
    if (!status) return
    const key = JSON.stringify([status, waiting ?? null])
    if (key === this.#status) return
    this.#status = key
    const event = this.#emit({ type: "run.status", status })
    if (waiting && event.type === "run.status") event.waiting = waiting
  }

  #emit(event: DistributiveOmit<RunEvent, "v" | "seq" | "at" | "run" | "turn">): RunEvent {
    // SAFETY: `event` is one member of the union without the fields every member has, which are added here.
    const whole = { v: RUN_EVENTS_VERSION, seq: this.#seq, at: this.#at, run: this.#run, turn: this.#lastTurn, ...event } as RunEvent
    this.#events.push(whole)
    return whole
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * How a turn ended, from its request's status; for one with no request settled (the harness's own, or one cut short by
 * the next), from its session's.
 */
function outcomeOf(status: string | undefined, session: SessionRead): Outcome {
  if (status === "completed") return "completed"
  if (status === "interrupted" || status === "canceled") return "stopped"
  if (status === "failed" || status === "uncertain") return "failed"
  if (/cancel|interrupt/i.test(session.lastStop ?? "")) return "stopped"
  return session.status === "failed" ? "failed" : "completed"
}

function optionOf(option: z.infer<typeof OptionRead>): z.infer<typeof RunAskOptionSchema> {
  return option.kind ? { id: option.optionId, label: option.name, kind: option.kind } : { id: option.optionId, label: option.name }
}

function questionOf(question: z.infer<typeof QuestionRead>): z.infer<typeof RunAskQuestionSchema> {
  return { id: question.id, header: question.header, question: question.question, options: question.options, other: question.allowOther, secret: question.isSecret }
}

function spendOf(spent: SpendRead | undefined, harness: string | undefined): RunSpend {
  const usd = spent?.cost ?? spent?.estimate?.amount
  const spend: RunSpend = { usd: usd === undefined ? null : round(usd), estimated: spent?.cost === undefined && spent?.estimate !== undefined }
  const by = spent?.provider ?? harness
  if (by) spend.harness = by
  if (spent?.model) spend.model = spent.model
  const tokens = spent?.tokens
  if (tokens) {
    spend.tokens = { input: tokens.input, output: tokens.output, cache_read: tokens.cacheRead, cache_write: tokens.cacheWrite }
    if (tokens.reasoning !== undefined) spend.tokens.reasoning = tokens.reasoning
  }
  return spend
}

const round = (usd: number) => Math.round(usd * 1e6) / 1e6

/** Every event of `entries`, in order. */
export function projectRunEvents(entries: Iterable<RunLogEntry>, options: RunProjectionOptions): RunEvent[] {
  const projection = new RunProjection(options)
  return [...entries].flatMap((entry) => projection.project(entry))
}

/**
 * Where a reader is in a run's events: every event of entries up to `seq`, and the first `taken` events of the entry
 * after it. An event's cursor is its entry's number when it's the entry's last, else `<seq>:<index>`.
 */
export type RunEventCursor = { after: number; taken: number }

/** The cursor that names the `index`th of the `count` events one entry made. */
export function runEventCursor(seq: number, index: number, count: number): string {
  return index === count - 1 ? String(seq) : `${seq}:${index}`
}

/** What a reader's cursor (`Last-Event-ID`, `?after=`) says, or undefined for one that isn't a cursor. */
export function readRunEventCursor(text: string | null | undefined): RunEventCursor | undefined {
  const match = /^(\d{1,15})(?::(\d{1,6}))?$/.exec(text?.trim() ?? "")
  if (!match) return undefined
  const seq = Number(match[1])
  if (match[2] === undefined) return { after: seq, taken: 0 }
  if (seq < 1) return undefined
  return { after: seq - 1, taken: Number(match[2]) + 1 }
}

/** Each event of one entry with its cursor, those `cursor` already took left out. */
export function eventsWithCursors(events: readonly RunEvent[], cursor: RunEventCursor | undefined): Array<{ id: string; event: RunEvent }> {
  const sent: Array<{ id: string; event: RunEvent }> = []
  for (const [index, event] of events.entries()) {
    if (cursor && event.seq === cursor.after + 1 && index < cursor.taken) continue
    sent.push({ id: runEventCursor(event.seq, index, events.length), event })
  }
  return sent
}

/** One event as a Server-Sent Events message: its cursor, its type, and its JSON. */
export function runEventMessage(id: string, event: RunEvent): string {
  return `id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

/**
 * Every event after `cursor`, read from the whole log in order (a resumed reader's events depend on what came before
 * them, so the projection reads every entry; only those after the cursor are returned).
 */
export function runEventsAfter(entries: Iterable<RunLogEntry>, cursor: RunEventCursor, options: RunProjectionOptions): Array<{ id: string; event: RunEvent }> {
  const projection = new RunProjection(options)
  const sent: Array<{ id: string; event: RunEvent }> = []
  for (const entry of entries) {
    const events = projection.project(entry)
    if (entry.seq <= cursor.after) continue
    sent.push(...eventsWithCursors(events, cursor))
  }
  return sent
}

// Tool summaries.

const ACP_KINDS: ReadonlyMap<string, RunToolKind> = new Map([
  ["execute", "shell"],
  ["read", "read"],
  ["edit", "edit"],
  ["delete", "delete"],
  ["move", "move"],
  ["search", "search"],
  ["fetch", "web-fetch"],
  ["think", "think"],
])

const PATH_KEYS = ["file_path", "filePath", "path", "target_file", "targetFile", "file", "filename", "absolute_path", "notebook_path"]
const COMMAND_KEYS = ["command", "cmd", "commands", "script"]
const EDIT_KEYS = ["old_string", "oldString", "new_string", "newString", "edits", "patch", "diff", "old_str", "new_str"]
const WRITE_KEYS = ["content", "contents", "file_text", "text"]
const SEARCH_KEYS = ["pattern", "query", "regex", "glob", "search", "q"]

const ArgsRead = z.lazy(() => z.record(z.string(), z.json()))
type Args = z.infer<typeof ArgsRead>

/** The input's arguments, when it's a JSON object; patches and scripts that aren't JSON are their own text. */
function argumentsOf(input: string | undefined): Args | undefined {
  const text = input?.trim()
  if (!text?.startsWith("{")) return undefined
  try {
    return ArgsRead.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

const StringRead = z.string()
const StringsRead = z.lazy(() => z.array(z.string()))

/** An argument as words: a string, or a command given as its words (the last of `bash -lc <script>`). */
function wordsOf(args: Args, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = args[key]
    const text = StringRead.safeParse(value)
    if (text.success && text.data.trim()) return text.data
    const words = StringsRead.safeParse(value)
    if (words.success && words.data.length) {
      const shell = words.data.length >= 3 && /^(?:\/\S*\/)?(?:ba|z|da)?sh$/.test(words.data[0]!) && /^-\w*c$/.test(words.data[1]!)
      return shell ? words.data.at(-1)! : words.data.join(" ")
    }
  }
  return undefined
}

const has = (args: Args, keys: readonly string[]) => keys.some((key) => args[key] !== undefined)

/**
 * What a tool's own name says it does, in the plain verbs tools are named with (`apply_patch`, `write_plan`,
 * `run_terminal_command`), before its ACP kind, which says less (a plan written to a file is an `edit` there).
 */
const VERBS: ReadonlyArray<[RegExp, RunToolKind]> = [
  [/^mcp[_:-]/i, "mcp"],
  [/plan/i, "plan"],
  [/todo/i, "todo"],
  [/question|ask_?user/i, "question"],
  [/web_?search/i, "web-search"],
  [/fetch|browse|url/i, "web-fetch"],
  [/patch|edit|replace/i, "edit"],
  [/write|create_?file/i, "write"],
  [/delete|remove/i, "delete"],
  [/grep|glob|search|find/i, "search"],
  [/bash|shell|exec|terminal|command/i, "shell"],
  [/^(?:read|view|cat|open)/i, "read"],
  [/agent|task/i, "agent"],
]

function verbOf(name: string): RunToolKind | undefined {
  return name ? VERBS.find(([pattern]) => pattern.test(name))?.[1] : undefined
}

/** A model-context server's tool, by the names every harness gives one (`mcp__server__tool`, `server/tool`). */
const MCP_NAME = /^mcp[_:-]{1,2}/i

/**
 * What a call is from what it says of itself: ACP's kind where its harness speaks ACP, else its arguments' usual names;
 * a title from the harness's words, else its tool's name; and one line of its input, never a file's contents.
 */
export function describeTool(call: ToolCallSeen): ToolSummary {
  const args = argumentsOf(call.input)
  const name = call.name ?? ""
  const acp = verbOf(name) ?? (call.toolKind ? ACP_KINDS.get(call.toolKind.toLowerCase()) : undefined)
  let kind: RunToolKind = acp ?? "other"
  let input = ""
  if (args) {
    const command = wordsOf(args, COMMAND_KEYS)
    const path = wordsOf(args, PATH_KEYS)
    const search = wordsOf(args, SEARCH_KEYS)
    const url = wordsOf(args, ["url", "uri"])
    if (!acp) {
      if (MCP_NAME.test(name)) kind = "mcp"
      else if (command) kind = "shell"
      else if (has(args, EDIT_KEYS)) kind = "edit"
      else if (path && has(args, WRITE_KEYS)) kind = "write"
      else if (url) kind = "web-fetch"
      else if (search) kind = "search"
      else if (path) kind = "read"
      else if (has(args, ["todos"])) kind = "todo"
      else if (has(args, ["subagent_type", "agent"])) kind = "agent"
      else if (has(args, ["questions"])) kind = "question"
      else if (has(args, ["plan"])) kind = "plan"
    }
    if (command && (kind === "shell" || !path)) input = `$ ${command}`
    else if (path) {
      const written = WRITE_KEYS.map((key) => StringRead.safeParse(args[key]).data).find((text) => text !== undefined)
      input = written !== undefined && kind === "write" ? `${path} (${written.length.toLocaleString("en-US")} characters)` : path
      if (search) input = `${search} in ${path}`
    } else if (url) input = url
    else if (search) input = search
    else input = wordsOf(args, ["description", "prompt", "title", "name"]) ?? ""
  } else if (call.input?.trim()) {
    // Text that isn't JSON: a patch is named by the files it touches, anything else by its first line.
    const files = [...call.input.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((match) => match[1]!)
    if (files.length) {
      if (!acp) kind = "edit"
      input = files.join(", ")
    } else {
      if (!acp && kind === "other" && /^(?:exec|shell|bash|run)/i.test(name)) kind = "shell"
      input = call.input.trim().split("\n", 1)[0]!
    }
  }
  const title = call.title?.trim() || name || call.toolKind || "Tool"
  return { kind, title, input }
}

/**
 * A Fin's report as the line its lead's digest gives it (`finishedLine` in the host): its summary's first paragraph
 * (`firstParagraph`); for none, how it ended.
 */
export function digestLine(summary: string, status: string): string {
  if (!summary.trim()) return status === "done" ? "it finished." : "it failed."
  return firstParagraph(summary)
}

/** Words as a line of a digest carries them: the first paragraph past any heading, at most `DIGEST_LINE_CHARS`, and how much more there is. */
export function firstParagraph(text: string): string {
  const summary = text.trim()
  const paragraphs = paragraphsOf(summary)
  const first = (paragraphs[0] ?? summary).replace(/\s+/g, " ")
  if (paragraphs.length <= 1 && first.length <= DIGEST_LINE_CHARS) return first
  const shown = first.length > DIGEST_LINE_CHARS ? `${first.slice(0, DIGEST_LINE_CHARS - 1).trimEnd()}…` : first
  return `${shown} (+${Math.max(1, summary.length - shown.length).toLocaleString("en-US")} chars)`
}

/** The most of a finished report's first paragraph its digest line carries. */
export const DIGEST_LINE_CHARS = 480

function paragraphsOf(summary: string): string[] {
  return summary.trim().split(/\n\s*\n/).map((paragraph) => paragraph.split("\n").filter((line) => !/^\s*(#{1,6}\s|[-*_]{3,}\s*$)/.test(line)).join("\n").trim()).filter(Boolean)
}

/** One line of at most `max` characters. */
function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`
}

const SECRETS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  [/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)[\w-]*)(["']?\s*[=:]\s*["']?)[^\s"'&,;]+/gi, "$1$2***"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "***"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "***"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "***"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "***"],
  [/\bmk_(?:live|test)_[A-Za-z0-9_-]{8,}/g, "***"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "***"],
  [/(\/\/[^\s/:@]+:)[^\s/@]+@/g, "$1***@"],
]

/** `text` with whatever looks like a credential in it masked: a summary is read by programs the person may not run. */
export function masked(text: string): string {
  let out = text
  for (const [pattern, replacement] of SECRETS) out = out.replace(pattern, replacement)
  return out
}

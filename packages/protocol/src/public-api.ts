import { z } from "zod"

/**
 * Mako's public run API, version 1: what an outside program (a script, CI, another agent through the MCP server) sends
 * the hosted service to start and steer runs, and what it gets back. A run is an ordinary top-level Thread, and its ID is
 * the Thread's: a harness switch, a move or a continue may change its conversation (`Run.conversation`), never its
 * Thread. Whatever a Thread can do (continue, steer, switch harness, move, lead Fins, show on the phone) a run can, and
 * the person sees it in their rail labelled with the key that started it. A run is `completed` only once its whole tree
 * has settled: no turn, nothing queued, no Fin at work or waiting to start. Each of its Fins is readable as a run too
 * (`Run.parent` names its lead), and a message to one is the person's direct message to that Fin.
 *
 * Over HTTPS at `PUBLIC_API_ORIGIN`, every request with `Authorization: Bearer mk_live_…` (a key, `ApiKeySchema`), every
 * refusal `application/problem+json` (`ProblemSchema`) with a machine-readable `code`:
 *
 *   - `POST /v1/runs` (`RunStartSchema`, with `Idempotency-Key`): 201 with the `Run`, or 200 with the same `Run` for a
 *     repeat of the same key and body. A repeat with another body is `idempotency_conflict`.
 *   - `GET /v1/runs/:run`: the `Run`. `?wait=<seconds ≤ 30>` holds the answer until the run changes after `since` (the
 *     `updated_at` last seen), or at once when it's already settled or waits on someone.
 *   - `GET /v1/runs` (`RunListQuerySchema`): `{ data: Run[], next_cursor }`, newest first.
 *   - `GET /v1/runs/:run/events`: Server-Sent Events, the schema in `@mako/protocol/run-events`.
 *   - `POST /v1/runs/:run/messages` (`RunMessageSchema`, with `Idempotency-Key`): continues, steers or interrupts it,
 *     switching harness or model on the way. 202 with `RunMessageAcceptedSchema`.
 *   - `POST /v1/runs/:run/answer` (`RunAnswerSchema`): answers the question or approval it waits on. 200 with the `Run`.
 *   - `POST /v1/runs/:run/stop`: stops its turn. 200 with the `Run`; stopping a stopped run is the same answer.
 *   - `GET /v1/places`, `GET /v1/harnesses`: where a run can go and what can run it.
 *   - `/v1/keys`, for the person signed in on a device or the web app, never for a key: `POST` makes one
 *     (`ApiKeyCreateSchema`, answered once with its secret, `ApiKeyCreatedSchema`), `GET` lists them with when each was
 *     last used, `DELETE /v1/keys/:key` revokes one at once.
 *
 * Webhooks a run names (`RunStartSchema.webhook`) are signed with Mako's hook scheme (`webhookSignature`) under the
 * key's webhook secret and retried with backoff for up to `WEBHOOK_RETRY_DAYS`.
 *
 * Fields are snake_case, times are ISO 8601 in UTC, money is US dollars. Unknown fields in a request are refused, so a
 * typo never silently does nothing; unknown fields in an answer are to be ignored, so the API can grow.
 */

export const PUBLIC_API_VERSION = 1
export const PUBLIC_API_ORIGIN = "https://api.runmako.co"

export const RUNS_PATH = "/v1/runs"
export const KEYS_PATH = "/v1/keys"
export const PLACES_PATH = "/v1/places"
export const HARNESSES_PATH = "/v1/harnesses"
export const OPENAPI_PATH = "/v1/openapi.json"
/** A run's ID: its Thread's (`t-…` in the cloud, a UUID on a device). */
export const RunIdSchema = z.string().regex(/^[\w-]{1,128}$/)
export const runPath = (run: string) => `${RUNS_PATH}/${run}`
export const runEventsPath = (run: string) => `${RUNS_PATH}/${run}/events`

/** The header every write takes, so a retry is the same write. Run and message IDs are derived from it. */
export const IDEMPOTENCY_HEADER = "Idempotency-Key"
export const IdempotencyKeySchema = z.string().regex(/^[\w.:-]{1,200}$/)

/** The longest `?wait` a read holds, under the 60 s most HTTP clients and proxies give an idle request. */
export const RUN_WAIT_MAX_S = 30

// ---------------------------------------------------------------------------------------------------------------- keys

/** What every key starts with, so a leaked one is recognisable to secret scanners. Then 32 random bytes, base64url. */
export const API_KEY_PREFIX = "mk_live_"
export const ApiKeySecretSchema = z.string().regex(/^mk_live_[A-Za-z0-9_-]{43}$/)
/** What a key's runs sign their webhooks with (`webhookSignature`), shown once beside the key. */
export const WEBHOOK_SECRET_PREFIX = "whsec_"
/** How many leading characters of a key are kept in the clear, so a list can say which is which. */
export const API_KEY_SHOWN = API_KEY_PREFIX.length + 4

/**
 * What a key may do. `runs:read` reads runs and their events; `runs:write` starts, continues, answers and stops them;
 * `runs:reasoning` adds the harness's reasoning text to events, which some people keep private; `apexes:handoff` hands
 * a prompt to one of the person's Apexes (`RunStart.to`); `threads:any` continues a Thread the key didn't start.
 */
export const API_SCOPES = ["runs:read", "runs:write", "runs:reasoning", "apexes:handoff", "threads:any"] as const
export const ApiScopeSchema = z.enum(API_SCOPES)
export type ApiScope = z.infer<typeof ApiScopeSchema>
/** A key's scopes when it names none: everything but reasoning text. The person may narrow a key. */
export const API_SCOPES_DEFAULT: ApiScope[] = ["runs:read", "runs:write", "apexes:handoff", "threads:any"]

/**
 * Mako's access tiers, least to most permissive: how far a run's agent may act without the person. API runs run at
 * `full` by default (the person's decision): nothing waits for approval. A key can be narrowed (`auto` or lower), and a
 * run can ask for less than its key, never more. `ask` and `edits` stop a run as `needs_input` at the first approval.
 * A harness whose widest mode is narrower than the run's access runs at its widest, and the run says so (`notes`).
 */
export const API_ACCESS = ["plan", "chat", "ask", "edits", "auto", "full"] as const
export const ApiAccessSchema = z.enum(API_ACCESS)
/** A key's and a run's access when they don't name one. */
export const API_ACCESS_DEFAULT: ApiAccess = "full"
export type ApiAccess = z.infer<typeof ApiAccessSchema>
/** Whether `access` is within `max`. */
export const accessWithin = (access: ApiAccess, max: ApiAccess) => API_ACCESS.indexOf(access) <= API_ACCESS.indexOf(max)

/** Where a run goes: the cloud, one of the person's devices by name, or wherever Mako finds room (`auto`). */
export const PlaceSchema = z.union([z.literal("cloud"), z.literal("auto"), z.string().regex(/^device:[^\s/]{1,80}$/)])
export type Place = z.infer<typeof PlaceSchema>

/** A GitHub repository as `owner/name`. A key's allow-list also takes `owner/*` and `*`. */
export const RepoSchema = z.string().regex(/^[\w.-]{1,100}\/[\w.-]{1,100}$/)
export const RepoPatternSchema = z.lazy(() => z.union([RepoSchema, z.string().regex(/^[\w.-]{1,100}\/\*$/), z.literal("*")]))

/** Whether a key's allow-list takes `repo`. GitHub names are case-insensitive. */
export function repoAllowed(patterns: readonly string[], repo: string): boolean {
  const [owner] = repo.toLowerCase().split("/")
  return patterns.some((pattern) => pattern === "*" || pattern.toLowerCase() === repo.toLowerCase() || pattern.toLowerCase() === `${owner}/*`)
}

/** Whether a key's places take `place`. `auto` is allowed wherever any place is. */
export function placeAllowed(places: readonly string[], place: string): boolean {
  return place === "auto" ? places.length > 0 : places.includes(place)
}

/** A harness's id as the harness registry names it (`claude`, `codex`, `opencode`, …). Never a fixed list here. */
export const HarnessIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
const ModelSchema = z.string().min(1).max(200)
const ReasoningSchema = z.string().min(1).max(40)
const TimeSchema = z.iso.datetime({ offset: true })
const UsdSchema = z.number().nonnegative().max(1_000_000)

export const ApiKeyCreateSchema = z.lazy(() => z.object({
  /** How the person tells it apart, and what the rail says a run came "via". */
  name: z.string().trim().min(1).max(60),
  scopes: z.array(ApiScopeSchema).min(1).max(API_SCOPES.length).default(API_SCOPES_DEFAULT),
  places: z.array(PlaceSchema.refine((place) => place !== "auto", "a key lists real places; `auto` picks among them")).min(1).max(32).default(["cloud"]),
  repositories: z.array(RepoPatternSchema).min(1).max(100).default(["*"]),
  /** The most a run may ask for: `access` above it is refused. Full by default; narrow it to `auto` or lower. */
  max_access: ApiAccessSchema.default(API_ACCESS_DEFAULT),
  /** What its runs may spend in a UTC day, on top of the account's own ceiling, which always holds. */
  daily_spend_ceiling_usd: UsdSchema.nullable().default(null),
  expires_at: TimeSchema.nullable().default(null),
}).strict())
export type ApiKeyCreate = z.input<typeof ApiKeyCreateSchema>

export const ApiKeySchema = z.lazy(() => z.object({
  id: z.string().uuid(),
  name: z.string(),
  /** Its first characters, `mk_live_abcd`, never the rest. */
  shown: z.string(),
  scopes: z.array(ApiScopeSchema),
  places: z.array(z.string()),
  repositories: z.array(z.string()),
  max_access: ApiAccessSchema,
  daily_spend_ceiling_usd: UsdSchema.nullable(),
  expires_at: TimeSchema.nullable(),
  created_at: TimeSchema,
  last_used_at: TimeSchema.nullable(),
}))
export type ApiKey = z.infer<typeof ApiKeySchema>

/** A key as it's made: the only time its secret and its webhook secret are ever shown. */
export const ApiKeyCreatedSchema = z.lazy(() => z.object({ key: ApiKeySchema, secret: ApiKeySecretSchema, webhook_secret: z.string().startsWith(WEBHOOK_SECRET_PREFIX) }))
export type ApiKeyCreated = z.infer<typeof ApiKeyCreatedSchema>
export const ApiKeyListSchema = z.lazy(() => z.object({ data: z.array(ApiKeySchema) }))

// ---------------------------------------------------------------------------------------------------------------- runs

/** A file sent with a prompt, inline. */
export const AttachmentSchema = z.lazy(() => z.object({
  name: z.string().min(1).max(200),
  mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/),
  /** The file's bytes, base64. */
  data: z.string().max(ATTACHMENT_BASE64_MAX).regex(/^[A-Za-z0-9+/]*={0,2}$/),
}).strict())
export type Attachment = z.infer<typeof AttachmentSchema>
/** 5 MiB of bytes, as base64. */
export const ATTACHMENT_BASE64_MAX = Math.ceil((5 * 1024 * 1024) / 3) * 4
export const ATTACHMENTS_MAX = 10

/** What a run hands back when its work is done: a pull request, a pushed branch, or only its answer. */
export const DELIVER = ["pr", "branch", "none"] as const

/** The events a webhook can be sent. A run's webhook gets the ones it lists, every one by default. */
export const WEBHOOK_EVENTS = ["run.needs_input", "run.completed", "run.failed", "run.stopped", "run.limited"] as const
export const WebhookEventSchema = z.enum(WEBHOOK_EVENTS)
export type WebhookEvent = z.infer<typeof WebhookEventSchema>

export const RunStartSchema = z.lazy(() => z.object({
  prompt: z.string().trim().min(1).max(200_000),
  attachments: z.array(AttachmentSchema).max(ATTACHMENTS_MAX).optional(),
  /** The repository the run's machine clones, and its branch, tag or commit (the default branch when absent). */
  repo: RepoSchema.optional(),
  ref: z.string().min(1).max(250).optional(),
  /**
   * Or an existing Thread of the person's to continue as this run (scope `threads:any` unless the key started it), in the
   * cloud or on a device the key names that accepts API runs. Its turns from this run, and what they start, are held to
   * the key; its Fins from before are untouched.
   */
  thread: RunIdSchema.optional(),
  /**
   * Or `apex:<name or handle>`: hands the prompt to one of the person's Apexes as Apex mail (scope `apexes:handoff`).
   * The Apex decides who does it, and may start Fins; the run is the Apex's Thread, scoped to the turns and Fins the
   * handoff started, and its result is the Apex's reply.
   */
  to: z.string().regex(/^apex:[^\s]{1,120}$/).optional(),
  place: PlaceSchema.default("cloud"),
  /** Absent: the place's default harness. */
  harness: HarnessIdSchema.optional(),
  model: ModelSchema.optional(),
  reasoning: ReasoningSchema.optional(),
  /** Absent: `full`, capped by the key's `max_access`. Named above the key's: refused (`access_not_allowed`). */
  access: ApiAccessSchema.optional(),
  deliver: z.enum(DELIVER).default("none"),
  /** A JSON Schema the run's final answer is asked to fill and checked against (`RunResult.output`). */
  output: z.record(z.string(), z.unknown()).optional(),
  limits: z.object({ max_spend_usd: UsdSchema.optional(), max_minutes: z.number().int().min(1).max(24 * 60).optional() }).strict().optional(),
  webhook: z.object({ url: z.url({ protocol: /^https$/ }).max(2048), events: z.array(WebhookEventSchema).min(1).optional() }).strict().optional(),
  /** The Thread's title in the rail; absent, the prompt's first line. */
  title: z.string().trim().min(1).max(120).optional(),
  /** Up to 16 of the caller's own labels, returned on the run and filterable in `GET /v1/runs`. */
  metadata: z.record(z.string().regex(/^[\w.-]{1,40}$/), z.string().max(500)).refine((value) => Object.keys(value).length <= 16, "at most 16 entries").optional(),
}).strict().refine((start) => [start.repo, start.thread, start.to].filter(Boolean).length <= 1, { message: "name one of repo, thread or to", path: ["thread"] }).refine((start) => !start.ref || start.repo, { message: "a ref goes with a repo", path: ["ref"] }))
export type RunStart = z.input<typeof RunStartSchema>
export type RunStartParsed = z.output<typeof RunStartSchema>

/**
 * Where a run stands.
 *
 *   - `queued`: accepted, waiting for room (`waiting.on: slot`) or its device (`device-offline`).
 *   - `starting`: its machine or harness is coming up.
 *   - `running`: a turn is under way.
 *   - `needs_input`: it asked a question or an approval (`waiting.on: answer`); `POST answer` goes on.
 *   - `completed`: its last turn ended; a message continues it.
 *   - `failed`: it couldn't go on (`result.error` says why); a message may still continue it.
 *   - `stopped`: someone stopped it.
 *   - `limited`: its harness or account reached a usage limit (`waiting.on: limit-reset`, `until`). Mako never moves it
 *     to another account, harness or model by itself; the person or the caller does, with a message naming another.
 */
export const RUN_STATUSES = ["queued", "starting", "running", "needs_input", "completed", "failed", "stopped", "limited"] as const
export const RunStatusSchema = z.enum(RUN_STATUSES)
export type RunStatus = z.infer<typeof RunStatusSchema>
/** Statuses that change only when someone acts: what a `?wait` answers at once. */
export const RUN_SETTLED: ReadonlySet<RunStatus> = new Set(["needs_input", "completed", "failed", "stopped", "limited"])

export const WaitingSchema = z.lazy(() => z.object({
  /** `fins`: its own turn is over and its Fins work on; it isn't `completed` until they settle. */
  on: z.enum(["slot", "device-offline", "limit-reset", "answer", "fins"]),
  until: TimeSchema.optional(),
  /** In words, for a person. */
  detail: z.string(),
  /** For `answer`: the open ask's ID, as `POST answer` takes it, and the Fin that asks when it isn't the run itself. */
  ask: z.string().optional(),
  fin: RunIdSchema.optional(),
}))
export type Waiting = z.infer<typeof WaitingSchema>

/** Kinds Mako makes today; others may come, so a reader keeps what it doesn't know. */
export const ARTIFACT_KINDS = ["branch", "commit", "pull-request", "file", "image", "screenshot", "test-run", "link"] as const

/** Something a run made, copied out of its machine so it outlives it. `url` is a fresh link that expires. */
export const RunArtifactSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(200),
  kind: z.string().min(1).max(40),
  label: z.string().max(200).optional(),
  mime: z.string().max(200).optional(),
  bytes: z.number().int().nonnegative().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  url: z.string().max(4096).optional(),
  expires_at: TimeSchema.optional(),
  /** The Fin that made it, by its run ID; absent for the run's own. */
  fin: RunIdSchema.optional(),
}).loose())
export type RunArtifact = z.infer<typeof RunArtifactSchema>

export const SpendSchema = z.lazy(() => z.object({
  usd: UsdSchema,
  /** True when any part is priced from tokens rather than read from the provider's bill. */
  estimated: z.boolean(),
  by_model: z.array(z.object({ model: z.string(), usd: UsdSchema, input_tokens: z.number().int().nonnegative().optional(), output_tokens: z.number().int().nonnegative().optional() }).loose()),
}))
export type Spend = z.infer<typeof SpendSchema>

export const RunResultSchema = z.lazy(() => z.object({
  outcome: z.enum(["completed", "failed", "stopped"]),
  /** The run's final report, when its agent wrote one. */
  summary: z.string().nullable(),
  /** The last thing the agent said. */
  reply: z.string().nullable(),
  /** The answer as `output` asked, when it was asked and fits; `output_error` when it doesn't. */
  output: z.unknown().optional(),
  output_error: z.string().optional(),
  pr: z.object({ url: z.string(), number: z.number().int().positive(), state: z.string().optional(), fin: RunIdSchema.optional() }).loose().optional(),
  branch: z.string().optional(),
  commits: z.array(z.object({ sha: z.string(), message: z.string().optional() }).loose()).optional(),
  files_changed: z.array(z.object({ path: z.string(), additions: z.number().int().optional(), deletions: z.number().int().optional() }).loose()).optional(),
  artifacts: z.array(RunArtifactSchema).default([]),
  /** The whole tree's: the run and every Fin it started. */
  spend: SpendSchema.optional(),
  /** Why, for `failed`. */
  error: z.object({ code: z.string(), detail: z.string() }).optional(),
}).loose())
export type RunResult = z.infer<typeof RunResultSchema>

/** Where a device run's message is (`RunTurn.delivery`). */
export const TURN_DELIVERY = ["waiting", "delivered", "undelivered"] as const

/** One turn of a run, from a message to the tree settling: what it was asked, and how it ended once it did. */
export const RunTurnSchema = z.lazy(() => z.object({
  /** The message that started it, by its ID (the start's or `POST messages`'). */
  message: z.string(),
  started_at: TimeSchema,
  settled_at: TimeSchema.nullable(),
  result: RunResultSchema.optional(),
  /**
   * A run on one of the person's devices: where its message is. `waiting` in the account while the device is off (or
   * the run's start hasn't gone yet), `delivered` to the device once, or `undelivered` with why (`undelivered`): it
   * waited 7 days, or the device stopped accepting API runs. Absent for a cloud run.
   */
  delivery: z.enum(TURN_DELIVERY).optional(),
  undelivered: z.object({ code: z.string(), detail: z.string() }).optional(),
  /** The harness and model its message switched the run to, as asked. */
  switched: z.object({ harness: z.string().optional(), model: z.string().optional() }).optional(),
}).loose())
export type RunTurn = z.infer<typeof RunTurnSchema>

/** A Fin the run started, readable as a run by its own `run` ID. */
export const RunFinSchema = z.lazy(() => z.object({
  run: RunIdSchema,
  name: z.string(),
  harness: z.string().nullable(),
  /** The model it runs on, as its lead's roster says it; null until the run's log has been read for it. */
  model: z.string().nullable(),
  /**
   * Why it runs on another model than the one it was started for: a choice its harness doesn't list was passed over
   * for the next, as Mako said when it started it. Absent where it runs on what it was asked to.
   */
  tuned: z.string().optional(),
  place: z.string(),
  /** Where it stands, in the words of the lead's own roster: `starting`, `queued`, `working`, `waiting`, `done`, … */
  state: z.string(),
  /** The first line of its newest report. */
  last_report: z.string().nullable(),
}).loose())
export type RunFin = z.infer<typeof RunFinSchema>

export const RunSchema = z.lazy(() => z.object({
  /** The run's Thread's ID: what every other call names it by. */
  id: RunIdSchema,
  /** The conversation it's on now; a switch, move or continue may change it. */
  conversation: z.string().nullable(),
  /** For a Fin: the run that leads it. */
  parent: RunIdSchema.optional(),
  /** For a handoff (`to`): the Apex it went to. */
  apex: z.string().optional(),
  /** Opens the Thread in Mako's web app. */
  url: z.string(),
  status: RunStatusSchema,
  waiting: WaitingSchema.optional(),
  place: z.string(),
  harness: z.string().nullable(),
  model: z.string().nullable(),
  /** What the run asked for (or `full`), capped by its key. */
  access: ApiAccessSchema,
  title: z.string(),
  /** Things the caller should know about how it runs, in words: a harness running at a narrower access than asked. */
  notes: z.array(z.string()).optional(),
  /** The key that started it. */
  key: z.object({ id: z.string(), name: z.string() }),
  created_at: TimeSchema,
  /** Changes whenever anything here does: what `?wait&since=` compares. */
  updated_at: TimeSchema,
  events_url: z.string(),
  /** The Thread log's sequence number of the newest event, as `events` numbers them; null before the first. */
  last_event: z.number().int().nonnegative().nullable(),
  /** The newest settled turn's result. */
  result: RunResultSchema.optional(),
  turns: z.array(RunTurnSchema).default([]),
  fins: z.array(RunFinSchema).default([]),
  metadata: z.record(z.string(), z.string()),
}).loose())
export type Run = z.infer<typeof RunSchema>

export const RunGetQuerySchema = z.lazy(() => z.object({
  wait: z.coerce.number().int().min(0).max(RUN_WAIT_MAX_S).optional(),
  since: TimeSchema.optional(),
}))

export const RunListQuerySchema = z.lazy(() => z.object({
  /** One status or several, comma-separated. */
  status: z.string().transform((value) => value.split(",")).pipe(z.array(RunStatusSchema)).optional(),
  key: z.string().uuid().optional(),
  created_after: TimeSchema.optional(),
  created_before: TimeSchema.optional(),
  /** `metadata.<name>=<value>`, as many as needed, each must match. Read from the query by `runListMetadata`. */
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(400).optional(),
}).loose())

/** The `metadata.<name>=<value>` filters of a list query. */
export function runListMetadata(query: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(query).filter(([name]) => name.startsWith("metadata.")).map(([name, value]) => [name.slice("metadata.".length), value]))
}

export const RunListSchema = z.lazy(() => z.object({ data: z.array(RunSchema), next_cursor: z.string().nullable() }))

/**
 * How a message reaches a run that's working. `queue`: after the turn under way (or now, if none is). `steer`: into the
 * turn under way, where the harness takes it, else queued. `interrupt`: the turn under way stops, then this starts one.
 * To a run on a device that's off, everything queues in the account, in order: a steer or an interrupt is the next
 * message, a harness or model switch waits as its own item and applies once the turns before it settled, attachments
 * are kept in the account until delivered; each goes once when the device is back (`RunTurn.delivery`).
 */
export const DELIVERY = ["queue", "steer", "interrupt"] as const

export const RunMessageSchema = z.lazy(() => z.object({
  text: z.string().trim().min(1).max(200_000),
  attachments: z.array(AttachmentSchema).max(ATTACHMENTS_MAX).optional(),
  deliver: z.enum(DELIVERY).default("queue"),
  /** Another harness carries the conversation over to it (the Thread's transfer), with this message. Not for a Fin. */
  harness: HarnessIdSchema.optional(),
  model: ModelSchema.optional(),
  reasoning: ReasoningSchema.optional(),
}).strict())
export type RunMessage = z.input<typeof RunMessageSchema>

/** To a Fin's run ID, a message is the person's direct message to that Fin, its lead told in its next note. */
export const RunMessageAcceptedSchema = z.lazy(() => z.object({
  run: RunSchema,
  /** The message's own ID, derived from the `Idempotency-Key`. */
  message: z.object({ id: z.string(), deliver: z.enum(DELIVERY) }),
}))

/** An answer to the run's open ask: one of its options by ID (`ask.opened` lists them), or a question's answers. */
export const RunAnswerSchema = z.lazy(() => z.union([
  z.object({ ask: z.string().min(1).max(512), choice: z.string().min(1).max(512).nullable(), note: z.string().trim().min(1).max(4_000).optional() }).strict(),
  z.object({ ask: z.string().min(1).max(512), answers: z.record(z.string().max(512), z.array(z.string().max(4_000)).max(32)) }).strict(),
]))
export type RunAnswer = z.infer<typeof RunAnswerSchema>

export const RunStopSchema = z.lazy(() => z.object({}).strict())

// ---------------------------------------------------------------------------------------------------- places, harnesses

export const PlaceInfoSchema = z.lazy(() => z.object({
  id: z.string(),
  kind: z.enum(["cloud", "device"]),
  name: z.string(),
  online: z.boolean(),
  /** A device takes runs only once the person turned on "Accept API runs" on it. The cloud always does. */
  accepts_runs: z.boolean(),
  harnesses: z.array(HarnessIdSchema),
  /** Runs it can take now; null when it doesn't say. */
  room: z.object({ slots_free: z.number().int().nonnegative().nullable() }),
}).loose())
export const PlaceListSchema = z.lazy(() => z.object({ data: z.array(PlaceInfoSchema) }))

export const HarnessInfoSchema = z.lazy(() => z.object({
  id: HarnessIdSchema,
  name: z.string(),
  /** Where it can run: places by `id`. */
  places: z.array(z.string()),
  models: z.array(z.object({ id: z.string(), name: z.string().optional() }).loose()),
  /** The reasoning levels it takes, when it takes any. */
  reasoning: z.array(z.string()).optional(),
}).loose())
export const HarnessListSchema = z.lazy(() => z.object({ data: z.array(HarnessInfoSchema) }))

// ------------------------------------------------------------------------------------------------------------- problems

/**
 * Every refusal's code, with its HTTP status. A code is stable; its `detail` is words for a person and may change.
 * Some carry more: `harness_unavailable` its `nearest`, `rate_limited` and `no_slot` their `retry_after` (seconds).
 */
export const PROBLEM_CODES = [
  "invalid_request",
  "unauthenticated",
  "key_revoked",
  "key_expired",
  "plan_required",
  "spend_ceiling",
  "forbidden_scope",
  "person_only",
  "place_not_allowed",
  "repository_not_allowed",
  "access_not_allowed",
  "not_found",
  "idempotency_conflict",
  "conflict",
  "no_open_ask",
  "harness_unavailable",
  "place_unavailable",
  "unsupported",
  "rate_limited",
  "no_slot",
  "internal",
  "cloud_unavailable",
] as const
export type ProblemCode = (typeof PROBLEM_CODES)[number]
export const PROBLEM_STATUS = {
  invalid_request: 400,
  unauthenticated: 401,
  key_revoked: 401,
  key_expired: 401,
  plan_required: 402,
  spend_ceiling: 402,
  forbidden_scope: 403,
  person_only: 403,
  place_not_allowed: 403,
  repository_not_allowed: 403,
  access_not_allowed: 403,
  not_found: 404,
  idempotency_conflict: 409,
  conflict: 409,
  no_open_ask: 409,
  harness_unavailable: 422,
  place_unavailable: 422,
  unsupported: 422,
  rate_limited: 429,
  no_slot: 429,
  internal: 500,
  cloud_unavailable: 503,
} as const satisfies Record<ProblemCode, number>
export const PROBLEM_TYPE_PREFIX = "urn:mako:problem:"
export const PROBLEM_CONTENT_TYPE = "application/problem+json"

/** RFC 9457 problem details, with `code`. */
export const ProblemSchema = z.lazy(() => z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.enum(PROBLEM_CODES),
  instance: z.string().optional(),
  nearest: z.string().optional(),
  retry_after: z.number().int().nonnegative().optional(),
}).loose())
export type Problem = z.infer<typeof ProblemSchema>

const PROBLEM_TITLES = {
  invalid_request: "The request isn't valid",
  unauthenticated: "No valid key",
  key_revoked: "The key was revoked",
  key_expired: "The key expired",
  plan_required: "The plan doesn't include this",
  spend_ceiling: "A spending ceiling is reached",
  forbidden_scope: "The key's scopes don't allow this",
  person_only: "Only the person can do this",
  place_not_allowed: "The key can't use this place",
  repository_not_allowed: "The key can't use this repository",
  access_not_allowed: "The key's access is lower",
  not_found: "Not found",
  idempotency_conflict: "The Idempotency-Key was used with another request",
  conflict: "Conflict",
  no_open_ask: "Nothing is waiting for an answer",
  harness_unavailable: "That harness can't run there",
  place_unavailable: "That place can't take a run now",
  unsupported: "Not supported yet",
  rate_limited: "Too many requests",
  no_slot: "No room for another run",
  internal: "Something went wrong",
  cloud_unavailable: "The cloud can't take this now",
} satisfies Record<ProblemCode, string>

/** A problem for `code`, its status and title filled in. */
export function problem(code: ProblemCode, detail: string, extra: { instance?: string; nearest?: string; retry_after?: number } = {}): Problem {
  return { type: `${PROBLEM_TYPE_PREFIX}${code}`, title: PROBLEM_TITLES[code], status: PROBLEM_STATUS[code], detail, code, ...extra }
}

// ------------------------------------------------------------------------------------------------------------- webhooks

export const WEBHOOK_TIMESTAMP_HEADER = "Mako-Timestamp"
export const WEBHOOK_DELIVERY_HEADER = "Mako-Delivery"
export const WEBHOOK_SIGNATURE_HEADER = "Mako-Signature"
/** How long a delivery is retried, with backoff, before it's given up. */
export const WEBHOOK_RETRY_DAYS = 3

export const WebhookPayloadSchema = z.lazy(() => z.object({
  /** The delivery's ID, also in `Mako-Delivery`: the same on every retry, so a receiver can drop a repeat. */
  id: z.string(),
  type: WebhookEventSchema,
  created_at: TimeSchema,
  run: RunSchema,
}))
export type WebhookPayload = z.infer<typeof WebhookPayloadSchema>

/**
 * Mako's hook signature: `v1=` and the hex HMAC-SHA256, under the webhook secret, of `<timestamp>.<delivery>.<body>`,
 * the body exactly as sent (UTF-8 JSON). A receiver recomputes it from the three headers and the raw body, compares in constant time,
 * and refuses a timestamp more than five minutes from its clock.
 */
export async function webhookSignature(secret: string, timestamp: string, delivery: string, body: string): Promise<string> {
  const encoder = new TextEncoder()
  const signed = encoder.encode(`${timestamp}.${delivery}.${body}`)
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed))
  return `v1=${[...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`
}

// -------------------------------------------------------------------------------------------------------------- OpenAPI

type JsonSchema = z.core.JSONSchema.BaseSchema
type Method = "get" | "post" | "delete"
/** One call as OpenAPI writes it. */
type OpenApiResponse = { description: string; content?: { [mime: string]: { schema: JsonSchema | { $ref: string } } } }
type OpenApiOperation = { summary: string; security: object[]; responses: { [status: string]: OpenApiResponse }; parameters?: object[]; requestBody?: object }
type Operation = { summary: string; scope: ApiScope | "person"; body?: z.ZodType; query?: z.ZodType; path?: string; answer: z.ZodType; status: number; idempotent: boolean; errors: ProblemCode[] }

const schemaOf = (schema: z.ZodType, io: "input" | "output"): JsonSchema => z.toJSONSchema(schema, { io, unrepresentable: "any", reused: "inline" })
const COMMON_ERRORS: ProblemCode[] = ["unauthenticated", "key_revoked", "key_expired", "rate_limited", "internal"]
const START_ERRORS: ProblemCode[] = ["invalid_request", "forbidden_scope", "place_not_allowed", "repository_not_allowed", "access_not_allowed", "idempotency_conflict", "plan_required", "spend_ceiling", "no_slot", "harness_unavailable", "place_unavailable", "unsupported", "cloud_unavailable"]
const MESSAGE_ERRORS: ProblemCode[] = ["invalid_request", "forbidden_scope", "not_found", "idempotency_conflict", "harness_unavailable", "spend_ceiling", "conflict"]

/** Every call but the event stream, as `publicApiOpenApi` writes it. */
function operations(): Array<[Method, string, Operation]> {
  const run = (summary: string, scope: ApiScope, more: Partial<Operation> & Pick<Operation, "answer" | "errors">): Operation => ({ summary, scope, status: 200, idempotent: false, ...more })
  return [
    ["post", RUNS_PATH, run("Start a run", "runs:write", { body: RunStartSchema, answer: RunSchema, status: 201, idempotent: true, errors: START_ERRORS })],
    ["get", RUNS_PATH, run("List runs", "runs:read", { query: RunListQuerySchema, answer: RunListSchema, errors: ["invalid_request", "forbidden_scope"] })],
    ["get", `${RUNS_PATH}/{run}`, run("Read a run, optionally waiting for it to change", "runs:read", { path: "run", query: RunGetQuerySchema, answer: RunSchema, errors: ["invalid_request", "forbidden_scope", "not_found"] })],
    ["post", `${RUNS_PATH}/{run}/messages`, run("Continue, steer or interrupt a run, optionally switching harness or model", "runs:write", { path: "run", body: RunMessageSchema, answer: RunMessageAcceptedSchema, status: 202, idempotent: true, errors: MESSAGE_ERRORS })],
    ["post", `${RUNS_PATH}/{run}/answer`, run("Answer the question or approval a run waits on", "runs:write", { path: "run", body: RunAnswerSchema, answer: RunSchema, errors: ["invalid_request", "forbidden_scope", "not_found", "no_open_ask"] })],
    ["post", `${RUNS_PATH}/{run}/stop`, run("Stop a run's turn", "runs:write", { path: "run", body: RunStopSchema, answer: RunSchema, errors: ["forbidden_scope", "not_found"] })],
    ["get", PLACES_PATH, run("Where runs can go", "runs:read", { answer: PlaceListSchema, errors: [] })],
    ["get", HARNESSES_PATH, run("What can run them, and where", "runs:read", { answer: HarnessListSchema, errors: [] })],
    ["post", KEYS_PATH, { summary: "Make a key (its secret is shown this once)", scope: "person", body: ApiKeyCreateSchema, answer: ApiKeyCreatedSchema, status: 201, idempotent: false, errors: ["invalid_request", "person_only"] }],
    ["get", KEYS_PATH, { summary: "List keys", scope: "person", answer: ApiKeyListSchema, status: 200, idempotent: false, errors: ["person_only"] }],
    ["delete", `${KEYS_PATH}/{key}`, { summary: "Revoke a key", scope: "person", path: "key", answer: z.object({}), status: 200, idempotent: false, errors: ["person_only", "not_found"] }],
  ]
}

function operationObject(operation: Operation): OpenApiOperation {
  const parameters: object[] = []
  if (operation.path) parameters.push({ name: operation.path, in: "path", required: true, schema: operation.path === "key" ? { type: "string", format: "uuid" } : schemaOf(RunIdSchema, "input") })
  if (operation.idempotent) parameters.push({ name: IDEMPOTENCY_HEADER, in: "header", required: true, schema: schemaOf(IdempotencyKeySchema, "input") })
  if (operation.query) {
    const query = schemaOf(operation.query, "input")
    for (const [name, schema] of Object.entries(query.properties ?? {})) parameters.push({ name, in: "query", required: (query.required ?? []).includes(name), schema })
  }
  const answer = { content: { "application/json": { schema: schemaOf(operation.answer, "output") } } }
  const responses = new Map<string, OpenApiResponse>([[String(operation.status), { description: "OK", ...answer }]])
  if (operation.idempotent) responses.set("200", { description: "A repeat of the same request: the same answer", ...answer })
  const codes = new Map<number, ProblemCode[]>()
  for (const code of new Set([...operation.errors, ...COMMON_ERRORS])) codes.set(PROBLEM_STATUS[code], [...(codes.get(PROBLEM_STATUS[code]) ?? []), code])
  for (const [status, named] of codes) responses.set(String(status), { description: named.join(", "), content: { [PROBLEM_CONTENT_TYPE]: { schema: { $ref: "#/components/schemas/Problem" } } } })
  const security = operation.scope === "person" ? [{ person: [] }] : [{ key: [operation.scope] }]
  const written: OpenApiOperation = { summary: operation.summary, security, responses: Object.fromEntries(responses) }
  if (parameters.length > 0) written.parameters = parameters
  if (operation.body) written.requestBody = { required: true, content: { "application/json": { schema: schemaOf(operation.body, "input") } } }
  return written
}

/** The API as OpenAPI 3.1, generated from the schemas above: what `GET /v1/openapi.json` serves. */
export function publicApiOpenApi() {
  const paths = new Map<string, Partial<Record<Method, OpenApiOperation>>>()
  for (const [method, path, operation] of operations()) paths.set(path, { ...paths.get(path), [method]: operationObject(operation) })
  const events: OpenApiOperation = { summary: "The run's events as Server-Sent Events (schema: @mako/protocol/run-events)", security: [{ key: ["runs:read"] }], parameters: [{ name: "run", in: "path", required: true, schema: schemaOf(RunIdSchema, "input") }], responses: { "200": { description: "An event stream", content: { "text/event-stream": { schema: { type: "string" as const } } } } } }
  paths.set(`${RUNS_PATH}/{run}/events`, { get: events })
  const payload = schemaOf(WebhookPayloadSchema, "output")
  return {
    openapi: "3.1.0",
    info: { title: "Mako API", version: String(PUBLIC_API_VERSION), description: "Start, continue, steer and read Mako runs: each an ordinary Thread of the person's." },
    servers: [{ url: PUBLIC_API_ORIGIN }],
    paths: Object.fromEntries(paths),
    webhooks: Object.fromEntries(WEBHOOK_EVENTS.map((event) => [event, { post: { summary: `Sent on ${event}, signed in ${WEBHOOK_SIGNATURE_HEADER}`, requestBody: { content: { "application/json": { schema: payload } } }, responses: { "200": { description: "Received" } } } }])),
    components: {
      schemas: { Problem: schemaOf(ProblemSchema, "output") },
      securitySchemes: {
        key: { type: "http", scheme: "bearer", description: `A key, ${API_KEY_PREFIX}…` },
        person: { type: "http", scheme: "bearer", description: "The person's own session, from a device or the web app" },
      },
    },
  }
}

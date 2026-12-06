import { z } from "zod"
import {
  CursorSdkDeltaSchema,
  CursorSdkMessageSchema,
  CursorSdkModelParamSchema,
  CursorSdkModelSelectionSchema,
  CursorSdkTokenUsageSchema,
} from "@mako/sessions/cursor-sdk-content"

/**
 * The line protocol between the host and the Cursor SDK child.
 *
 * The SDK runs an agent in-process, and Mako runs every coding agent in a
 * provider-owned process, so the SDK lives in a Node child spawned from the
 * host's own executable. Host and child exchange one JSON document per line:
 * the host sends requests, the child answers each by id and pushes events
 * (streamed messages, deltas, turn results, the sign-in URL) on its own.
 *
 * Everything the child forwards from the SDK is parsed through these schemas
 * first, so the host never types against the SDK's own declarations — its
 * delta union alone is fifty thousand lines — and a change in the SDK's shape
 * fails here, at the boundary, rather than somewhere in a transcript.
 */
export const CURSOR_SDK_WIRE_VERSION = 6

/** The largest line either side accepts: a tool result the SDK truncated is still under this. */
export const CURSOR_SDK_MAX_LINE_BYTES = 16 * 1024 * 1024

/**
 * How the child ends itself, one code per handler, so the host can name the
 * cause even when the protocol pipe is the thing that broke. The SDK never
 * exits the process on its own.
 */
export const CURSOR_SDK_EXIT = {
  closed: 0,
  fatal: 70,
  stdinError: 71,
  stdoutError: 72,
  stderrError: 73,
  closeTimedOut: 74,
} as const

const EXIT_REASONS = new Map<number, string>([
  [CURSOR_SDK_EXIT.fatal, "an uncaught error, reported on the line before"],
  [CURSOR_SDK_EXIT.stdinError, "its request pipe failed"],
  [CURSOR_SDK_EXIT.stdoutError, "its protocol pipe failed"],
  [CURSOR_SDK_EXIT.stderrError, "its diagnostics pipe failed"],
  [CURSOR_SDK_EXIT.closeTimedOut, "closing after the host left took too long"],
])

export function cursorSdkExitReason(code: number | null): string | undefined {
  return code === null ? undefined : EXIT_REASONS.get(code)
}

export const JsonValueSchema = z.json()
export type JsonValue = z.infer<typeof JsonValueSchema>

export const SdkModelListItemSchema = z.lazy(() => z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  parameters: z
    .array(
      z.object({
        id: z.string(),
        displayName: z.string().optional(),
        values: z.array(z.object({ value: z.string(), displayName: z.string().optional() })),
      })
    )
    .optional(),
  variants: z
    .array(
      z.object({
        params: z.array(CursorSdkModelParamSchema),
        displayName: z.string(),
        description: z.string().optional(),
        isDefault: z.boolean().optional(),
      })
    )
    .optional(),
}))
export type SdkModelListItem = z.infer<typeof SdkModelListItemSchema>

export const SdkImageSchema = z.lazy(() => z.object({ data: z.string(), mimeType: z.string() }))
export type SdkImage = z.infer<typeof SdkImageSchema>

export const SdkMcpServerSchema = z.lazy(() => z.union([
  z.object({
    type: z.literal("stdio"),
    command: z.string(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
  }),
  z.object({
    type: z.enum(["http", "sse"]),
    url: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]))
export type SdkMcpServer = z.infer<typeof SdkMcpServerSchema>

/** Results a run's checkpoints kept for calls its stream never ended (`CursorSdkRunCheckpoints`). */
export const SdkSettledCallsSchema = z.lazy(() => z.array(z.object({ callId: z.string(), output: z.string(), failed: z.boolean() })))
export type SdkSettledCalls = z.infer<typeof SdkSettledCallsSchema>

export const SdkRunResultSchema = z.lazy(() => z.object({
  runId: z.string(),
  status: z.enum(["finished", "error", "cancelled"]),
  error: z.object({ message: z.string(), code: z.string().optional() }).optional(),
  model: CursorSdkModelSelectionSchema.optional(),
  durationMs: z.number().optional(),
  usage: CursorSdkTokenUsageSchema.optional(),
  /** What the run's last checkpoint kept for calls still open when it ended. */
  settled: SdkSettledCallsSchema.optional(),
  /** The agent's turn had ended and no more work had begun when the run did (`turnEndedAfter`). */
  turnEnded: z.literal(true).optional(),
}))
export type SdkRunResult = z.infer<typeof SdkRunResultSchema>

/** SDK updates that begin more work in a run: after one, a turn that had ended is going on again. */
const TURN_WORK = new Set(["step-started", "user-message-appended", "text-delta", "thinking-delta", "partial-tool-call", "tool-call-started"])

/**
 * Whether the agent's turn has ended once the SDK's update `type` arrives,
 * given whether it had before. A run can go on after `turn-ended` (a resume
 * from an older checkpoint, a stop hook's follow-up), so only an end with no
 * work begun after it counts.
 */
export function turnEndedAfter(ended: boolean, type: string): boolean {
  return type === "turn-ended" || (ended && !TURN_WORK.has(type))
}

export const SdkAuthStatusSchema = z.lazy(() => z.discriminatedUnion("status", [
  z.object({ status: z.literal("logged-out") }),
  z.object({
    status: z.literal("logged-in"),
    email: z.string().optional(),
    apiKeyExpiresAtMs: z.number().optional(),
  }),
]))
export type SdkAuthStatus = z.infer<typeof SdkAuthStatusSchema>

/** How the SDK classified a failure; the host turns this into user guidance. */
export const SdkErrorKindSchema = z.enum([
  "authentication",
  "rate-limit",
  "configuration",
  "busy",
  "network",
  "not-found",
  "unknown",
])
export type SdkErrorKind = z.infer<typeof SdkErrorKindSchema>

/** Closed native error codes only; nested error text can contain endpoints or secrets. */
export const CursorNetworkCauseSchema = z.enum([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN",
  "ENETUNREACH", "EHOSTUNREACH", "EPIPE", "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID",
])

export const SdkWireErrorSchema = z.lazy(() => z.object({
  message: z.string(),
  kind: SdkErrorKindSchema,
  code: z.string().optional(),
  retryable: z.boolean().optional(),
  networkCauses: z.array(CursorNetworkCauseSchema).max(8).optional(),
}))
export type SdkWireError = z.infer<typeof SdkWireErrorSchema>

// ---------------------------------------------------------------------------
// Requests: host → child. One agent handle per child.

export const SdkImportSourceSchema = z.lazy(() => z.object({
  /** The legacy `store.db`. */
  path: z.string(),
  /** The legacy row's catalog identity, recorded on the agent so the two collapse. */
  identity: z.string(),
  /** The workspace and title the legacy row carried; the store itself records neither. */
  cwd: z.string().optional(),
  name: z.string().optional(),
}))
export type SdkImportSource = z.infer<typeof SdkImportSourceSchema>

/** `CallThread` on the wire. */
const SdkCallThreadSchema = z.lazy(() => z.object({
  folder: z.string().optional(),
  worktree: z.string().optional(),
  main: z.string().optional(),
  recipe: z.discriminatedUnion("kind", [z.object({ kind: z.literal("ready"), processes: z.array(z.string()) }), z.object({ kind: z.literal("none") })]).optional(),
  computer: z.boolean().optional(),
}))

export const SdkOpenParamsSchema = z.object({
  cwd: z.string(),
  /** Mako's own state root; the SDK's default would scatter stores under `~/.cursor/projects`. */
  stateRoot: z.string(),
  agentId: z.string(),
  /** `true` creates the agent under `agentId`; `false` resumes the one that exists. */
  create: z.boolean(),
  name: z.string().optional(),
  model: CursorSdkModelSelectionSchema.optional(),
  mcpServers: z.record(z.string(), SdkMcpServerSchema).optional(),
  /** Leave out Cursor's `task` tool: the Thread's background and parallel work goes through Mako (`spawnsRemoved`). */
  noTask: z.boolean().optional(),
  /** The Thread as its shell commands are routed (`routeShellCall`); absent where Mako serves no tools. */
  calls: SdkCallThreadSchema.optional(),
  /** HTTP/1.1 with SSE for the agent stream; the child's default. `false` uses the SDK's HTTP/2. */
  http1: z.boolean().optional(),
  /**
   * With `create: false`: the `cursor-agent` store this agent continues. The
   * child copies it into the state root under `agentId` (or, when that id
   * already names another import, under a fresh id) the first time, and
   * resumes the agent it finds every time after.
   */
  importFrom: SdkImportSourceSchema.optional(),
  /**
   * With `create: false`: the agent and run this agent forks from. The child
   * makes `agentId` a new agent holding the source's blobs, starting at the
   * root the run checkpointed last (`fork.ts`), and resumes it.
   */
  forkFrom: z.object({ agentId: z.string(), runId: z.string() }).optional(),
  /** The host's `NativeStores` mode: a strict host's child reads Cursor's stores at the file level and imports none. */
  strictStores: z.boolean(),
})

/**
 * The child's one-shot mode, `child.js --headless <spec>`: open the agent,
 * run the prompt its standard input carries to its end (never the command
 * line, which every user of the machine can read), print the reply's text,
 * and exit 0 when the run finished.
 * Any other ending exits 1 with its reason as the last stderr line; SIGTERM
 * cancels the run first. Mako's headless replies and automations run this.
 * The agent's workspace is the folder the process starts in.
 */
export const CURSOR_SDK_HEADLESS = "--headless"
export const SdkHeadlessSpecSchema = SdkOpenParamsSchema.pick({
  stateRoot: true, agentId: true, create: true, model: true, importFrom: true, strictStores: true,
})
export type SdkHeadlessSpec = z.infer<typeof SdkHeadlessSpecSchema>

export const SdkSendParamsSchema = z.lazy(() => z.object({
  /** Mako's id for the turn; every message, delta and result of the run carries it back. */
  turn: z.string(),
  /** The Thread as its shell commands are routed from this send on (`SdkOpenParams.calls`). */
  calls: SdkCallThreadSchema.optional(),
  text: z.string(),
  images: z.array(SdkImageSchema).optional(),
  model: CursorSdkModelSelectionSchema.optional(),
  /** Cursor's Plan mode for this send: the agent proposes a plan with `createPlan` and changes nothing. */
  plan: z.boolean().optional(),
}))

/**
 * A side question, answered by a copy of the agent the child makes for the
 * side conversation and deletes when it closes. The copy runs with read-only
 * tools; a follow-up continues it, and `earlier` restores a side conversation
 * the copy no longer holds (after the child restarted).
 */
export const SdkSideParamsSchema = z.lazy(() => z.object({
  side: z.string(),
  question: z.string(),
  earlier: z.array(z.object({ question: z.string(), answer: z.string() })),
}))

export const SdkRequestSchema = z.lazy(() => z.discriminatedUnion("method", [
  z.object({ id: z.number(), method: z.literal("hello") }),
  z.object({ id: z.number(), method: z.literal("open"), params: SdkOpenParamsSchema }),
  /**
   * Before `open`, a child spawned ahead takes the session's environment and folder as its own, as if it had been
   * spawned with them: what it holds of its spawn's is its loaded SDK, its connection and its credential, which the
   * host takes only when the session's credential is the same.
   */
  z.object({ id: z.number(), method: z.literal("adopt"), params: z.object({ cwd: z.string(), env: z.record(z.string(), z.string()) }) }),
  z.object({ id: z.number(), method: z.literal("send"), params: SdkSendParamsSchema }),
  z.object({ id: z.number(), method: z.literal("steer"), params: z.object({ text: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("cancel") }),
  z.object({ id: z.number(), method: z.literal("active") }),
  z.object({ id: z.number(), method: z.literal("close") }),
  z.object({ id: z.number(), method: z.literal("models") }),
  z.object({ id: z.number(), method: z.literal("authStatus") }),
  z.object({ id: z.number(), method: z.literal("login") }),
  z.object({ id: z.number(), method: z.literal("logout") }),
  z.object({ id: z.number(), method: z.literal("me") }),
  z.object({ id: z.number(), method: z.literal("side"), params: SdkSideParamsSchema }),
  z.object({ id: z.number(), method: z.literal("sideStop"), params: z.object({ side: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("sideClose"), params: z.object({ side: z.string() }) }),
]))
export type SdkRequest = z.infer<typeof SdkRequestSchema>
export type SdkMethod = SdkRequest["method"]

// ---------------------------------------------------------------------------
// Results: child → host, one per request.

export const SdkResultSchemas = {
  hello: z.object({ wire: z.number(), sdkVersion: z.string(), node: z.string(), ripgrep: z.boolean().optional() }),
  open: z.object({
    agentId: z.string(),
    model: CursorSdkModelSelectionSchema.optional(),
    /** Set when this open copied a `cursor-agent` store into a new agent. */
    imported: z.boolean().optional(),
    /** Verified origin for both a fresh copy and a previously indexed import. */
    importSource: z.string().optional(),
    /** Checkpoint of the snapshot actually copied, including existing imports. */
    importRevision: z.string().min(1).optional(),
  }),
  send: z.object({ runId: z.string() }),
  steer: z.object({ outcome: z.enum(["complete_delivered", "revert_to_followup"]) }),
  cancel: z.object({}),
  /**
   * The turn the child is running or still starting, if any. Before
   * answering, the child writes the turn's messages again under its id.
   * `truncated` says the oldest of them no longer fit the replay budget.
   */
  active: z.object({
    turn: z.string().optional(),
    runId: z.string().optional(),
    starting: z.boolean().optional(),
    truncated: z.boolean().optional(),
  }),
  close: z.object({}),
  adopt: z.object({}),
  models: z.object({ models: z.array(SdkModelListItemSchema) }),
  authStatus: SdkAuthStatusSchema,
  /**
   * The browser sign-in's minted key, handed to the host and nowhere else:
   * the child persists nothing (`store: null`), the host encrypts the key
   * with the OS keychain and passes it back to children in their environment.
   */
  login: z.object({
    apiKey: z.string(),
    email: z.string().optional(),
    apiKeyExpiresAtMs: z.number(),
  }),
  logout: z.object({}),
  me: z.object({
    email: z.string().optional(),
    name: z.string().optional(),
    apiKeyName: z.string(),
    createdAt: z.string(),
  }),
  side: z.object({ text: z.string() }),
  sideStop: z.object({}),
  sideClose: z.object({}),
} satisfies Record<SdkMethod, z.ZodType>
export type SdkResult<Method extends SdkMethod> = z.infer<(typeof SdkResultSchemas)[Method]>

export const SdkResponseSchema = z.lazy(() => z.union([
  z.object({ id: z.number(), ok: z.literal(true), result: JsonValueSchema.optional() }),
  z.object({ id: z.number(), ok: z.literal(false), error: SdkWireErrorSchema }),
]))
export type SdkResponse = z.infer<typeof SdkResponseSchema>

// ---------------------------------------------------------------------------
// Events: child → host, unsolicited.

export const SdkEventSchema = z.lazy(() => z.discriminatedUnion("event", [
  /**
   * `seq` counts the turn's messages from 0 and travels with a replayed
   * message unchanged, so the host can tell a message it was shown before.
   */
  z.object({ event: z.literal("message"), turn: z.string(), seq: z.number().int().nonnegative().optional(), message: CursorSdkMessageSchema }),
  z.object({ event: z.literal("delta"), turn: z.string(), delta: CursorSdkDeltaSchema }),
  /** Calls the run moved past without its stream ending them, settled from a checkpoint Cursor saved since. */
  z.object({ event: z.literal("settled"), turn: z.string(), calls: SdkSettledCallsSchema }),
  z.object({ event: z.literal("result"), turn: z.string(), result: SdkRunResultSchema }),
  /**
   * How full the context is, as the checkpoint Cursor just saved records it
   * (`parseRootContext`): written each time the open agent's root moves to
   * one with a new reading, so once after each model call, and once as the
   * agent opens from its latest root (no `turn`).
   */
  z.object({
    event: z.literal("context"),
    turn: z.string().optional(),
    used: z.number().int().nonnegative(),
    size: z.number().int().positive(),
    /** Cursor's own estimate of what fills it, by category, summing to `used`. */
    categories: z.array(z.object({ id: z.string(), label: z.string(), tokens: z.number().int().nonnegative() })).optional(),
  }),
  /**
   * Cursor summarized the conversation: the open agent's latest checkpoint
   * archived `window` (its `summary_archives`), which SDK 1.0.31 streams
   * nothing about. `tokensBefore` is the last reading before that root, which
   * still repeats it; the checkpoint after the next model call measures what
   * the summary left. Written ahead of the root's `context`. `drawn`: the
   * agent's newest summary as it opens, whose marker an earlier child drew;
   * with `tokensAfter` when a root since has measured it, else still
   * waiting for the next reading.
   */
  z.object({
    event: z.literal("compaction"),
    turn: z.string().optional(),
    window: z.string(),
    summary: z.string().optional(),
    tokensBefore: z.number().int().nonnegative().optional(),
    tokensAfter: z.number().int().nonnegative().optional(),
    drawn: z.literal(true).optional(),
  }),
  /**
   * The SDK resumed the turn's run from a checkpoint older than calls that
   * had already run, and sent `text` (`resumeAccountText`) as a message on
   * that checkpoint first, naming them (`calls`) and what moved in the checkout.
   */
  z.object({ event: z.literal("resumed"), turn: z.string(), text: z.string(), calls: z.number().int().positive() }),
  /** The side answer's text as it streams. */
  z.object({ event: z.literal("side-delta"), side: z.string(), text: z.string() }),
  z.object({ event: z.literal("login-url"), url: z.string() }),
  z.object({ event: z.literal("log"), level: z.enum(["info", "warn"]), message: z.string() }),
]))
export type SdkEvent = z.infer<typeof SdkEventSchema>

/** Everything the child writes: a response or an event. */
export const SdkChildLineSchema = z.lazy(() => z.union([SdkResponseSchema, SdkEventSchema]))
export type SdkChildLine = z.infer<typeof SdkChildLineSchema>

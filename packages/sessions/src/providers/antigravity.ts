import { existsSync, lstatSync, readdirSync } from "node:fs"
import { readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import { onWindows } from "../platform.js"
import { z } from "zod"
import { withoutMakoFraming, type Entry, type ThreadRef } from "../format.js"
import { WIRE, WireReader } from "../proto-wire.js"
import { isReplyEntry, type TurnUsage } from "../entries.js"
import type { AttachmentContent, ToolDetail } from "../content.js"
import { agyArtifact, agyCommandOutput, agyMcpName, agyPlanEntries, agyProxiedCall, AgySteps, agyStoredTokens, type ProtoFields } from "../harnesses/antigravity.js"
import { tokenSum, type HarnessTokens } from "../harnesses/tokens.js"
import type { NativeStores } from "../read-only-sqlite.js"
import { carryOnEvent, compactionEvent, retriesEvent, TURN_FAILED, turnFailedEvent, usageLimitEvent, type TranscriptEvent } from "../events.js"
import { agyFolder } from "./antigravity-workspace.js"
import type { NativeFile, SessionProvider } from "./types.js"
import { CHILD_LIMIT, type ChildTranscript } from "../children.js"
import { backgroundCommandTurn, causeBody, subagentTurn, type ProviderTurnCause } from "../provider-turn.js"

const idFile = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.db$/i
export const AGY_KEY_DATA = "mako-antigravity-key"
/** Where `agy acp` kept a Google sign-in's conversations without `--app-data-dir` before 1.5.19; still read. */
const AGY_ACP_DATA = "antigravity-acp"
/**
 * The one conversation store: where agy keeps a Google sign-in's conversations by default from 1.5.19 (the terminal
 * CLI's and `agy acp`'s), and where every other account's folder links its conversations (`ensureAgyAccountDirectory`).
 */
export const AGY_CLI_DATA = "antigravity-cli"
const DATA_DIRECTORIES = [AGY_ACP_DATA, AGY_CLI_DATA, AGY_KEY_DATA]
const keyProfile = /^mako-antigravity-key\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
/** A Google sign-in Mako keeps beside the default one, by its account's name (`antigravityAccounts`). */
const signInProfile = /^mako-antigravity-account\.[a-z0-9][a-z0-9-]{0,62}$/
const accountProfile = (name: string) => keyProfile.test(name) || signInProfile.test(name)
/** The app data dir of an account Mako keeps beside the default: a saved key's, or a Google sign-in's by its name. */
export const agySignInDirectory = (account: string) => `mako-antigravity-account.${account}`
/**
 * The record root a data folder is kept under. A saved key's folder is named with a dot (`mako-antigravity-key.<id>`),
 * which a root's name can't hold, so its root is the same name with a dash: refused, every Session under it went unheld.
 */
const rootName = (directory: string) => directory.replace(".", "-")
/**
 * The app data dir a launch names (`--app-data-dir`), always named so the store never depends on a build's default: an
 * account Mako keeps apart has its own (`MAKO_AGY_DATA_DIRECTORY`); a key from the environment keeps Mako's folder for
 * keys; a Google sign-in, the default store.
 */
export function agyDataDirectory(env: NodeJS.ProcessEnv): string {
  const profile = env.MAKO_AGY_DATA_DIRECTORY
  if (profile && (env.GEMINI_API_KEY ? keyProfile.test(profile) : signInProfile.test(profile))) return profile
  return env.GEMINI_API_KEY ? AGY_KEY_DATA : AGY_CLI_DATA
}
/**
 * Where Mako keeps the app data dirs an account's launches run in beside its own folder, while that one is taken by
 * another running agy: `mako-antigravity-runs/<account's folder>/<n>`. agy 1.5.22 resumes, as it starts, every
 * conversation its folder's `conversation_summaries.db` says was running, whichever process runs it, so two agy on one
 * folder take each other's turns (`claimAgyRunDirectory`).
 */
export const AGY_RUNS = "mako-antigravity-runs"
/** The app data dir a launch runs in (`MAKO_AGY_RUN_DIRECTORY`): its account's folder, or one of Mako's beside it. */
export function agyRunDirectory(env: NodeJS.ProcessEnv): string {
  const account = agyDataDirectory(env)
  const run = onWindows() ? env.MAKO_AGY_RUN_DIRECTORY?.replaceAll("\\", "/") : env.MAKO_AGY_RUN_DIRECTORY
  return run && (run === account || isAgyRunOf(account, run)) ? run : account
}
/** Whether `directory` is one Mako runs `account`'s launches in beside its own folder. */
export function isAgyRunOf(account: string, directory: string): boolean {
  const [runs, of, slot, ...rest] = directory.split("/")
  return runs === AGY_RUNS && of === account && !rest.length && /^(?:[1-9]\d{0,3}|idle)$/.test(slot ?? "")
}
/** Whether a data folder's conversations are the shared store's, linked (`ensureAgyAccountDirectory`). */
function linksShared(gemini: string, directory: string): boolean {
  try {
    return lstatSync(join(gemini, directory, "conversations")).isSymbolicLink()
  } catch {
    return false
  }
}
/** Where a conversation's database is: the shared store's path for an account whose folder links it, else its own. */
export function agyConversationPath(env: NodeJS.ProcessEnv, id: string): string | undefined {
  if (!idFile.test(id + ".db")) return undefined
  const gemini = env.GEMINI_HOME || join(env.HOME || homedir(), ".gemini")
  const directory = agyDataDirectory(env)
  return join(gemini, linksShared(gemini, directory) ? AGY_CLI_DATA : directory, "conversations", id + ".db")
}

/**
 * A Gemini API error as agy words it, in a failed attempt's step, its executor's failure and its log:
 * `Error 429, Message: You exceeded your current quota., Status: RESOURCE_EXHAUSTED, Details: [map[…]]` (a Gemini API
 * key), or `RESOURCE_EXHAUSTED (code 429): Individual quota reached. … Resets in 4m42s.` (a Google sign-in), which agy
 * 1.5 may follow with the HTTP response's JSON body, pretty-printed or compact, after control characters. `limit`:
 * the account's quota or rate limit refused it, by its status (429, `RESOURCE_EXHAUSTED`) or its reason
 * (`QUOTA_EXHAUSTED`, as a Go map's `reason:…` or the body's `"reason": "…"`); `resetsAt` when the error names the
 * moment (`quotaResetTimeStamp`, either way).
 */
export interface AgyApiError {
  code: number
  status: string
  message: string
  limit: boolean
  resetsAt?: number
  /** The Gemini API quota that refused it, by the length its `quotaId` names (`…PerMinute`, `…PerDay`). */
  window?: string
  /**
   * Google wants the person to verify their account first (a 403 whose body's `ErrorInfo` says `VALIDATION_REQUIRED`):
   * an unverified Google account signs in and lists models, then fails every turn. `url` is the page Google named for
   * it, only where it is Google's own sign-in continuation (`GOOGLE_VERIFICATION_PAGE`).
   */
  verify?: { url?: string }
}

const API_ERROR = /\bError (\d{3}), Message: (.*?), Status: ([A-Z_]+|\d{3}[^,]*)(?:, Details: |$)/s
// The message ends at the first control character: agy 1.5 writes the response's status line and body after one.
const STATUS_ERROR = /\b([A-Z][A-Z_]{3,}) \(code (\d{3})\): (\P{Cc}*)/u
const QUOTA_WINDOWS: readonly (readonly [RegExp, string])[] = [[/PerMinute\b/, "Per-minute limit"], [/PerHour\b/, "Hourly limit"], [/PerDay\b/, "Daily limit"]]
const QUOTA_ID = /\bquotaId"?\s*:\s*"?([A-Za-z]+)/
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/
const RESET_STAMP = /\bquotaResetTimeStamp"?\s*:\s*"?(\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d))/

/**
 * The page Google names for verifying an account, and nothing else: its sign-in continuation on accounts.google.com,
 * with no whitespace, control character, backslash or fragment, as T3 Code allows it (#41210).
 */
const GOOGLE_VERIFICATION_PAGE = /^https:\/\/accounts\.google\.com\/(?:v3\/)?signin\/continue\?[^\s\p{Cc}\\#]+$/u
const ErrorBody = z.lazy(() => z.object({ error: z.object({ details: z.array(z.unknown()) }) }))
const ValidationInfo = z.lazy(() => z.object({
  "@type": z.literal("type.googleapis.com/google.rpc.ErrorInfo"),
  reason: z.literal("VALIDATION_REQUIRED"),
  metadata: z.object({ validation_url: z.string().catch("") }).partial().nullish(),
}))

/** Each `{"error": …}` object the text carries whole, parsed: the HTTP bodies agy appends to its errors. */
function errorBodies(text: string): z.infer<typeof ErrorBody>[] {
  const bodies: z.infer<typeof ErrorBody>[] = []
  for (const start of text.matchAll(/\{\s*"error"\s*:/g)) {
    const json = balancedObject(text, start.index)
    if (json === undefined) continue
    try {
      const body = ErrorBody.safeParse(JSON.parse(json)).data
      if (body) bodies.push(body)
    } catch {
      // Not JSON after all: the words around it still read.
    }
  }
  return bodies
}

/** The object that opens at `start`, up to the brace that closes it, strings' braces aside; undefined when it never closes. */
function balancedObject(text: string, start: number): string | undefined {
  let depth = 0
  let quoted = false
  let escaped = false
  for (let at = start; at < text.length; at += 1) {
    const char = text[at]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === "{") depth += 1
    else if (char === "}" && --depth === 0) return text.slice(start, at + 1)
  }
  return undefined
}

/** Google's ask to verify the account, where an error body carries one, and the page it named if that page is Google's. */
function verification(text: string): AgyApiError["verify"] {
  for (const body of errorBodies(text))
    for (const detail of body.error.details) {
      const info = ValidationInfo.safeParse(detail).data
      if (!info) continue
      const url = info.metadata?.validation_url
      return url && GOOGLE_VERIFICATION_PAGE.test(url) ? { url } : {}
    }
  return undefined
}

export function agyApiError(text: string): AgyApiError | undefined {
  const api = API_ERROR.exec(text)
  const named = api ? undefined : STATUS_ERROR.exec(text)
  const [code, status, message] = api ? [api[1]!, api[3]!, api[2]!] : named ? [named[2]!, named[1]!, named[3]!] : []
  if (!code || !status || message === undefined) return undefined
  const resetsAt = Date.parse(RESET_STAMP.exec(text)?.[1] ?? "")
  const limit = code === "429" || status === "RESOURCE_EXHAUSTED" || QUOTA_EXHAUSTED.test(text)
  const quota = QUOTA_ID.exec(text)?.[1]
  const window = quota ? QUOTA_WINDOWS.find(([pattern]) => pattern.test(quota))?.[1] : undefined
  const verify = code === "403" ? verification(text) : undefined
  return { code: Number(code), status, message: message.trim(), limit, ...Number.isFinite(resetsAt) && { resetsAt }, ...limit && window && { window }, ...verify && { verify } }
}

/** "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)": Gemini's words, then its code and status. */
export function agyErrorWords(error: AgyApiError): string {
  return `${error.message || "The model request failed."} (${error.code} ${error.status})`
}

/**
 * The marker for the error that ended agy's turn: the turn failed, as a usage limit when Gemini said so. agy says it
 * live as an agent message (`\n⚠ agent executor error: generating and executing: <error>\n`) and keeps it as the
 * turn's last error step; both read the same.
 */
export function agyFailureEvent(text: string): TranscriptEvent {
  const failure = text.replace(/^\s*(?:⚠\s*)?agent executor error:\s*/, "").replace(/^generating and executing:\s*/, "").trim()
  const api = agyApiError(failure)
  const marker = turnFailedEvent(api ? agyErrorWords(api) : failure.split("\n")[0])
  return api?.limit ? usageLimitEvent(marker, { ...api.window && { window: api.window }, ...api.resetsAt !== undefined && { resetsAt: api.resetsAt } }) : marker
}

/**
 * What agy sends live as an agent message when its executor gave up on the turn, or its process lost the agent that
 * runs turns ("Agent connection was lost and could not be re-established: …", which Mako carries on in a new
 * process): its failure, not the model's words.
 */
export function agyExecutorFailure(text: string): TranscriptEvent | undefined {
  if (/^\s*⚠ agent executor error: /.test(text)) return agyFailureEvent(text)
  const lost = /^\s*(?:⚠\s*)?(Agent connection was lost and could not be re-established[^\n]*)/.exec(text)?.[1]
  return lost ? turnFailedEvent(lost.trim()) : undefined
}

/**
 * A protobuf message's fields by number, its varints apart from its length-delimited values; fixed-width ones skipped.
 * A repeated field's values are appended in place: copying the list at each one made a message of n of them cost n²,
 * 6.3 s for 64,000 on the loop of whatever read the store, and a 38 MB conversation's steps read in 536 ms, not 235.
 */
function messageFields(bytes: Uint8Array): ProtoFields {
  const varints = new Map<number, number>()
  const delimited = new Map<number, Uint8Array[]>()
  const reader = new WireReader(bytes)
  while (reader.pos < reader.len) {
    const [number, type] = reader.tag()
    if (type === WIRE.varint) {
      const value = reader.uint64()
      if (!varints.has(number)) varints.set(number, value)
    } else if (type === WIRE.delimited) {
      const value = reader.bytes()
      const values = delimited.get(number)
      if (values) values.push(value)
      else delimited.set(number, [value])
    } else reader.skip(type, number)
  }
  return { varints, bytes: delimited }
}

const NO_FIELDS: ProtoFields = { varints: new Map(), bytes: new Map() }
const numberAt = (fields: ProtoFields, field: number) => fields.varints.get(field) ?? 0
const messageAt = (fields: ProtoFields, field: number): ProtoFields => {
  const bytes = fields.bytes.get(field)?.[0]
  return bytes ? messageFields(bytes) : NO_FIELDS
}
const textAt = (fields: ProtoFields, field: number) => {
  const bytes = fields.bytes.get(field)?.[0]
  return bytes ? new TextDecoder().decode(bytes).trim() : ""
}
/** A `google.protobuf.Timestamp`'s instant, in epoch ms. */
const instantAt = (fields: ProtoFields) => numberAt(fields, 1) * 1000 + Math.floor(numberAt(fields, 2) / 1e6) || undefined

/**
 * agy's model numbers, for a call whose store names no model of its own, as T3 Code's usage reader lists them
 * (cross-checked there against ccusage's Antigravity parser and agent-cost-dashboard).
 */
const AGY_MODEL_IDS = new Map<number, string>([
  [246, "gemini-2.5-pro"], [312, "gemini-2.5-flash"], [313, "gemini-2.5-flash-thinking"], [329, "gemini-2.5-flash-thinking"],
  [330, "gemini-2.5-flash-lite"], [281, "claude-sonnet-4"], [282, "claude-sonnet-4"], [290, "claude-opus-4"], [291, "claude-opus-4"],
  [333, "claude-sonnet-4-5"], [334, "claude-sonnet-4-5"], [340, "claude-haiku-4-5"], [341, "claude-haiku-4-5"], [342, "gpt-oss-120b-medium"],
  [1026, "claude-opus-4-6"], [1035, "claude-sonnet-4-6"], [1016, "gemini-3.1-pro"], [1036, "gemini-3.1-pro"], [1037, "gemini-3.1-pro"],
  [1018, "gemini-3-flash-preview"], [1084, "gemini-3-flash-preview"], [1047, "gemini-3-flash-preview"], [1020, "gemini-3.5-flash-medium"],
  [1021, "gemini-3.1-flash-image"], [1050, "gemini-3.1-flash-lite"], [1071, "gemini-3.6-flash-high"], [1072, "gemini-3.6-flash-medium"],
  [1073, "gemini-3.6-flash-low"], [1132, "gemini-3.5-flash-high"], [1133, "gemini-3.5-flash-high"], [1187, "gemini-3.5-flash-extra-low"],
  [1196, "gemini-3.6-flash"], [1266, "gemini-3.6-flash"], [1298, "gemini-3.7-flash-high"], [1299, "gemini-3.7-flash-medium"],
  [1300, "gemini-3.7-flash-low"], [1301, "gemini-3.7-flash-tiered"], [1318, "gemini-3.8-flash-high"], [1319, "gemini-3.8-flash-medium"],
  [1320, "gemini-3.8-flash-low"], [1322, "gemini-3.8-flash-tiered"], [1402, "claude-opus-5-5"], [1417, "gemini-4-argon"],
  [1418, "gemini-4-argon"], [1419, "gemini-4-argon"], [1427, "gemini-4-carbon"], [1437, "gemini-4-carbon"], [1525, "gemini-4-hydrogen"],
  [1526, "gemini-4-hydrogen"], [1527, "gemini-4-hydrogen"], [1532, "gemini-4-neon"], [1533, "gemini-4-neon"],
  [1537, "gemini-pro-orchestrator-neon"], [1667, "gemini-pro-orchestrator"], [1669, "gemini-4-hydrogen-orchestrator"],
  [1681, "gemini-pro-orchestrator-argon"],
])

/**
 * The model a call ran: a name of a model it keeps (`gemini-…`, `claude-…`, `gpt-…`, or the picker's "Gemini 4 Neon
 * (High)"), else the one its number names, else any other name but a placeholder of agy's (`model_…`).
 */
function agyModelName(names: readonly string[], numbered: string | undefined): string {
  const concrete = names.find((name) => /^(?:gemini|claude|gpt)[-\s]/i.test(name))
  return concrete ?? numbered ?? names.find((name) => name && !/^model[_-]/i.test(name)) ?? ""
}

/** One model call's spend as the CLI's store keeps it, under the ids it gives the call. */
export interface AgyStoredCall {
  ids: string[]
  model: string
  at?: number
  read?: number
  write?: number
  tokens: HarnessTokens
}

/**
 * The calls one row of a conversation's database records. A step's `metadata`
 * holds its call's usage (9), each retry's (28, under 2), the model (24) and
 * when (8, else 1); a `gen_metadata` row holds the same under 1, as usage (4),
 * retries (17, under 2), the model's names (19, 21) and when (9, under 4). A
 * call recorded both ways carries the same ids (11, 12, 7), so it counts once.
 */
export function agyStoredCalls(blob: Uint8Array, row: "step" | "generation"): AgyStoredCall[] {
  const root = messageFields(blob)
  const data = row === "step" ? root : messageAt(root, 1)
  const model = row === "step" ? messageAt(data, 24) : data
  const names = row === "step" ? [textAt(model, 12), textAt(model, 8)] : [textAt(model, 19), textAt(model, 21)]
  // A call that names no model of its own is named by its model's number (step 1 of 24, generation 3).
  const numbered = AGY_MODEL_IDS.get(numberAt(model, row === "step" ? 1 : 3))
  const at = row === "step" ? instantAt(messageAt(data, 8)) ?? instantAt(messageAt(data, 1)) : instantAt(messageAt(messageAt(data, 9), 4))
  const own = messageAt(data, row === "step" ? 9 : 4)
  // An attempt (`RetryInfo`) with no error (3) whose usage is the call's own, ids and counts alike, is the attempt that
  // answered, not another call: agy 1.5.22 writes a compaction's summary call both ways (the compaction pair).
  const same = (usage: ProtoFields) => [11, 12, 7].every((field) => textAt(usage, field) === textAt(own, field))
    && JSON.stringify(agyStoredTokens(usage)) === JSON.stringify(agyStoredTokens(own))
  const usages = [own, ...(data.bytes.get(row === "step" ? 28 : 17) ?? []).map(messageFields)
    .filter((attempt) => attempt.bytes.has(3) || !same(messageAt(attempt, 2))).map((attempt) => messageAt(attempt, 2))]
  return usages.flatMap((usage) => {
    const tokens = agyStoredTokens(usage)
    if (!tokenSum(tokens)) return []
    return [{ ids: [11, 12, 7].map((field) => textAt(usage, field)).filter(Boolean), model: agyModelName(names, numbered ?? AGY_MODEL_IDS.get(numberAt(usage, 1))), ...(at && { at }), read: usage.varints.get(5), write: usage.varints.get(4), tokens }]
  })
}

/**
 * A step's kind (`CortexStepType`, field 1 of the step), as Antigravity's own
 * descriptors number them (agy 1.5.16).
 */
export const AGY_STEP = {
  userInput: 14,
  /** The model's reply: its words, its thinking and the calls it made. */
  plannerResponse: 15,
  errorMessage: 17,
  checkpoint: 23,
  ephemeralMessage: 90,
  conversationHistory: 98,
  /** What the agent tells the model by itself, such as a background command finishing. */
  systemMessage: 101,
  /** One tool call and its result, for the tools that have no step of their own. */
  generic: 132,
} as const

/** agy's command that compacts its conversation, as Mako sends it (`antigravityCompaction`). */
export const AGY_COMPACT = "/compact"

/** Steps that are the model's context, never the conversation: nothing is drawn, and nothing is left unread. */
const CONTEXT_STEPS = new Set<number>([AGY_STEP.checkpoint, AGY_STEP.ephemeralMessage, AGY_STEP.conversationHistory, AGY_STEP.systemMessage])

/** `CortexStepStatus` (field 4 of a step) as ACP's tool statuses say it. */
const STEP_STATUS: ReadonlyMap<number, string> = new Map([
  [1, "pending"], [2, "in_progress"], [3, "completed"], [4, "failed"], [6, "cancelled"],
  [7, "failed"], [8, "in_progress"], [9, "pending"], [11, "pending"], [12, "cancelled"],
])

const strictText = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes)
const wordsAt = (fields: ProtoFields, field: number) => {
  const bytes = fields.bytes.get(field)?.[0]
  return bytes ? strictText(bytes) : ""
}

/** What an error step (17) says: its details' message (24, 3, 2), whole. */
export function agyStepError(payload: Uint8Array | null): string | undefined {
  if (!payload) return undefined
  try { return wordsAt(messageAt(messageAt(messageFields(payload), 24), 3), 2) || undefined } catch { return undefined }
}

/**
 * Why a step failed, said on the step itself (31, 2). agy 1.5.32 ends a model reply (15) a Stop cut short this way,
 * failed with `context canceled by user` and the words it had, where earlier builds wrote an error step after it.
 */
export function agyStepFailedWith(payload: Uint8Array | null): string | undefined {
  if (!payload) return undefined
  try { return wordsAt(messageAt(messageFields(payload), 31), 2) || undefined } catch { return undefined }
}

/**
 * Whether a model reply step (15) is a finished answer: its status (4) completed and no call made (20, 7), so nothing
 * runs after it and the turn it ends is over. undefined where the payload doesn't read.
 */
export function agyReplyFinished(payload: Uint8Array | null): boolean | undefined {
  if (!payload) return undefined
  try {
    const step = messageFields(payload)
    return numberAt(step, 4) === 3 && !messageAt(step, 20).bytes.has(7)
  } catch { return undefined }
}

/**
 * One row of the `steps` table as entries. A step holds its kind (1), status
 * (4) and metadata (5): when it was made (1) and done (8), and for a tool's
 * step the call (4: `ChatToolCall` with id 1, name 2, arguments 3). The model's
 * reply (20) holds its words (1), thinking (3) and the calls it made (7), each
 * drawn by the step that runs it; a person's message (19) its text (2); an
 * error (24) its details (3, message 2); a generic tool's step (140) its result
 * (2, text 1). A kind with no reader stays where it stood, unread.
 */
export function agyStepEntries(idx: number, kind: number, payload: Uint8Array | null, turn: AgyTurn = {}): Entry[] {
  const entries = stepEntries(idx, kind, payload, turn)
  // What model calls spent goes on the next reply entry: a reply's own, a reply of calls alone's on its first call, a
  // compaction's (its checkpoint step) on the reply after it.
  const reply = turn.spent && entries.find(isReplyEntry)
  if (reply && turn.spent) {
    Object.assign(reply, { ...turn.spent.model && { model: turn.spent.model }, usage: turn.spent.usage })
    turn.spent = undefined
  }
  return entries
}

function stepEntries(idx: number, kind: number, payload: Uint8Array | null, turn: AgyTurn): Entry[] {
  const id = `agy-step-${idx}`
  // A run of agy's that opens on its own message, after one before it, is a turn it started itself, drawn where a prompt
  // would stand, as Mako draws it live once the store shows it (`antigravityOwnTurns`). Only one no prompt held open:
  // agy answers a prompt only once the work it started that isn't a daemon has woken its model (a subagent, a timer, a
  // command gone to the background), so a run on that is the prompt's turn, as it streamed. One on its own restart, or
  // on a daemon task (a standing schedule firing, a daemon command ending) came after its prompt was answered.
  const execution = payload ? agyStepExecution(payload) : undefined
  const opens = execution !== undefined && turn.execution !== undefined && execution !== turn.execution
  if (execution) turn.execution = execution
  if (opens && kind === AGY_STEP.systemMessage) {
    const opened = agyOwnMessage(payload)
    if (opened && (opened.restarted || turn.daemons?.has(opened.sender))) {
      turn.prompt = id
      return [{ type: "provider-turn", id, ...opened.turn }]
    }
  }
  // A compaction's summary call is its checkpoint step's; the step itself is the model's context, drawn as nothing.
  if (kind === AGY_STEP.checkpoint && payload) try { spend(turn, payload) } catch { /* A step it can't read spent nothing it knows of. */ }
  // The checkpoint is where the conversation goes on from a compaction: drawn as the compaction, as Mako draws it live
  // once the store shows it (`antigravityCompaction`).
  if (kind === AGY_STEP.checkpoint) {
    const manual = turn.compacting
    turn.compacting = undefined
    return [{ type: "event", id, ...compactionEvent(manual ? { trigger: "manual" } : {}) }]
  }
  if (CONTEXT_STEPS.has(kind)) return []
  const unread = (reason: "unknown" | "unreadable"): Entry[] => [{ type: "unread", id, kind: `Antigravity step ${kind}`, reason }]
  if (!payload) return unread("unreadable")
  try {
    const step = messageFields(payload)
    const metadata = messageAt(step, 5)
    if (kind === AGY_STEP.userInput) {
      const input = messageAt(step, 19)
      // A command Mako sent inert, a word joiner after its slash (`commandsAnywhere`), reads as the person wrote it.
      const said = wordsAt(input, 2).replaceAll("/\u2060", "/")
      // A plan-mode turn's prompt is kept as agy's `/plan` command before what the person wrote.
      const files = agyPromptFiles(agyPlanCommand(input) ? said.replace(/^\/plan\s+/, "") : said)
      // agy keeps the prompt as Mako sent it, Mako's note ahead of it included. Every other harness's reader takes that
      // off in its sink (`cleanEntry`); this one makes its entries itself. Left on, a Fin's wake behind a note read as the
      // person's message, its header no longer first (2026-12-08), and the note showed in the person's own messages.
      const text = withoutMakoFraming(files.text)
      const carried = text ? carryOnEvent(text) : undefined
      if (carried) return [{ type: "event", id, ...carried }]
      const attachments = [...agyPromptImages(input), ...files.attachments]
      if (!text && !attachments.length) return unread("unreadable")
      // agy's own command, which Mako sends for the person's compaction and draws no prompt for.
      if (text.trim() === AGY_COMPACT && !attachments.length) {
        turn.compacting = true
        return []
      }
      turn.compacting = undefined
      // A message sent while a turn ran is kept as the step that interrupted it (`is_interrupting_step`, 33): it steers the turn's prompt.
      const steers = numberAt(metadata, 33) === 1 ? turn.prompt : undefined
      if (!steers) turn.prompt = id
      return [{ type: "user", id, ...steers && { steeringFor: steers }, text, ...attachments.length && { attachments } }]
    }
    if (kind === AGY_STEP.plannerResponse) {
      const reply = messageAt(step, 20)
      const thinking = wordsAt(reply, 3).trim()
      const text = wordsAt(reply, 8) || wordsAt(reply, 1)
      const entries: Entry[] = []
      spend(turn, payload)
      if (thinking) entries.push({ type: "thinking", id: `${id}-thinking`, text: thinking })
      if (text.trim()) entries.push({ type: "text", id, text })
      // A reply of calls alone says nothing itself: its calls are their own steps.
      return entries.length || reply.bytes.has(7) ? entries : unread("unreadable")
    }
    if (kind === AGY_STEP.errorMessage) {
      const text = wordsAt(messageAt(messageAt(step, 24), 3), 2)
      if (!text) return unread("unreadable")
      // A model request agy tries again: one step for each failed attempt, which `agyRetrySteps` folds into one marker.
      const attempt = /^API error \(attempt (\d+)\): /.exec(text)
      if (attempt) return [{ type: "event", id, ...retriesEvent({ count: Number(attempt[1]), outcome: "recovered" }, agyWords(text.slice(attempt[0].length))) }]
      return [{ type: "event", id, ...agyFailureEvent(text) }]
    }
    const call = messageAt(metadata, 4)
    const name = wordsAt(call, 2)
    if (!name) return unread("unknown")
    const at = instantAt(messageAt(metadata, 1))
    const endedAt = instantAt(messageAt(metadata, 8))
    const status = STEP_STATUS.get(numberAt(step, 4))
    const input = wordsAt(call, 3)
    // A task the call started (148: its id, 1), kept when it runs as a daemon, past its turn.
    const task = wordsAt(messageAt(step, 148), 1)
    if (task && parsedJson(DaemonCall, input)) (turn.daemons ??= new Set()).add(task)
    // The live checklist draws as the plan it sends once agy took it, as it did live (`ANTIGRAVITY_ACP_HOOKS`); one it
    // refused, or hasn't run yet, draws nothing and leaves the plan before it.
    if (name === "update_steps") {
      const steps = status === "completed" ? parsedJson(AgySteps, input)?.steps : undefined
      return steps ? [{ type: "plan", id, entries: agyPlanEntries(steps).map(({ content, status }) => ({ content, status })) }] : []
    }
    const done = kind === AGY_STEP.generic ? messageAt(messageAt(step, 140), 2) : NO_FIELDS
    const result = wordsAt(done, 1)
    // A file's change, as the call's diff showed it live; the words the model read beside it ("Made 1 replacement…") went to the model only.
    const diff = agyFileDiff(done)
    // A call that failed keeps why (31) instead of a result, as it said live.
    const failure = result ? "" : wordsAt(messageAt(step, 31), 2) || wordsAt(messageAt(step, 31), 3)
    // Every tool's result opens with when it ran, which the row says itself. A subagent's is the ids agy gave it, which
    // its call never showed: the subagent is drawn from agy's record of it (`children`).
    const output = diff || name === "invoke_subagent" ? "" : agyCommandOutput(result) || failure
    // A command that exited non-zero failed, as its exit showed live (`ANTIGRAVITY_TOOL_READING.exitCode`).
    const exit = name === "run_command" ? Number(COMMAND_EXIT.exec(result)?.[1] ?? 0) : 0
    // The file a read, a write or an edit works on, which agy names as the call's location (`locations`).
    const path = FILE_TOOLS.has(name) ? parsedJson(FileCall, input)?.Path : undefined
    const details: ToolDetail[] = [...diff ? [diff] : [], ...path ? [{ type: "location" as const, path }] : []]
    // A server's tool reached through `call_mcp_tool` is that tool, its arguments its input, as it was live.
    const proxied = agyProxiedCall({ name, rawInput: parsedJson(AnyJson, input) })
    const shown = proxied?.input === undefined ? input : JSON.stringify(proxied.input)
    const tool: Entry = {
      type: "tool", id: wordsAt(call, 1) || id, name: proxied?.name ?? agyMcpName(name),
      ...status && { status: exit && status === "completed" ? "failed" : status }, ...shown && { input: shown }, ...output && { output }, ...details.length && { details },
      ...at && { at }, ...endedAt && status !== "pending" && { endedAt },
    }
    const written = name === "write_file" && status === "completed" ? parsedJson(WrittenFile, input) : undefined
    // A plan that asks to be built is the proposed plan, as it was live (`antigravityAcp.plans`).
    const plan = written && agyProposedPlan(written)
    if (plan) return [tool, { type: "proposed-plan", id: `${id}-plan`, plan: plan.id, text: plan.text, status: "proposed" }]
    // A document it wrote for the person is drawn after its write, as it was live (`agyArtifact`).
    const made = written && agyArtifact({ sessionUpdate: "tool_call_update", toolCallId: tool.id ?? id, status: "completed", rawInput: written,
      content: [{ type: "diff", path: written.Path, newText: written.Content }] })
    return made?.kind === "attachment" ? [tool, { type: "attachment", id: `${id}-document`, attachment: made.attachment }] : [tool]
  } catch {
    // A newer build that changed a payload keeps the step where it stood.
    return unread("unreadable")
  }
}

/** A call's arguments as JSON, whatever their shape. */
const AnyJson = z.json()
const WrittenFile = z.lazy(() => z.object({ Path: z.string(), Content: z.string() }).loose())
/** How a command exited, in the words agy hands its model before its output. */
const COMMAND_EXIT = /^(?:(?:Created|Completed) At: [^\n]*\n)*Command exited with code (-?\d+)\./
/** The tools whose live calls name their file as the call's location (agy 1.5.22). */
const FILE_TOOLS = new Set(["read_file", "write_file", "edit_file"])
const FileCall = z.lazy(() => z.object({ Path: z.string().min(1) }).loose())
const PlanRequest = z.lazy(() => z.object({ ArtifactMetadata: z.object({ RequestFeedback: z.literal(true) }).loose() }).loose())

/** Where the reader is in a conversation's steps: the prompt of the turn a later message steers, and a reply's spend its call steps carry. */
export interface AgyTurn {
  prompt?: string
  spent?: { model?: string; usage: TurnUsage }
  /** agy's `/compact` was the last thing sent: the checkpoint after it is the person's compaction. */
  compacting?: boolean
  /** The run (`agyStepExecution`) the last step was written in. */
  execution?: string
  /** The tasks calls started as daemons (`IsDaemon`): a standing schedule, a command that outlives its turn. */
  daemons?: Set<string>
}

const DaemonCall = z.lazy(() => z.object({ IsDaemon: z.literal(true) }).loose())

/**
 * The run of agy's a step was written in: its metadata's (5) execution id (12). Every step from one prompt, or from one
 * message agy gives its model by itself, to the model's last reply shares it (agy 1.5.22).
 */
export function agyStepExecution(payload: Uint8Array): string | undefined {
  try { return textAt(messageAt(messageFields(payload), 5), 12) || undefined } catch { return undefined }
}

/** The same where a message keeps it whole: a step's `metadata` column (12), or a run's row of `executor_metadata` (9). */
export function agyExecutionId(message: Uint8Array, field: 9 | 12 = 12): string | undefined {
  try { return textAt(messageFields(message), field) || undefined } catch { return undefined }
}

const SUBAGENT_IDLE = /^Subagent (\S+) has gone idle\. This was the subagent's most recent response: ([\s\S]*)$/
const TASK_FINISHED = /^Task id "[^"]+" finished with result:\n([\s\S]*)$/
const COMMAND_EXITED = /^Command exited with code (-?\d+)\./m
const COMMAND_OUTPUT = /\n\nCommand output:\n([\s\S]*?)(?:\n\nLog: \S+\s*)?$/
const RESTARTED = /^\[Notice\][^\n]*\bstopped due to server restart\b/

/**
 * Why agy ran its model by itself: the message a system step (101) gives it, which opens a run no prompt started
 * (agy 1.5.22 keeps it in field 114: a title (2, 1), a kind (3) and the message (4, 4)):
 * - a subagent gone idle, with its last answer;
 * - a background command's task finishing, with its exit and output;
 * - a schedule firing: a cron (`Cron trigger #n`, standing, so progress) or a timer (finished), its prompt the body;
 * - its own restart, after which the conversation's background tasks were stopped (`antigravityResume`).
 * Anything else it says opens a turn under its title, its words the body. `sender` is who sent it (`system`, or the
 * task that fired: `<conversation>/task-<n>`, the id the call that started the task keeps in its step's 148).
 */
export function agyOwnMessage(payload: Uint8Array | null): { turn: ProviderTurnCause; sender: string; restarted: boolean } | undefined {
  if (!payload) return undefined
  try {
    const message = messageAt(messageFields(payload), 114)
    const said = wordsAt(messageAt(message, 4), 4).trim()
    const title = wordsAt(messageAt(message, 2), 1).trim()
    if (!said && !title) return undefined
    const sender = wordsAt(messageAt(message, 4), 3)
    const turn = (cause: ProviderTurnCause, restarted = false) => ({ turn: cause, sender, restarted })
    const subagent = SUBAGENT_IDLE.exec(said)
    if (subagent) return turn(subagentTurn({ id: subagent[1]!, state: "completed", result: subagent[2] }))
    if (RESTARTED.test(said)) return turn({ reason: said.replace(/^\[Notice\]\s*/, "").split(/(?<=\.)\s/)[0]!, cause: { kind: "command", outcome: "stopped" }, body: said }, true)
    const task = wordsAt(message, 3) === "task_notification"
    const finished = task ? TASK_FINISHED.exec(said)?.[1] : undefined
    if (finished !== undefined) {
      const exit = COMMAND_EXITED.exec(finished)?.[1]
      return turn(backgroundCommandTurn({ ...title && { description: title }, ...exit !== undefined && { exitCode: Number(exit) }, output: COMMAND_OUTPUT.exec(finished)?.[1] ?? "" }))
    }
    const standing = task && (/\bCron trigger #\d+/.test(title) || /\(iteration \d+\)$/.test(said))
    const name = title || said.split("\n")[0]!.slice(0, 200)
    const body = causeBody(said)
    return turn({ reason: name, cause: { kind: "task", outcome: standing ? "progress" : "finished", name }, ...body && { body } })
  } catch {
    return undefined
  }
}

/** Adds what a step's model calls spent (its metadata's usage and each retry's, `agyStoredCalls`, each call once) to what the next reply entry carries. */
function spend(turn: AgyTurn, payload: Uint8Array): void {
  const metadata = messageFields(payload).bytes.get(5)?.[0]
  const seen = new Set<string>()
  for (const { ids, model, tokens } of metadata ? agyStoredCalls(metadata, "step") : []) {
    if (ids[0] && seen.has(ids[0])) continue
    if (ids[0]) seen.add(ids[0])
    const usage = turn.spent?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    turn.spent = {
      ...(turn.spent?.model || model) && { model: turn.spent?.model || model },
      usage: { input: (usage.input ?? 0) + tokens.input, output: (usage.output ?? 0) + tokens.output, cacheRead: (usage.cacheRead ?? 0) + tokens.cacheRead, cacheWrite: (usage.cacheWrite ?? 0) + tokens.cacheWrite },
    }
  }
}

/** The plan a write of `implementation_plan.md` that asks for feedback proposes, by the id the live plan had: `<conversation>/implementation_plan.md`. */
function agyProposedPlan(written: z.infer<typeof WrittenFile>): { id: string; text: string } | undefined {
  if (!/(?:^|[\\/])implementation_plan\.md$/i.test(written.Path) || !PlanRequest.safeParse(written).success || !written.Content) return undefined
  const conversation = basename(dirname(written.Path))
  return { id: `${conversation}/implementation_plan.md`, text: written.Content }
}

/** A prompt item (19, 3) that is agy's `/plan` command: its slash command (2, 27, 1) named `plan`. */
function agyPlanCommand(input: ProtoFields): boolean {
  return (input.bytes.get(3) ?? []).some((item) => {
    try { return textAt(messageAt(messageAt(messageAt(messageFields(item), 2), 27), 1), 1) === "plan" } catch { return false }
  })
}

/** The images sent with a prompt (19, 9): their type (1) and agy's own copy (5), else its bytes (2). agy keeps no name for one. */
/** A prompt that attached no file. */
const NO_FILES: readonly AttachmentContent[] = []

/**
 * The files a prompt attached, which agy (1.5.22) keeps in the prompt's words: each `resource_link` it was sent becomes
 * `@[/path]`, written straight after the words and the mention before it, and its model is told each is a file. A
 * mention the person typed is apart from the words before it, and stays. agy keeps no file's name or type.
 */
function agyPromptFiles(text: string) {
  const run = /(?:@\[\/[^\]\n]+\])+$/.exec(text)
  if (!run || (run.index > 0 && /\s/.test(text[run.index - 1]!))) return { text, attachments: NO_FILES }
  const attachments = [...run[0].matchAll(/@\[(\/[^\]\n]+)\]/g)].map(([, path]): AttachmentContent =>
    ({ type: "attachment", name: basename(path!), mimeType: "application/octet-stream", source: { kind: "file", path: path! } }))
  return { text: text.slice(0, run.index), attachments }
}

function agyPromptImages(input: ProtoFields): AttachmentContent[] {
  return (input.bytes.get(9) ?? []).flatMap((item) => {
    const image = messageFields(item)
    const mimeType = textAt(image, 1)
    const path = textAt(image, 5)
    const bytes = image.bytes.get(2)?.[0]
    if (!mimeType || (!path && !bytes)) return []
    return [{ type: "attachment" as const, name: "image", mimeType, source: path ? { kind: "file" as const, path } : { kind: "inline" as const, data: Buffer.from(bytes!).toString("base64") } }]
  })
}

/** A `FileEdit` result's line kinds (`2, 3, 3, *, 2`): a line added, one removed, one kept. */
const LINE_ADDED = 1
const LINE_REMOVED = 2
/** `FileEdit.1`: the write made the file. */
const FILE_CREATED = 1

/**
 * The change a write or an edit made, from its result's `FileEdit` (6: its type URL 1 and message 2): whether it made
 * the file (1), the file (2) and its lines (3, 3, 3), each its text (1) and kind (2). The text before and after, as the
 * call's diff showed them live; a file it made had none before.
 */
function agyFileDiff(done: ProtoFields): ToolDetail | undefined {
  const typed = messageAt(done, 6)
  if (!textAt(typed, 1).endsWith(".FileEdit")) return undefined
  const edit = messageAt(typed, 2)
  const path = textAt(edit, 2)
  const lines = (messageAt(messageAt(edit, 3), 3).bytes.get(3) ?? []).map((line) => {
    const fields = messageFields(line)
    return { text: fields.bytes.get(1)?.[0] ? strictText(fields.bytes.get(1)![0]!) : "", kind: numberAt(fields, 2) }
  })
  if (!path || !lines.length) return undefined
  const newText = lines.filter((line) => line.kind !== LINE_REMOVED).map((line) => line.text).join("\n")
  const created = numberAt(edit, 1) === FILE_CREATED
  return { type: "diff", path, oldText: created ? null : lines.filter((line) => line.kind !== LINE_ADDED).map((line) => line.text).join("\n"), newText }
}

/** A call's arguments as `schema` reads them; undefined when they aren't JSON of that shape. */
function parsedJson<Arguments extends z.ZodType>(schema: Arguments, text: string): z.infer<Arguments> | undefined {
  try { return schema.safeParse(JSON.parse(text)).data }
  catch { return undefined }
}

/** An attempt's error in a retry's words: Gemini's own, then its code and status. */
function agyWords(text: string): string {
  const api = agyApiError(text)
  return api ? agyErrorWords(api) : text.split("\n")[0]!
}

/** What agy keeps as the failed attempt of a model request its client cancelled. */
export const AGY_CANCELED = "context canceled by user"

/**
 * agy keeps a step for every failed attempt of a model request it tries again: one marker says them all, "Recovered
 * after 3 retries", or "Retried 8 times" before the failure it gave up on.
 */
export function agyRetrySteps(entries: Entry[]): Entry[] {
  const out: Entry[] = []
  for (const entry of entries) {
    const last = out.at(-1)
    // A request its client cancelled, a Stop or Mako's own when the model stopped answering: agy keeps the cancel as
    // a failed attempt, but nothing was retried. The stop or Mako's resume after it says what happened.
    if (entry.type === "event" && entry.retries && entry.detail === AGY_CANCELED) continue
    if (entry.type === "event" && entry.retries && last?.type === "event" && last.retries) {
      out[out.length - 1] = { ...entry, ...retriesEvent({ count: entry.retries.count, outcome: "recovered" }, entry.detail ?? last.detail) }
      continue
    }
    if (entry.type === "event" && entry.label === TURN_FAILED && last?.type === "event" && last.retries)
      out[out.length - 1] = { ...last, ...retriesEvent({ count: last.retries.count, outcome: "gave-up" }, last.detail) }
    out.push(entry)
  }
  return out
}

/** The conversation's workspace folders, as the summary keeps them: a JSON list of `file:` URIs. */
const Workspaces = z.string().transform((text, context) => {
  try { return JSON.parse(text) }
  catch {
    context.addIssue({ code: "custom", message: "not JSON" })
    return z.NEVER
  }
}).pipe(z.array(z.string()))
const tableNames = z.lazy(() => z.array(z.object({ name: z.string() })))
const summary = z.lazy(() => z.object({ title: z.string(), preview: z.string(), workspace_uris: z.string(), last_modified_time: z.string(), step_count: z.number() }))
const step = z.lazy(() => z.object({ idx: z.number(), step_type: z.number(), step_payload: z.instanceof(Uint8Array).nullable() }))
const childRow = z.lazy(() => z.object({ parent_conversation_id: z.string(), agent_name: z.string() }))
const childSummary = z.lazy(() => z.object({ conversation_id: z.string(), parent_conversation_id: z.string(), agent_name: z.string(), status: z.string(), killed: z.union([z.number(), z.boolean()]).transform(Boolean), last_modified_time: z.string() }))
const columns = z.lazy(() => z.array(z.object({ name: z.string() })))
/** Whether the summaries say which conversation started each subagent's (agy 1.5.19 does; 1.5.15 kept no subagents there). */
function linksChildren(db: ReturnType<NativeStores["open"]>): boolean {
  return columns.parse(db.prepare("PRAGMA table_info(conversation_summaries)").all()).some(({ name }) => name === "parent_conversation_id")
}
/** The record agy keeps of a subagent in its parent's folder: what it was started as, and the parent's step that did. */
export const AgySubagentRecord = z.lazy(() => z.object({
  conversationId: z.string(),
  subagentDescriptor: z.object({ typeName: z.string().optional(), role: z.string().optional() }).optional(),
  state: z.string().optional(),
  spawnStepIndex: z.number().int().nonnegative().optional(),
}))
export function agySubagentsFolder(dataDirectory: string, parent: string): string {
  return join(dataDirectory, "brain", parent, ".system_generated", "subagents")
}
async function agySubagentRecord(dataDirectory: string, parent: string, child: string): Promise<z.infer<typeof AgySubagentRecord> | undefined> {
  try { return AgySubagentRecord.safeParse(JSON.parse(await readFile(join(agySubagentsFolder(dataDirectory, parent), child + ".json"), "utf8"))).data }
  catch { return undefined }
}
/** A workflow agent's line in its `run_workflow` result: `[agent:self] Helper: done (<conversation>)`. */
const WORKFLOW_AGENT = /^- \[agent:[^\]]*\] ([^:\n]*): [^\n]*\(([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)/gm

/** An agent a conversation's workflow ran, and the `run_workflow` call that ran it. */
interface AgyWorkflowAgent { toolId: string; nativeId: string; role?: string }

/** The agents the workflows of the conversation in `db` ran. */
export function agyWorkflowAgentsIn(db: ReturnType<NativeStores["open"]>): AgyWorkflowAgent[] {
  const found: AgyWorkflowAgent[] = []
  for (const raw of db.prepare("SELECT idx, step_type, step_payload FROM steps WHERE step_type = ? ORDER BY idx").iterate(AGY_STEP.generic)) {
    const row = step.parse(raw)
    for (const entry of agyStepEntries(row.idx, row.step_type, row.step_payload)) {
      if (entry.type !== "tool" || entry.name !== "run_workflow" || !entry.output || !entry.id) continue
      for (const [, role, nativeId] of entry.output.matchAll(WORKFLOW_AGENT)) found.push({ toolId: entry.id, nativeId: nativeId!, ...role?.trim() && { role: role.trim() } })
    }
  }
  return found
}

function agyWorkflowAgents(stores: Pick<NativeStores, "open">, path: string): AgyWorkflowAgent[] {
  try {
    const db = stores.open(path)
    try { return agyWorkflowAgentsIn(db) }
    finally { db.close() }
  } catch {
    // A conversation that can't be read names no workflow agents.
    return []
  }
}

/** Where a workflow agent came from (`agyWorkflowOrigin`). */
export interface AgyWorkflowOrigin {
  /** The conversation whose workflow started it. */
  parent: string
  /** That conversation's `run_workflow` call. */
  toolId?: string
  /** The role the workflow gave it (`agent(…, role="Helper")`). */
  role?: string
}

const trajectoryRow = z.lazy(() => z.object({ data: z.instanceof(Uint8Array) }))
/**
 * The workflow run that started a conversation, as its own metadata keeps it (`trajectory_metadata_blob`, agy 1.5.22):
 * the parent conversation (12.1.1), the `run_workflow` call (12.1.3.1) and the role (12.1.4). A workflow agent's
 * summary names no parent, so this is the one place that says whose it is. `null`: the conversation is read and isn't
 * a workflow's; undefined: it can't be read yet (agy is still making it).
 */
export function agyWorkflowOrigin(stores: Pick<NativeStores, "open">, path: string): AgyWorkflowOrigin | null | undefined {
  try {
    const db = stores.open(path)
    try {
      const blob = trajectoryRow.safeParse(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get()).data?.data
      if (!blob) return undefined
      const run = messageAt(messageAt(messageFields(blob), 12), 1)
      const parent = wordsAt(run, 1)
      if (!idFile.test(parent + ".db")) return null
      const toolId = wordsAt(messageAt(run, 3), 1)
      const role = wordsAt(run, 4).trim()
      return { parent, ...toolId && { toolId }, ...role && { role } }
    } finally { db.close() }
  } catch { return undefined }
}

/** The id of the call step `idx` of a conversation ran, as its transcript draws it (`agyStepEntries`). */
export function agyStepCallId(stores: Pick<NativeStores, "open">, path: string, idx: number): string | undefined {
  try {
    const db = stores.open(path)
    try {
      const payload = step.safeParse(db.prepare("SELECT idx, step_type, step_payload FROM steps WHERE idx = ?").get(idx)).data?.step_payload
      return payload ? wordsAt(messageAt(messageAt(messageFields(payload), 5), 4), 1) || undefined : undefined
    } finally { db.close() }
  } catch { return undefined }
}
/** Each step after `after` that ran a call, with the call's id: `agyStepCallId`, read from the other end. */
export function agyCallSteps(stores: Pick<NativeStores, "open">, path: string, after: number): { idx: number; toolId: string }[] {
  const found: { idx: number; toolId: string }[] = []
  try {
    const db = stores.open(path)
    try {
      for (const raw of db.prepare("SELECT idx, step_type, step_payload FROM steps WHERE idx > ? ORDER BY idx").iterate(after)) {
        const row = step.safeParse(raw).data
        let toolId = ""
        try { toolId = row?.step_payload ? wordsAt(messageAt(messageAt(messageFields(row.step_payload), 5), 4), 1) : "" } catch { /* A step of a newer build's shape names no call. */ }
        if (row && toolId) found.push({ idx: row.idx, toolId })
      }
    } finally { db.close() }
  } catch { /* A conversation agy is writing reads next time. */ }
  return found
}
const metadataRow = z.lazy(() => z.object({ data: z.instanceof(Uint8Array) }))
/**
 * The calls one conversation's database records, one row's at a time (`agyStoredCalls`): its steps', as saved history
 * reads them, and with `generations` its generations' too. A call recorded both ways carries the same ids: a caller
 * counting them keys each by its first. A generation's row repeats its step's call with its whole request, megabytes.
 */
export function* agyConversationCalls(stores: Pick<NativeStores, "open">, path: string, generations = true): Generator<AgyStoredCall[]> {
  const db = stores.open(path)
  try {
    const tables = new Set(tableNames.parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).map(({ name }) => name))
    const sources = [["steps", "step", "SELECT metadata AS data FROM steps WHERE metadata IS NOT NULL ORDER BY idx"],
      ["gen_metadata", "generation", "SELECT data FROM gen_metadata ORDER BY idx"]] as const
    for (const [table, row, query] of sources) {
      if (!tables.has(table) || (row === "generation" && !generations)) continue
      for (const raw of db.prepare(query).iterate()) {
        const blob = metadataRow.safeParse(raw).data?.data
        if (blob) yield agyStoredCalls(blob, row)
      }
    }
  } finally { db.close() }
}
export class AntigravityProvider implements SessionProvider {
  readonly harness = "antigravity"
  readonly displayName = "Antigravity"
  constructor(private readonly stores: NativeStores, private readonly home = process.env.GEMINI_HOME || join(homedir(), ".gemini")) {}
  recordRoots() {
    const profiles = existsSync(this.home) ? readdirSync(this.home).filter(accountProfile) : []
    return [...DATA_DIRECTORIES, ...profiles].map((name) => ({ name: rootName(name), path: join(this.home, name) }))
  }
  /** Each store's conversations once: a folder that links the shared store's is read there. */
  roots() { return this.recordRoots().filter(({ path }) => !linksShared(dirname(path), basename(path))).map(({ path }) => join(path, "conversations")) }
  private root(path: string) {
    if (!idFile.test(basename(path))) return undefined
    const directory = dirname(dirname(path))
    const name = basename(directory)
    if (!DATA_DIRECTORIES.includes(name) && !accountProfile(name)) return undefined
    return relative(join(this.home, name, "conversations"), dirname(path)) === "" ? { name: rootName(name), path: directory } : undefined
  }
  watchTarget(path: string) {
    const db = path.replace(/-(?:wal|shm)$/, "")
    return this.root(db) ? db : null
  }
  observationPaths(path: string) { return [path, path + "-wal"] }
  async stat(path: string): Promise<NativeFile | null> {
    if (!this.root(path)) return null
    const [database, wal] = await Promise.all(this.observationPaths(path).map((part) => stat(part).catch(() => null)))
    // An empty write-ahead log holds no write: a read-only open leaves one behind, stamped as it opened, and counting its
    // time made every database Mako had just read look changed and read whole again.
    return database ? { path, bytes: database.size + (wal?.size ?? 0), mtimeMs: Math.max(database.mtimeMs, wal?.size ? wal.mtimeMs : 0) } : null
  }
  async discover() {
    const files: NativeFile[] = []
    for (const root of this.roots()) {
      for (const name of await readdir(root).catch(() => [])) {
        if (!idFile.test(name)) continue
        const file = await this.stat(join(root, name))
        if (file) files.push(file)
      }
    }
    return files
  }
  async peek(file: NativeFile): Promise<ThreadRef | null> {
    const ref = await this.ref(file)
    // A subagent's conversation is its parent's child (`children`), never a row of its own.
    return ref && !ref.childOf ? ref : null
  }
  /** A conversation as its summary row lists it, a subagent's with the conversation that started it. */
  private async ref(file: NativeFile): Promise<ThreadRef | null> {
    const root = this.root(file.path)
    if (!root) return null
    const nativeId = basename(file.path, ".db")
    const db = this.stores.open(this.summariesListing(root.path, "conversation_id", nativeId))
    try {
      const row = summary.safeParse(db.prepare("SELECT title, preview, workspace_uris, last_modified_time, step_count FROM conversation_summaries WHERE conversation_id = ?").get(nativeId)).data
      if (!row || !row.step_count) return null
      const uri = Workspaces.safeParse(row.workspace_uris).data?.[0]
      const parent = linksChildren(db) ? childRow.safeParse(db.prepare("SELECT parent_conversation_id, agent_name FROM conversation_summaries WHERE conversation_id = ?").get(nativeId)).data : undefined
      // A workflow's agent names no parent in its summary, only in its own metadata.
      const workflow = parent?.agent_name && !parent.parent_conversation_id ? agyWorkflowOrigin(this.stores, file.path) : undefined
      const childOf = parent?.parent_conversation_id ? { nativeId: parent.parent_conversation_id, path: join(dirname(file.path), parent.parent_conversation_id + ".db") }
        : workflow ? { nativeId: workflow.parent, path: join(dirname(file.path), workflow.parent + ".db"), ...workflow.toolId && { toolId: workflow.toolId } } : undefined
      return { harness: this.harness, nativeId, path: file.path, title: row.title || row.preview.slice(0, 120) || (childOf && parent?.agent_name) || "",
        cwd: uri && agyFolder(uri), updatedAt: row.last_modified_time, bytes: file.bytes, ...(childOf && { childOf }) }
    } finally { db.close() }
  }
  /**
   * The subagents a conversation started, nested ones included, as agy's summaries link them (`parent_conversation_id`,
   * agy 1.5.19). Each is the call that started it in the parent: the subagent's record in the parent's folder names
   * the step (`spawnStepIndex`), whose call is the one the parent's transcript drew.
   */
  async children(path: string): Promise<ChildTranscript[] | null> {
    const root = this.root(path)
    if (!root) return null
    const db = this.stores.open(this.summariesListing(root.path, "parent_conversation_id", basename(path, ".db")))
    const listed: ChildTranscript[] = []
    try {
      if (!linksChildren(db)) return []
      const query = db.prepare("SELECT conversation_id, parent_conversation_id, agent_name, status, killed, last_modified_time FROM conversation_summaries WHERE parent_conversation_id = ?")
      const pending: { parent: string; spawnedBy?: string }[] = [{ parent: basename(path, ".db") }]
      for (let next = pending.shift(); next && listed.length < CHILD_LIMIT; next = pending.shift()) {
        for (const raw of query.iterate(next.parent)) {
          const child = childSummary.safeParse(raw).data
          if (!child || !idFile.test(child.conversation_id + ".db")) continue
          const record = await agySubagentRecord(root.path, next.parent, child.conversation_id)
          const childPath = join(root.path, "conversations", child.conversation_id + ".db")
          const toolId = record?.spawnStepIndex === undefined ? undefined : agyStepCallId(this.stores, join(root.path, "conversations", next.parent + ".db"), record.spawnStepIndex)
          const running = child.status !== "CASCADE_RUN_STATUS_IDLE" && !child.killed
          listed.push({
            nativeId: child.conversation_id, path: childPath,
            ...toolId && { toolId }, ...next.spawnedBy && { spawnedBy: next.spawnedBy },
            ...(record?.subagentDescriptor?.role ?? child.agent_name) && { title: record?.subagentDescriptor?.role ?? child.agent_name },
            ...child.agent_name && { role: record?.subagentDescriptor?.typeName ?? child.agent_name },
            state: running ? { kind: "partial", reason: "agy says the subagent is still running" } : { kind: "complete" },
            updatedAt: child.last_modified_time,
          })
          pending.push({ parent: child.conversation_id, spawnedBy: child.conversation_id })
        }
        // A workflow's agents name no parent in the summaries (agy 1.5.22): its `run_workflow` result names each.
        const known = new Set(listed.map((each) => each.nativeId))
        for (const { toolId, nativeId, role } of agyWorkflowAgents(this.stores, join(root.path, "conversations", next.parent + ".db"))) {
          if (known.has(nativeId) || listed.length >= CHILD_LIMIT) continue
          known.add(nativeId)
          const childPath = join(root.path, "conversations", nativeId + ".db")
          listed.push({ nativeId, toolId, ...next.spawnedBy && { spawnedBy: next.spawnedBy }, ...role && { title: role },
            ...existsSync(childPath) ? { path: childPath, state: { kind: "complete" } } : { state: { kind: "missing", reason: "agy no longer keeps the workflow agent's conversation" } } })
        }
      }
      return listed
    } finally { db.close() }
  }
  /**
   * The summaries that list a conversation (`conversation_id`) or its subagents (`parent_conversation_id`): its store's
   * own, else those of a folder agy runs on that store, where agy writes the rows of what it runs: an account's own
   * (`ensureAgyAccountDirectory`), or one Mako ran a launch in beside it (`AGY_RUNS`). The store's own when none does.
   */
  private summariesListing(root: string, column: "conversation_id" | "parent_conversation_id", nativeId: string): string {
    const own = join(root, "conversation_summaries.db")
    if (basename(root) !== AGY_CLI_DATA || this.lists(own, column, nativeId)) return own
    const others: string[] = []
    for (const name of existsSync(this.home) ? readdirSync(this.home) : [])
      if ((name === AGY_KEY_DATA || accountProfile(name)) && linksShared(this.home, name)) others.push(join(this.home, name, "conversation_summaries.db"))
    const runs = join(this.home, AGY_RUNS)
    for (const account of existsSync(runs) ? readdirSync(runs) : [])
      for (const slot of readdirSync(join(runs, account), { withFileTypes: true }))
        if (slot.isDirectory() && isAgyRunOf(account, `${AGY_RUNS}/${account}/${slot.name}`)) others.push(join(runs, account, slot.name, "conversation_summaries.db"))
    return others.find((other) => this.lists(other, column, nativeId)) ?? own
  }
  private lists(database: string, column: "conversation_id" | "parent_conversation_id", nativeId: string): boolean {
    if (!existsSync(database)) return false
    try {
      const db = this.stores.open(database)
      try { return db.prepare(`SELECT 1 FROM conversation_summaries WHERE ${column} = ? LIMIT 1`).get(nativeId) !== undefined }
      finally { db.close() }
    } catch {
      return false
    }
  }
  async read(path: string) {
    const file = await this.stat(path)
    const ref = file && await this.ref(file)
    if (!ref) return null
    const db = this.stores.open(path)
    try {
      const entries: Entry[] = []
      const turn: AgyTurn = {}
      for (const raw of db.prepare("SELECT idx, step_type, step_payload FROM steps ORDER BY idx").iterate()) {
        const row = step.parse(raw)
        entries.push(...agyStepEntries(row.idx, row.step_type, row.step_payload, turn))
      }
      return { ref, entries: agyRetrySteps(entries) }
    } finally { db.close() }
  }
  /**
   * The calls a conversation's database records, as `agyStoredCalls` reads its
   * steps and generations, one row's at a time: a generation's row can hold
   * megabytes of context, so a caller on the host's event loop yields between them.
   */
  *calls(path: string): Generator<AgyStoredCall[]> {
    if (!this.root(path)) return
    yield* agyConversationCalls(this.stores, path)
  }
  async records(path: string) {
    const root = this.root(path)
    if (!root) return null
    // A session's records hold its subagents' too: each is a conversation of the same store (`children`).
    const children = (await this.children(path) ?? []).flatMap((child) => child.path ? [child] : [])
    const databases = []
    const listed: string[] = []
    const files: string[] = []
    const parent = basename(path, ".db")
    for (const conversation of [{ nativeId: parent, path }, ...children]) {
      if (!conversation.path || !existsSync(conversation.path)) continue
      const db = this.stores.open(conversation.path)
      try {
        const tables = tableNames.parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all())
        databases.push({ path: conversation.path, tables: tables.map(({ name }) => ({ table: name })) })
      } finally { db.close() }
      listed.push(conversation.nativeId)
      // What agy kept of a subagent beside the conversation that started it: its role and the step that started it (`children`).
      if (conversation.nativeId !== parent) {
        const record = join(agySubagentsFolder(root.path, ("spawnedBy" in conversation && conversation.spawnedBy) || parent), conversation.nativeId + ".json")
        if (existsSync(record)) files.push(record)
      }
    }
    // One unit for the summaries the conversation and its subagents are listed in: each conversation's row, read together.
    if (listed.length) databases.push({ path: join(root.path, "conversation_summaries.db"), tables: [{ table: "conversation_summaries", where: `conversation_id IN (${listed.map(() => "?").join(", ")})`, params: listed }] })
    return { roots: [root], files, databases }
  }
}

import { isDeepStrictEqual } from "node:util"
import { FolderHoldSchema } from "../contracts/folder-hold.js"
import { askedWaiting, type AgentAsk } from "../contracts/agent-asks.js"
import { HostFailureError } from "../contracts/provider-failure.js"
import { checkpointCountersAvailable, type WalPrimer, type WalCheckpoint } from "./wal-primer.js"
import type { JournalDormancy, Sleeper } from "./journal-dormancy.js"
import { ProviderFailureEvidenceSchema, StoredFailureFields, readStoredFailure, savedFailure, storedFailureEvidence, type ProviderFailureEvidence } from "../contracts/provider-failure-evidence.js"
import type { ProviderFailureKind } from "../contracts/provider-failure.js"
import type { RequestRetry } from "../contracts/delivery-retry.js"
import { savedRetry } from "../contracts/retry-cause.js"
import type { SnapshotSettlement } from "../contracts/snapshot-budget.js"
import { LiveInputQuestionSchema } from "../contracts/live-questions.js"
import { ApprovalOriginSchema, NativeApprovalIdentitySchema } from "../contracts/approval-response.js"
import { PromptDeliverySchema } from "../contracts/prompt-delivery.js"
import { NativePromptReferenceSchema } from "../contracts/native-prompt-identity.js"
import { NativeAgentRosterSchema, providerRoster, sameProviderWork } from "../contracts/native-agents.js"
import { NoticeSchema } from "../contracts/agents.js"
import { ConversationGoalSchema } from "../contracts/live-goals.js"
import { ReviewTargetSchema } from "../contracts/live-reviews.js"
import {
  ModelOptionSchema,
  SessionSettingsSchema,
} from "@mako/sessions/settings"
import {
  CompactionRecoverySchema,
  compactionPending,
  ContextManifestSchema,
  ConversationControlSchema,
  readStoredReason,
  StoredReason,
  NativeTotalsSchema,
  PromptAttachmentSchema,
  RequestRetrySchema,
} from "../contracts/conversation-control.js"
import { createHash, randomUUID } from "node:crypto"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import { basename, join, resolve } from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import { z } from "zod"
import { ExecutionContextSchema } from "../contracts/execution-context.js"
// Each from its own module, not `@mako/sessions`' index: the journal's workers (the listers, the retirement reader, the
// cold reader) load this module, and the index loads the whole package (its catalog, record store and daemon).
import { DecodedEntrySchema, ThreadRefSchema } from "@mako/sessions/thread-schema"
import { entriesFromMessages } from "@mako/sessions/entry-sink"
import type { DecodedEntry, ThreadPage } from "@mako/sessions"
import { ToolGrowthSchema, changedEntryStart, continues, growTool, type ToolGrowth } from "@mako/sessions/live-content"
import { RunSnapshotsSchema, type RunSnapshots } from "../contracts/workspace-snapshots.js"
import { RequestChangesSchema } from "../contracts/turn-changes.js"
import { TurnUndoneSchema } from "../contracts/turn-review.js"
import { ACCOUNT_SWITCH_WAITS, INTERRUPTION_REASONS, JOINED_MAX, MAX_INTERRUPTED_CALLS, savedReason, type LiveRequest, type LiveSnapshot, type LiveSummary } from "../contracts/live-conversations.js"
import { cutLast, workTakenAt, type CutFacts, type WorkFacts } from "../contracts/turn-continuation.js"
import { BILLING_UNITS } from "../contracts/usage-ledger.js"
import { ActorSchema } from "../contracts/thread-identity.js"
import { laterPrompt, personPromptedAt, type PromptedRequest } from "../contracts/worked-at.js"
import { ACCESS_TIER_NAMES } from "../contracts/access.js"
import type { LiveSessionMode } from "../contracts/providers-acp.js"
import { hostWarn } from "../base/host-log.js"
import { journalActivity, KEEP_ACTIVITY, STREAM_ACTIVITY, workChanged } from "./last-moved.js"
import { foldMakoLog, MAKO_LOG_SCHEMA, makoFacts, makoLogDifference, type MakoLogEvent, type MakoLogState } from "./mako-log.js"
import { baseKeptBecause, baseKeptOnceHeld, refreshedFacts, sourceOfPage, storedBase } from "./base-source.js"
import { RECLAIM_MIN_BYTES, journalOpened, type Reclaimed } from "./journal-reclaim.js"
import { topic } from "../base/topic.js"
import { APPEND, appended, appendRows, BLOCK_APPENDS_TABLE, prepareRangeWrite } from "./journal-append-ranges.js"
import { BASE_HEADER_TABLES, baseHeaderOf } from "./journal-base-header.js"
import type { JournalIndexes, JournalWriteOp, JournalWriter, JournalWrites } from "./journal-writer.js"
import { coveredAttachments, cutOffRequests, mergedBaseSteps } from "./stream-merging.js"
import { holdsRetainedFile, recordCopy } from "./tool-images.js"
import { errorMessage } from "../base/error-message.js"
import { EntrySchema, replyGoesBack, replyRole, type Entry, type ReplyFacts } from "@mako/sessions/entries"
import { REPLY_INDEX_DROP, REPLY_INDEX_PUT, REPLY_INDEX_TABLE, REPLY_INDEX_THROUGH, replyFactsOf, replyRowOf } from "./reply-index.js"
import type { PageCounts } from "../contracts/history-pages.js"
import { sharedBase } from "./shared-entries.js"
import { EntryPager, type PagedRows, type PagedTable } from "./paged-entries.js"
import { atOnce, inSlices, StepsStopped, type Steps } from "@mako/sessions/slices"
import { holdDue, holdOf, sooner, transferDue } from "../contracts/request-hold.js"

/** The folder a held message waits for, read from the journal's requests for its summary (`LiveSummary.folderHold`). */
const HeldFolderRowSchema = z.lazy(() => z.object({ path: z.string() }).optional())

const LiveSessionModeSchema: z.ZodType<LiveSessionMode> = z.object({
  id: z.string(),
  name: z.string(),
  access: z.enum(ACCESS_TIER_NAMES).optional(),
  enforcement: z.enum(["provider", "launch", "mako"]).optional(),
  description: z.string().optional(),
})

const LegacyHostModeSchema = z.lazy(() => z.object({ enforcement: z.literal("host") }))
const DelegatedSchema = z.lazy(() => z.looseObject({ ancestry: z.looseObject({ kind: z.literal("delegation") }) }))
/**
 * Delegate, retired, made each child a fork of its parent with a task: its
 * journal reads as a fork. A parent's list of children isn't read, and goes
 * at its next write.
 */
const StoredControlSchema = z.preprocess((value) => {
  const delegated = DelegatedSchema.safeParse(value)
  return delegated.success ? { ...delegated.data, ancestry: { ...delegated.data.ancestry, kind: "fork" } } : value
}, ConversationControlSchema)


const TokenCountsSchema = z.lazy(() => z.object({
  input: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  output: z.number(),
  reasoning: z.number().optional(),
}))
const CostSchema = z.lazy(() => z.object({ amount: z.number(), currency: z.string() }))
const UnrecordedSchema = z.lazy(() => z.object({ tokens: z.number().int().nonnegative(), cost: z.number().int().nonnegative() }))
/** What a turn spent, as Mako measured it; see `TurnSpend`. */
const TurnSpendSchema = z.lazy(() => z.object({
  provider: z.string(),
  model: z.string().optional(),
  at: z.number(),
  tokens: TokenCountsSchema.optional(),
  cost: z.number().nonnegative().optional(),
  estimate: z.object({ amount: z.number().nonnegative(), currency: z.literal("USD"), table: z.string() }).optional(),
  // A unit this build doesn't know drops the figure, not the turn.
  billed: z.object({ amount: z.number().nonnegative(), unit: z.enum(BILLING_UNITS) }).optional().catch(undefined),
  unrecorded: z.enum(["tokens", "cost"]).optional(),
}))
/** A turn Mako didn't send, or what was spent after the last; see `HarnessTurn`. */
export const HarnessTurnSchema = z.lazy(() => z.object({ id: z.string(), kind: z.enum(["turn", "after"]), spend: TurnSpendSchema }))

/** Only owned slots (failure evidence and kind, a retry's cause) are encoded; native permission/tool payloads remain opaque. */
const RequestEvidenceFieldsSchema = z.lazy(() => z.looseObject({ ...StoredFailureFields, failureEvidence: ProviderFailureEvidenceSchema.optional(), retry: RequestRetrySchema.optional() }).overwrite(readStoredFailure))
const RequestEvidencePatchSchema = z.lazy(() => z.looseObject({ set: RequestEvidenceFieldsSchema.optional() }))
const TransferFailureFieldsSchema = z.lazy(() => z.looseObject({ state: z.looseObject(StoredFailureFields).overwrite(readStoredFailure).optional() }))
const TransferFailurePatchSchema = z.lazy(() => z.looseObject({ set: TransferFailureFieldsSchema.optional() }))
function storedRequestFields<Fields extends { failure?: ProviderFailureKind | undefined; failureEvidence?: ProviderFailureEvidence | undefined; retry?: RequestRetry | undefined }>(fields: Fields) {
  return { ...fields, ...savedFailure(fields.failure), failureEvidence: fields.failureEvidence && storedFailureEvidence(fields.failureEvidence), ...fields.retry && { retry: savedRetry(fields.retry) } }
}
function storedTransferFields(fields: z.infer<typeof TransferFailureFieldsSchema>) {
  return fields.state ? { ...fields, state: { ...fields.state, ...savedFailure(fields.state.failure) } } : fields
}
function logRow(event: MakoLogEvent): string {
  if (event.kind === "request") return JSON.stringify(storedRequestFields(RequestEvidenceFieldsSchema.parse(event.value)))
  if (event.kind.startsWith("request.")) {
    const fields = RequestEvidencePatchSchema.parse(event.value)
    if (fields.set) return JSON.stringify({ ...fields, set: storedRequestFields(fields.set) })
  } else if (event.kind === "transfer") return JSON.stringify(storedTransferFields(TransferFailureFieldsSchema.parse(event.value)))
  else if (event.kind.startsWith("transfer.")) {
    const fields = TransferFailurePatchSchema.parse(event.value)
    if (fields.set) return JSON.stringify({ ...fields, set: storedTransferFields(fields.set) })
  }
  return JSON.stringify(event.value)
}

/** Restore only the owned slots before replay, keeping unknown and native payload fields verbatim. */
function readLogValue(kind: string, value: MakoLogEvent["value"]): MakoLogEvent["value"] {
  if (kind === "request") return LogValueSchema.parse(RequestEvidenceFieldsSchema.parse(value))
  if (kind.startsWith("request.")) return LogValueSchema.parse(RequestEvidencePatchSchema.parse(value))
  if (kind === "transfer") return LogValueSchema.parse(TransferFailureFieldsSchema.parse(value))
  if (kind.startsWith("transfer.")) return LogValueSchema.parse(TransferFailurePatchSchema.parse(value))
  return value
}

/**
 * A request as its row keeps it: a reason older builds don't know saved as the
 * one they read it as, with the exact one beside it (`OLDER_READING`), so a
 * journal this build writes still opens in a build before it.
 */
function requestRow(request: LiveRequest): string {
  const { interruption, continues } = request
  const stored = storedRequestFields(request)
  if (!interruption && !continues) return JSON.stringify(stored)
  return JSON.stringify({
    ...stored,
    ...interruption && { interruption: { ...interruption, ...savedReason(interruption.reason) } },
    ...continues && { continues: { ...continues, ...savedReason(continues.reason) } },
  })
}

/** The conversation's control as the metadata row keeps it: a transfer's continuation saved as a request's is (`requestRow`). */
function controlRow(control: LiveSnapshot["control"]): z.input<typeof ConversationControlSchema> | undefined {
  if (!control) return control
  const transfers = control.transfers.map((transfer) => ({
    ...transfer,
    ...transfer.continues && { continues: { ...transfer.continues, ...savedReason(transfer.continues.reason) } },
    ...transfer.state.kind === "failed" && { state: { ...transfer.state, ...savedFailure(transfer.state.failure) } },
  }))
  if (control.compactionRecovery?.origin === "native" || control.compactionRecovery?.state.kind === "reconcile") {
    const { compactionRecovery, ...rest } = control
    return { ...rest, pendingCompactionRecovery: compactionRecovery, transfers }
  }
  return { ...control, transfers }
}

export const LiveRequestSchema = z.object({
  actor: ActorSchema.optional(),
  grants: z.array(z.string().max(1024)).max(100).optional(),
  nativeDelivery: PromptDeliverySchema.optional(),
  nativePrompt: NativePromptReferenceSchema.optional(),
  targetBindingId: z.string().optional(),
  snapshots: RunSnapshotsSchema.optional(),
  changes: RequestChangesSchema,
  undone: TurnUndoneSchema,
  tuning: SessionSettingsSchema.optional(),
  mode: z.string().optional(),
  ruleLines: z.array(z.string()).optional(),
  inputDigest: z.string().optional(),
  nativeRun: z
    .object({
      bindingId: z.string(),
      runId: z.string(),
      forkId: z.string().optional(),
    })
    .optional(),
  id: z.string().uuid(),
  /** When the host admitted it (epoch milliseconds); unset in journals written before it was kept. */
  createdAt: z.number().nonnegative().optional(),
  admissionOrder: z.number().int().positive().optional(),
  notification: z.literal(true).optional(),
  quiet: z.literal(true).optional(),
  preserveQuestions: z.literal(true).optional(),
  expects: z.literal("answer").optional(),
  joined: z.array(z.object({ id: z.string().max(200), at: z.number() })).max(JOINED_MAX).optional(),
  joinedInto: z.string().max(200).optional(),
  dispatchedAt: z.number().optional(),
  text: z.string().max(1_000_000),
  attachments: z.array(PromptAttachmentSchema),
  displayText: z.string().optional(),
  context: z.array(ContextManifestSchema).optional(),
  status: z.enum([
    "queued",
    "held",
    "canceled",
    "dispatching",
    "completed",
    "failed",
    "uncertain",
    "interrupted",
  ]),
  error: z.string().optional(),
  carried: z.object({ at: z.number(), to: z.literal("cloud") }).optional(),
  // What it waits for is read again whenever the wait is checked; one this build doesn't know is its current step.
  accountSwitch: z.object({ reason: z.enum(["selection", "credentials"]), waitingFor: z.enum(ACCOUNT_SWITCH_WAITS).catch("operation") }).optional(),
  ownerCheck: z.object({ since: z.number() }).optional(),
  editing: z.literal(true).optional(),
  pause: z.literal("stop").optional(),
  signIn: z.object({ id: z.string().uuid().optional(), verification: z.number().int().nonnegative().optional(), ready: z.string().uuid().optional(), harness: z.string(), account: z.string(), credential: z.string(), at: z.number() }).optional(),
  wake: z.object({ at: z.number(), after: z.string(), since: z.number().optional() }).optional(),
  retry: RequestRetrySchema.optional(),
  folder: FolderHoldSchema.optional(),
  digest: z.object({ notices: z.array(NoticeSchema), lines: z.array(z.string()).optional(), sentAt: z.number().optional(), heard: z.literal(true).optional(), resting: z.literal(true).optional(), nextTry: z.number().optional() }).optional(),
  interruption: z
    .object({
      ...StoredReason,
      at: z.number(),
      autoContinue: z.object({ at: z.number() }).optional(),
      calls: z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            result: z.enum(["none", "unseen"]),
            file: z.string().optional(),
          })
        )
        .max(MAX_INTERRUPTED_CALLS)
        .optional(),
      moreCalls: z.number().int().positive().optional(),
      since: z.number().optional(),
      told: z.number().optional(),
      closed: z.array(z.string()).optional(),
      stopped: z.array(z.string()).optional(),
    })
    .transform(readStoredReason)
    .optional(),
  ...StoredFailureFields,
  failureEvidence: ProviderFailureEvidenceSchema.optional(),
  failureLink: z.object({ url: z.string(), label: z.string() }).optional(),
  /** The session's usage reading when this request was dispatched; `spend` is measured from it. */
  usageFrom: z.object({
    tokens: TokenCountsSchema.optional(),
    cost: CostSchema.optional(),
    unrecorded: UnrecordedSchema.optional(),
  }).optional(),
  /** What answering this request spent, as Mako measured it; see `TurnSpend`. */
  spend: TurnSpendSchema.optional(),
  continues: z
    .object({
      requestId: z.string(),
      ...StoredReason,
      auto: z.boolean(),
      brief: z.string().optional(),
      since: z.number().optional(),
    })
    .transform(readStoredReason)
    .optional(),
  goal: z.object({ step: z.enum(["set", "pause", "resume", "clear", "continue"]), turn: z.number().int().positive().optional() }).optional(),
  review: ReviewTargetSchema.optional(),
  verbatim: z.literal(true).optional(),
})
/** A request as its row keeps it, its exact failure kind restored (`savedFailure`). */
const StoredRequestSchema = LiveRequestSchema.transform(readStoredFailure)
const MetadataSchema = z.lazy(() => z.object({
  baseSource: z.object({
    harness: z.string(), nativeId: z.string(), path: z.string(),
    span: z.object({ entries: z.number().int().nonnegative(), ids: z.string(), heldAt: z.number() }).optional(),
  }).optional(),
  baseCoveredBlocks: z.number().int().nonnegative().optional(),
  baseLiveStart: z.number().int().nonnegative().optional(),
  baseSupplied: z.number().int().nonnegative().optional(),
  nativeAgents: NativeAgentRosterSchema.optional(),
  goal: ConversationGoalSchema.optional(),
  control: StoredControlSchema.optional(),
  session: z.object({
    executionContext: ExecutionContextSchema.optional(),
    connection: z.enum([
      "starting",
      "connected",
      "hibernated",
      "disconnected",
    ]),
    id: z.string(),
    nativeId: z.string().optional(),
    harness: z.string(),
    cwd: z.string(),
    title: z.string().optional(),
    status: z.enum(["starting", "ready", "running", "failed", "closed"]),
    // Retain old journals without restoring retired host-enforced choices.
    modes: z.preprocess(
      value => Array.isArray(value) ? value.filter(mode =>
        !LegacyHostModeSchema.safeParse(mode).success
      ) : value,
      z.array(LiveSessionModeSchema)
    ),
    currentMode: z.string().nullable(),
    launchMode: z.string().optional(),
    planReturn: z.string().optional(),
    configOptions: z.array(ModelOptionSchema),
    settings: SessionSettingsSchema.optional(),
    lastStop: z.string().optional(),
    failureEvidence: ProviderFailureEvidenceSchema.optional(),
    error: z.string().optional(),
    // How full the context is and the harness's own session totals belong to
    // the conversation and reopen with it; what was spent belonged to the
    // process that ended.
    usage: z.object({
      used: z.number().optional(),
      size: z.number().optional(),
      compactedFrom: z.number().optional(),
      // Journals before October 12 kept the old reading beside a flag; it reopens as what the context held before.
      compacted: z.boolean().optional(),
      native: NativeTotalsSchema.optional(),
    }).transform(({ compacted, used, ...usage }) =>
      compacted && used !== undefined ? { ...usage, compactedFrom: used } : used === undefined ? usage : { ...usage, used }
    ).optional(),
  }),
  revision: z.number().int().nonnegative(),
  threadPath: z.string().optional(),
  createdAt: z.number(),
  permissions: z.array(
    z.object({
      origin: ApprovalOriginSchema.optional(),
      native: NativeApprovalIdentitySchema.optional(),
      observationId: z.string().optional(),
      id: z.string(),
      sessionId: z.string(),
      title: z.string(),
      detail: z.string().optional(),
      kind: z.string().optional(),
      options: z.array(
        z.object({
          optionId: z.string(),
          name: z.string(),
          kind: z.string().optional(),
        })
      ),
      questions: z.array(LiveInputQuestionSchema).optional(),
      implementsPlan: z.object({ plan: z.string(), approve: z.string() }).optional(),
      feedbackOption: z.string().optional(),
      link: z.object({ url: z.string(), opens: z.string() }).optional(),
      gone: z.literal(true).optional(),
    })
  ),
}))
const BaseFields = z.object({
  ref: ThreadRefSchema,
  checkpoint: z.number().optional(),
  start: z.number(),
  total: z.number(),
  hasEarlier: z.boolean(),
  translator: z.string().optional(),
})
const BaseSchema = BaseFields.extend({ entries: z.array(EntrySchema) })
/** A base stored before 2026-10-15, its entries grouped into messages and its indices counting them. */
const MessageBaseSchema = BaseFields.extend({ entries: z.array(DecodedEntrySchema) })

/** A journal's order of keys, an id, and a count, each read with a schema made once. */
const KeyListSchema = z.lazy(() => z.array(z.string()))
const UuidSchema = z.string().uuid()
const CountRow = z.lazy(() => z.object({ count: z.number() }))
/** The pragmas a journal's free space is read from, each schema made once. */
const PageSizeRow = z.lazy(() => z.object({ page_size: z.number() }))
const PageCountRow = z.lazy(() => z.object({ page_count: z.number() }))
const FreelistRow = z.lazy(() => z.object({ freelist_count: z.number() }))

/** How many rows a journal's read (`LiveJournal.reading`) reads and parses between two stops. */
const ROWS_PER_STEP = 128

/** How long `stageBase` writes rows before it lets other work run. */
const STAGE_SLICE_MS = 4
/** The same while something waits for the rows (`writtenAhead`): a turn about to start. */
const STAGE_SLICE_WAITED_MS = 8
/**
 * Pages of the write-ahead log a commit checkpoints at while rows are written
 * ahead. The commit that crosses the mark copies and syncs what the commits
 * since wrote; at SQLite's 1,000 pages (4MB), writing a history of 150MB
 * ahead crossed it 40 times, and now and then one of those commits held the
 * loop for 75ms. A quarter of that a time stays well inside 50ms.
 */
const STAGE_CHECKPOINT_PAGES = 256

/** Where a run of `writeBaseRows` stopped, and the entry each row it wrote holds. */
interface RowsWritten {
  at: number
  rows: Map<number, Entry>
}

/** What a commit wrote of the base: no copy, or the rows it wrote and how many the copy has. */
type BaseWrite = { kept: false } | { kept: true; rows: Map<number, Entry>; length: number }

/** The base row of a base kept an entry a row (`base_entries`): its page without entries, and how many rows hold them. */
const BaseHeaderRowSchema = BaseFields.extend({ entryRows: z.number().int().nonnegative() })
const BaseEntryRowSchema = z.lazy(() => z.object({ id: z.number().int().nonnegative(), value: z.string() }))

/** A stored base as `readBase` gives it back. `whole` is one an earlier build wrote as one row: written as rows once it changes. */
interface StoredBase {
  base: ThreadPage
  entryIndex?: (message: number) => number
  whole?: true
}

/**
 * The base journal `db` keeps: none, or its page with its entries read from
 * their rows. One an earlier build kept whole in the base row reads too.
 */
export function readBase(db: DatabaseSync): StoredBase | null {
  return atOnce(readBaseSteps(db))
}

/** `readBase` as `Steps`: its rows are read and parsed `ROWS_PER_STEP` at a time. */
function* readBaseSteps(db: DatabaseSync): Steps<StoredBase | null> {
  return storedBaseOf(yield* baseRowSteps(db))
}

/**
 * The base row and its entries' rows, read and parsed: plain data, so a reader (`JournalReaders`) can read them and
 * hand them over. A base an earlier build kept in the base row is handed over as that row says it.
 */
type BaseRows = { kind: "rows"; page: Omit<z.infer<typeof BaseHeaderRowSchema>, "entryRows">; entries: Entry[] } | { kind: "value"; value: unknown }

function* baseRowSteps(db: DatabaseSync): Steps<BaseRows | null> {
  const row = db.prepare("SELECT value FROM base WHERE id=1").get()
  if (!row) return null
  const value: unknown = JSON.parse(RowSchema.parse(row).value)
  if (value === null) return null
  const header = BaseHeaderRowSchema.safeParse(value)
  if (!header.success) return { kind: "value", value }
  const { entryRows, ...page } = header.data
  const entries: Entry[] = []
  const rows = db.prepare("SELECT id, value FROM base_entries WHERE id >= ? AND id < ? ORDER BY id")
  for (let from = 0; from < entryRows; from += ROWS_PER_STEP) {
    for (const stored of rows.all(from, Math.min(from + ROWS_PER_STEP, entryRows))) {
      const entry = BaseEntryRowSchema.parse(stored)
      if (entry.id !== entries.length) throw new Error(`The journal's history is missing entry ${entries.length}`)
      entries.push(EntrySchema.parse(JSON.parse(entry.value)))
    }
    if (entries.length !== Math.min(from + ROWS_PER_STEP, entryRows)) break
    yield
  }
  if (entries.length !== entryRows) throw new Error(`The journal's history holds ${entries.length} of its ${entryRows} entries`)
  return { kind: "rows", page, entries }
}

/** The base `rows` say, as `readBase` gives it back. */
function storedBaseOf(rows: BaseRows | null): StoredBase | null {
  if (!rows) return null
  if (rows.kind === "rows") return { base: { ...rows.page, entries: rows.entries } }
  const { value } = rows
  const flat = BaseSchema.safeParse(value)
  if (flat.success) return { base: flat.data, whole: true }
  const grouped = MessageBaseSchema.parse(value)
  const starts = [0]
  for (const message of grouped.entries) starts.push(starts.at(-1)! + itemsIn(message))
  const entries = entriesFromMessages(grouped.entries)
  const { start } = grouped
  const entryIndex = (message: number) => start + starts[Math.max(0, Math.min(message - start, grouped.entries.length))]
  const total = entryIndex(Math.min(grouped.total, start + grouped.entries.length)) + Math.max(0, grouped.total - start - grouped.entries.length)
  return { base: { ...grouped, entries, total }, entryIndex, whole: true }
}

/**
 * Everything a journal's rows hold that its snapshot is made of, read and parsed (`journalRowSteps`): plain data,
 * read here or on a reader (`JournalReaders`) and made into the snapshot by the journal that owns the file.
 */
export interface JournalRows {
  metadata: string
  revision: number
  blocks: Entry[]
  appends: { block: number; value: AppendValue }[]
  base: BaseRows | null
  requests: LiveRequest[]
  order: string[] | undefined
  harnessTurns: z.infer<typeof HarnessTurnSchema>[]
  /** Mako's log, when it was asked for, and whether it holds anything. */
  log: MakoLogEntry[] | undefined
  logBegun: boolean
}

/** How often a read on a reader looks whether its host is stopping. */
const STOP_LOOK_MS = 20

/** Reads a journal file's rows elsewhere than the loop (`JournalReaders.read`); `withLog` reads Mako's log too. */
export type JournalReader = (path: string, withLog: boolean) => Promise<JournalRows | null>

/** A journal's rows, `ROWS_PER_STEP` at a time; null for one with nothing kept yet. Run in one read transaction. */
export function* journalRowSteps(db: DatabaseSync, withLog: boolean): Steps<JournalRows | null> {
  const metadata = metadataRow(db)
  if (!metadata) return null
  const revision = ProgressSchema.safeParse(db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision ?? 0
  const blocks: Entry[] = []
  const blockRows = db.prepare("SELECT id, value FROM blocks WHERE id > ? ORDER BY id LIMIT ?")
  for (let last = -1; ;) {
    const rows = blockRows.all(last, ROWS_PER_STEP)
    for (const row of rows) {
      const block = BlockRowSchema.parse(row)
      blocks.push(EntrySchema.parse(JSON.parse(block.value)))
      last = block.id
    }
    if (rows.length < ROWS_PER_STEP) break
    yield
  }
  const appends = appendRows(db, false).all().map(value => {
    const row = AppendRowSchema.parse(value)
    return { block: row.block_id, value: decodeAppend(row) }
  })
  const base = yield* baseRowSteps(db)
  const { requests, order } = yield* requestRowSteps(db)
  const harnessTurns = db.prepare("SELECT value FROM harness_turns ORDER BY rowid").all()
    .map((row) => HarnessTurnSchema.parse(JSON.parse(RowSchema.parse(row).value)))
  const logBegun = Boolean(db.prepare("SELECT 1 AS found FROM log LIMIT 1").get())
  const log = withLog ? yield* makoLogRowSteps(db) : undefined
  return { metadata, revision, blocks, appends, base, requests, order, harnessTurns, log, logBegun }
}

function assembledBlocks(rows: JournalRows) {
  const { blocks } = rows
  for (const { block, value } of rows.appends) blocks[block] = applyAppend(blocks[block], value)
  return blocks
}

/** Only a complete, local source can reproduce the original answer. Never
 * reconcile a journal or follow an external base on behalf of a review. */
export function* forkReviewSource(db: DatabaseSync): Steps<LiveSnapshot | undefined> {
  const rows = yield* journalRowSteps(db, false)
  if (!rows || rows.base) return
  const saved = MetadataSchema.parse(JSON.parse(rows.metadata))
  if (saved.baseSource || saved.baseCoveredBlocks || saved.baseLiveStart !== undefined || saved.control?.ancestry ||
    rows.requests.some(request => request.status === "queued" || request.status === "dispatching")) return
  return { ...saved, revision: Math.max(saved.revision, rows.revision), blocks: assembledBlocks(rows), requests: rows.requests, base: null }
}

function* requestRowSteps(db: DatabaseSync): Steps<Pick<JournalRows, "requests" | "order">> {
  const requests: LiveRequest[] = []
  const requestRows = db.prepare("SELECT rowid AS at, value FROM requests WHERE rowid > ? ORDER BY rowid LIMIT ?")
  for (let last = -1; ;) {
    const rows = requestRows.all(last, ROWS_PER_STEP)
    for (const row of rows) {
      const request = RowAtSchema.parse(row)
      requests.push(StoredRequestSchema.parse(JSON.parse(request.value)))
      last = request.at
    }
    if (rows.length < ROWS_PER_STEP) break
    yield
  }
  const orderRow = db.prepare("SELECT keys FROM request_order WHERE id=1").get()
  const order = orderRow ? KeyListSchema.safeParse(JSON.parse(RowKeysSchema.parse(orderRow).keys)).data : undefined
  return { requests, order }
}

function* makoLogRowSteps(db: DatabaseSync): Steps<MakoLogEntry[]> {
  const entries: MakoLogEntry[] = []
  const rows = db.prepare("SELECT seq, at, kind, value, origin, schema FROM log WHERE seq > ? ORDER BY seq LIMIT ?")
  for (let last = 0; ;) {
    const read = rows.all(last, ROWS_PER_STEP * 4)
    for (const row of read) {
      const entry = LogRowSchema.parse(row)
      entries.push({ ...entry, value: readLogValue(entry.kind, LogValueSchema.parse(JSON.parse(entry.value))) })
      last = entry.seq
    }
    if (read.length < ROWS_PER_STEP * 4) return entries
    yield
  }
}

function itemsIn(message: DecodedEntry): number {
  return message.kind === "assistant" ? message.blocks.length : 1
}
const RowSchema = z.lazy(() => z.object({ value: z.string() }))
const BlockRowSchema = z.lazy(() => z.object({ id: z.number().int(), value: z.string() }))
const RowAtSchema = z.lazy(() => z.object({ at: z.number().int(), value: z.string() }))
const RowKeysSchema = z.lazy(() => z.object({ keys: z.string() }))
/** A request's status and why it was cut short, as `LiveJournal.cut` reads them. */
type NewestRow = z.infer<typeof NewestRowSchema>
const NewestRowSchema = z.lazy(() => z.object({
  status: z.enum(["queued", "held", "canceled", "dispatching", "completed", "failed", "uncertain", "interrupted"]),
  reason: z.enum(INTERRUPTION_REASONS).nullable(),
  created: z.number().nullable(),
  dispatched: z.number().nullable(),
  /** A note for its information, or an answer (`takesWork`). */
  aside: z.number().nullable(),
}))
const NEWEST_FACTS = "json_extract(value, '$.status') AS status, json_extract(value, '$.interruption.reason') AS reason, json_extract(value, '$.createdAt') AS created, json_extract(value, '$.dispatchedAt') AS dispatched, coalesce(json_extract(value, '$.notification'), json_extract(value, '$.preserveQuestions')) AS aside"

/**
 * Whether `next` is `previous` with requests added after it and none moved: the rows' insertion order still says the
 * queue's, so no `request_order` row is needed. A removal keeps the order of the rest.
 */
function appendedTo(previous: readonly LiveRequest[] | undefined, next: readonly LiveRequest[]): boolean {
  if (!previous) return true
  const known = new Set(previous.map((request) => request.id))
  let at = 0
  let added = false
  for (const request of next) {
    if (!known.has(request.id)) {
      added = true
      continue
    }
    if (added) return false
    while (at < previous.length && previous[at].id !== request.id) at++
    if (at === previous.length) return false
    at++
  }
  return true
}

/** `requests` sorted in place by `order`; any it doesn't name keep their place after those it does. */
function inOrder(requests: LiveRequest[], order: readonly string[]): void {
  const place = new Map(order.map((id, index) => [id, index]))
  const indexed = requests.map((request, index) => ({ request, key: place.get(request.id) ?? order.length + index }))
  indexed.sort((left, right) => left.key - right.key)
  indexed.forEach((item, index) => { requests[index] = item.request })
}
const AppendRowSchema = z.lazy(() => z.object({
  block_id: z.number().int().nonnegative(),
  value: z.string(),
  patch: z.string().nullable(),
}))
const GrowthSchema = z.lazy(() => z.union([
  z.string().transform((text) => ({ kind: "text" as const, text })),
  ToolGrowthSchema.transform((growth) => ({ kind: "tool" as const, growth })),
]))
const RangePatch = z.lazy(() => z.tuple([z.int().nonnegative(), z.array(z.tuple([z.int().nonnegative(), z.int().nonnegative()]))]))

function decodeAppend(row: z.infer<typeof AppendRowSchema>) {
  return {
    payload: GrowthSchema.parse(JSON.parse(row.value)),
    patch: row.patch === null ? undefined : RangePatch.parse(JSON.parse(row.patch)),
  }
}
type AppendValue = ReturnType<typeof decodeAppend>

function appendValue(before: Entry | undefined, block: Entry, growth?: ToolGrowth) {
  if (!before || before.id !== block.id || before.record !== block.record || before.at !== block.at) return
  let payload: string | ToolGrowth
  if (growth && block.type === "tool" && before.type === "tool") payload = growth
  else if ((block.type === "text" || block.type === "thinking") && before.type === block.type) {
    if (block.model !== before.model || block.usage !== before.usage) return
    if (block.type === "text" && before.type === "text" && block.phase !== before.phase) return
    if (block.text.length === before.text.length && block.stream === before.stream) return
    if (!continues(block.text, before.text)) return
    payload = block.text.slice(before.text.length)
  } else return

  const value = JSON.stringify(payload)
  const prior = before.stream, next = block.stream
  if (prior === next) return { value, patch: null }
  // Only byte ranges within the same stream qualify. A new source, a
  // database reference or a removed reference needs a whole block.
  if (!prior?.ranges || !next?.ranges || prior.file !== next.file || prior.rows || next.rows) return
  let keep = 0
  while (keep < prior.ranges.length && keep < next.ranges.length) {
    const a = prior.ranges[keep], b = next.ranges[keep]
    if (a !== b && (a[0] !== b[0] || a[1] !== b[1])) break
    keep++
  }
  if (keep === prior.ranges.length && keep === next.ranges.length) return { value, patch: null }
  return { value, patch: JSON.stringify([keep, next.ranges.slice(keep)]) }
}

function applyAppend(before: Entry | undefined, part: AppendValue): Entry {
  const { payload, patch } = part
  let block: Entry
  if (payload.kind === "text" && (before?.type === "text" || before?.type === "thinking"))
    block = { ...before, text: before.text + payload.text }
  else if (payload.kind === "tool" && before?.type === "tool") block = growTool(before, payload.growth)
  else throw new Error("Journal append has no matching block")
  if (patch) {
    const [keep, tail] = patch
    const stream = block.stream
    if (!stream?.ranges || stream.rows || keep > stream.ranges.length) throw new Error("Journal append has no matching stream")
    block.stream = { ...stream, ranges: stream.ranges.slice(0, keep).concat(tail) }
  }
  return block
}

const ProgressSchema = z.lazy(() => z.object({ revision: z.number().int().nonnegative() }))
/** The `prompted` row: when the person last sent a request here, or null for never, and how many requests it read. */
const PromptedRowSchema = z.lazy(() => z.object({ at: z.number().nonnegative().nullable(), requests: z.number().int().nonnegative() }))
const CountSchema = z.lazy(() => z.object({ count: z.number().int().nonnegative() }))
/** A request's admission and who sent it, as `requestTimes` projects them; an older journal's request has neither. */
const RequestTimeSchema = z.lazy(() => z.object({ at: z.number().nonnegative().nullable(), kind: z.enum(["person", "agent", "service"]).nullable() }))

/**
 * Mako's log (`mako-log.ts`), in the conversation's own file so each event
 * commits with the rows it changes. `origin` is `host` for what this build
 * did and `journal` for facts taken in from rows an earlier build wrote.
 */
const MAKO_LOG_TABLE = `CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
  origin TEXT NOT NULL, schema INTEGER NOT NULL);`
/**
 * A base row at most this long is a page that names its rows, or none, and its header is read out of it in well under
 * a millisecond. A longer one is a copy an earlier build kept whole in the row, which only a write gives a header.
 */
const SMALL_BASE_BYTES = 64 * 1024

const LogRowSchema = z.lazy(() => z.object({
  seq: z.number().int().positive(),
  at: z.number(),
  kind: z.string(),
  value: z.string(),
  origin: z.enum(["host", "journal"]),
  schema: z.number().int().positive(),
}))
const LogValueSchema = z.lazy(() => z.record(z.string(), z.json()))
type MakoLogEntry = Omit<z.infer<typeof LogRowSchema>, "value"> & MakoLogEvent

/**
 * Kept in their own tables, or by this host only; `revision` is in `progress`, which every flush moves; `wakeAt` is
 * read from `requests`, and `promptedAt` from `prompted`, which each commit of the requests keeps. `accountListed`, `elsewhere`, `elsewhereKind`, `placedOn`, `via`, `order`,
 * `waitingOn`, `waitingFor`, `attention`, `threadTitle`, `quietSince`, `cloudContinue`, `movedAt`, `rail` and `copy` are a cloud
 * router's word on a conversation it relays or reads from the account's copy, never a journal's; a journal's own
 * conversation says `waitingOn` and `waitingFor` from its control's asks (`askedListing`), read, never stored. `parent` is its
 * Thread's edge, read from the Thread store whenever it's listed, and `children` its children's count, read from them.
 */
type UnstoredMetadata = "hasCompactionRecovery" | "hasSignInHold" | "folderHold" | "parent" | "children" | "fins" | "blocks" | "requests" | "harnessTurns" | "spentThrough" | "base" | "revision" | "activityAt" | "nativeActivity" | "side" | "turnWait" | "suggestion" | "historyFailure" | "accountListed" | "elsewhere" | "elsewhereKind" | "placedOn" | "via" | "waitingOn" | "waitingFor" | "attention" | "threadTitle" | "quietSince" | "quietWhy" | "cloudContinue" | "movedAt" | "rail" | "copy" | "wakeAt" | "promptedAt" | "order"

/**
 * Whether `next` holds metadata `previous` did not. Fields are compared by
 * identity, which the host keeps for what did not change, so a streamed
 * flush does not serialise a harness's commands and models again.
 */
function metadataChanged(previous: LiveSnapshot, next: LiveSnapshot): boolean {
  const changed = {
    session: previous.session !== next.session,
    control: previous.control !== next.control,
    permissions: previous.permissions !== next.permissions,
    nativeAgents: previous.nativeAgents !== next.nativeAgents && !sameProviderWork(previous.nativeAgents, next.nativeAgents),
    goal: previous.goal !== next.goal,
    baseSource: previous.baseSource !== next.baseSource,
    baseCoveredBlocks: previous.baseCoveredBlocks !== next.baseCoveredBlocks,
    baseLiveStart: previous.baseLiveStart !== next.baseLiveStart,
    baseSupplied: previous.baseSupplied !== next.baseSupplied,
    threadPath: previous.threadPath !== next.threadPath,
    nativePaths: previous.nativePaths !== next.nativePaths,
    nativeIds: previous.nativeIds !== next.nativeIds,
    hasSessionQuestions: previous.hasSessionQuestions !== next.hasSessionQuestions,
    epoch: previous.epoch !== next.epoch,
    createdAt: previous.createdAt !== next.createdAt,
    threadId: previous.threadId !== next.threadId,
    sessionId: previous.sessionId !== next.sessionId,
    history: previous.history !== next.history,
  } satisfies Record<Exclude<keyof LiveSnapshot, UnstoredMetadata>, boolean>
  return Object.values(changed).some(Boolean)
}

const AppendCountSchema = z.lazy(() => z.object({
  block_id: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
}))

/** The metadata row with the session's model options, which have a row of their own, put back. */
function metadataRow(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT value FROM metadata WHERE id=1").get()
  if (!row) return null
  const value = RowSchema.parse(row).value
  const options = db.prepare("SELECT value FROM options WHERE id=1").get()
  if (!options) return value
  const parsed = JSON.parse(value)
  parsed.session.configOptions = JSON.parse(RowSchema.parse(options).value)
  return JSON.stringify(parsed)
}

/**
 * What a conversation's agent asked the person through Mako's tools, on its listing line (`askedWaiting`): a window
 * that hasn't read the conversation in has only this line to list the ask in its Inbox.
 */
export function askedListing(asks: readonly AgentAsk[] | undefined): Pick<LiveSummary, "waitingOn" | "waitingFor"> {
  const waiting = askedWaiting(asks)
  return waiting ? { waitingOn: waiting.line, waitingFor: waiting.for } : {}
}

/** An older binding can name the same native session. Only the active one can supply its path and account. */
export function bindingMetadata({ session, control }: Pick<LiveSnapshot, "session" | "control">) {
  const binding = control?.bindings.find((each) => each.id === control.activeBindingId)
  if (!binding || binding.provider !== session.harness || binding.nativeId !== session.nativeId)
    return { path: undefined, pin: null }
  return { path: binding.path, pin: binding.account === "" ? null : binding.account }
}

/** Every additional binding must be an accepted handoff in this journal. A return to
 * a previous binding is valid, as is a reconnect on the first binding. */
function reviewedBindings(control: NonNullable<LiveSnapshot["control"]>, summary: LiveSummary,
  records: readonly { harness: string; nativeId: string; path: string }[], tab: boolean, split: boolean, fork: boolean) {
  const { bindings, transfers, questions, merges } = control
  const original = bindings[0]
  if (!original || !original.includesBase || bindings.length !== records.length ||
    (!split && !fork && questions?.length) || (tab && (merges.length || (!split && transfers.length))) ||
    new Set(bindings.map(binding => binding.id)).size !== bindings.length ||
    new Set(bindings.map(binding => binding.path)).size !== bindings.length) return
  // Forks begin with no bindings. The first transfer allocates a fresh ID
  // and must carry the inherited history into that exact binding.
  if (fork) {
    const first = transfers[0]
    if (!first || first.state.kind !== "accepted" || first.state.carried !== "transcript" ||
      first.state.bindingId !== original.id || first.input.bindingId || !first.state.manifest.includesBase ||
      control.ancestry?.provider !== original.provider || questions?.some(question => !question.retired)) return
  } else if (original.id !== summary.session.id) return
  for (const [index, binding] of bindings.entries()) {
    const listed = summary.nativeIds?.[index]
    if (!binding.nativeId || !binding.path || binding.resumed || binding.seeded || binding.lost || binding.accountFrom !== undefined ||
      listed?.provider !== binding.provider || listed.nativeId !== binding.nativeId ||
      summary.nativePaths?.[index] !== binding.path || !records.some(record => record.harness === binding.provider &&
        record.nativeId === binding.nativeId && record.path === binding.path)) return
  }
  const seen = new Set([original.id])
  const requests = new Set<string>()
  let carried = 0
  let active = original
  for (const transfer of transfers) {
    const { input, state } = transfer
    if (state.kind !== "accepted" || state.carried === "native" || state.nativeForkDeclined !== undefined || transfer.first !== undefined ||
      requests.has(input.id) || (input.bindingId && (input.bindingId !== state.bindingId || !seen.has(input.bindingId)))) return
    const target = bindings.find(binding => binding.id === state.bindingId)
    if (!target || target.provider !== input.provider || !target.includesBase ||
      (!seen.has(target.id) && (bindings[seen.size] !== target || !state.manifest.includesBase))) return
    if (transfer.compaction && transfer.compaction.bindingId !== active.id) return
    // LiveTransfers can queue its own transcript for the next request. Only that exact
    // consumed carry belongs to this launch. An external merge never proves a switch.
    const merge = merges[carried]
    if (merge?.id === input.id) {
      if (merge.status !== "consumed" || merge.sourceId !== input.id || merge.sourceRevision !== 0 ||
        state.carried !== "transcript" || !(state.manifest.includesBase || state.manifest.toBlock > state.manifest.fromBlock) ||
        !isDeepStrictEqual(merge.manifest, state.manifest)) return
      carried++
    }
    requests.add(input.id)
    seen.add(target.id)
    active = target
  }
  if (carried !== merges.length || seen.size !== bindings.length || active.id !== control.activeBindingId ||
    active.provider !== summary.session.harness || active.nativeId !== summary.session.nativeId ||
    (summary.threadPath && active.path !== summary.threadPath)) return
  // Dismissal by itself proves nothing. An independently retired question can no longer be answered.
  for (const question of questions ?? []) {
    const binding = bindings.find(item => item.id === question.bindingId)
    if (!binding || binding.nativeId !== question.native.sessionId ||
      question.native.questions.some(item => item.isSecret || (!question.retired && !question.answered?.includes(item.id)))) return
  }
  return original
}

/** Reopen the journal at confirmation. A snapshot that misses pending WAL entries cannot prove a launch. */
export function reviewLaunch(root: string, summary: LiveSummary, session: string, tab: boolean,
  records: readonly { harness: string; nativeId: string; path: string }[], split: boolean, reviewRevision: number, forkParent?: string) {
  const { id, harness, nativeId } = summary.session
  if (!UuidSchema.safeParse(id).success) return
  try {
    const file = join(realpathSync(root), id + ".sqlite")
    if (realpathSync(file) !== file) return
    const { database, access } = openReadOnly(file)
    try {
      database.exec("BEGIN")
      const text = metadataRow(database)
      if (!text || (access !== "live" && statSync(file + "-wal", { throwIfNoEntry: false })?.size)) return
      const saved = MetadataSchema.parse(JSON.parse(text))
      const { control, baseSource } = saved
      const progress = database.prepare("SELECT revision FROM progress WHERE id=1").get()
      if (reviewRevision > summary.revision || (reviewRevision !== summary.revision && progress?.revision !== summary.revision) ||
        !control || (forkParent ? control.ancestry?.parentId !== forkParent : control.ancestry) || control.asks?.length ||
        saved.permissions.length || saved.baseSupplied !== undefined || saved.createdAt !== summary.createdAt ||
        saved.session.id !== id || saved.session.harness !== harness || saved.session.nativeId !== nativeId ||
        saved.session.status === "running" || saved.session.status === "starting" ||
        saved.threadPath !== summary.threadPath || Math.max(saved.revision, Number(progress?.revision ?? 0)) !== summary.revision ||
        ((tab || control.session !== undefined) && control.session !== session)) return
      const original = reviewedBindings(control, summary, records, tab, split, Boolean(forkParent))
      if (!original || (baseSource && (baseSource.path !== original.path || baseSource.nativeId !== original.nativeId ||
        baseSource.harness !== original.provider))) return
      const header = storedBaseHeader(database, true)
      const base = header?.bytes != null && header.bytes > "null".length ? { harness: header.harness, native: header.nativeId, path: header.path } : undefined
      if (forkParent && !base) return
      if (base && (!baseSource || base.path !== original.path || base.native !== original.nativeId || base.harness !== original.provider)) return
      return createHash("sha256").update(text).update(JSON.stringify(base ?? null)).digest("hex")
    } finally {
      database.close()
    }
  } catch {
    return
  }
}

/** What a journal's metadata row says about the conversation, without its content. */
function journalSummary(metadata: string) {
  const { session, revision, threadPath, createdAt, control } =
    MetadataSchema.parse(JSON.parse(metadata))
  const { path, pin } = bindingMetadata({ session, control })
  return {
    session: path ? { ...session, nativePath: path } : session,
    pin,
    revision,
    threadPath,
    createdAt,
    ancestry: control?.ancestry
      ? { parentId: control.ancestry.parentId, placement: control.ancestry.placement, point: control.ancestry.point, firstRequest: control.ancestry.firstRequest, ...control.ancestry.move && { move: true as const } }
      : undefined,
    threadSession: control?.session,
    hasSessionQuestions: Boolean(control?.questions?.length),
    ...askedListing(control?.asks),
    ...compactionPending(control?.compactionRecovery) && { hasCompactionRecovery: true },
    nativeBindings: control?.bindings ?? [{ provider: session.harness, nativeId: session.nativeId }],
    nativePaths: control?.bindings.flatMap((binding) =>
      binding.path ? [binding.path] : []
    ),
    nativeIds: control?.bindings.flatMap((binding) =>
      binding.nativeId ? [{ provider: binding.provider, nativeId: binding.nativeId }] : []
    ),
    steeredAt: personPromptedAt(undefined, control?.actions),
    transferWakeAt: transferDue(control),
  }
}

/**
 * A commit the journal couldn't make: the conversation isn't saved (`storageFailed`). Anything else that goes wrong
 * taking in what a provider said is not this, and doesn't stop its turn.
 */
export class JournalWriteError extends HostFailureError {
  constructor(cause: unknown) {
    super("unknown", errorMessage({ error: cause }), { cause })
    this.name = "JournalWriteError"
  }
}

/**
 * What a journal's log is cut back to as it starts over after a checkpoint. SQLite reuses the file at the size it
 * reached, so without this a log that once passed `CHECKPOINT_WAL_LIMIT` reads as past it for good, and its
 * checkpoints stay on the host's thread. Above what a log reaches between two checkpoints, so a usual one is never
 * cut and grown again.
 */
const WAL_KEPT_BYTES = 2 * 1024 * 1024
/** Two commits this close together are a journal at rest that commits often; this long without one, it's quiet. */
const OFTEN_MS = 2_000
const QUIET_MS = 5_000
const AutoCheckpointSchema = z.lazy(() => z.object({ wal_autocheckpoint: z.number().int().nonnegative() }))
/** `PRAGMA wal_checkpoint(NOOP)`: the pages in the WAL and those of them already in the database file. */
const WalCountersSchema = z.lazy(() => z.object({ log: z.number().int(), checkpointed: z.number().int() }))
/** How many passes a journal at rest waits for the primer to checkpoint its WAL before it closes anyway (`sleep`). */
const SLEEP_ASKS = 3

/**
 * Each commit's milliseconds by part, for a bench that asks what a commit waits on (`bench:host-load --record`): taking
 * the write lock, the rows, and the commit itself, and whether a worker checkpoints this journal (`background`) or the
 * commit does. Nothing is timed while nobody listens.
 */
export const journalCommits = topic<{ conversation: string; running: boolean; beginMs: number; rowsMs: number; commitMs: number; background: boolean }>("mako:journal-commit")

/**
 * One independent journal per conversation. Only changed blocks and requests
 * are written.
 *
 * WAL with `synchronous=NORMAL`: a commit appends to the WAL without an
 * fsync, and the WAL is synced at each checkpoint. The one exception is the
 * first frame into a WAL with none (a journal its last host closed), whose
 * header SQLite syncs, folder and all: a restart's read-in has `WalPrimer`
 * write it off the host's thread first. A committed transaction
 * survives a host crash or kill either way — SQLite's durability against the
 * application dying does not depend on this pragma — and only a power loss
 * or kernel panic in the same instant can lose the last few commits, and the
 * provider's own store still holds those turns. Under `FULL`
 * every streamed flush fsynced the WAL on the host's main thread, several
 * times a second per running conversation.
 */
export class LiveJournal implements Sleeper {
  /**
   * The journal's own connection, read through `db`; closed while the conversation is at rest and unused
   * (`sleep`), and opened again by the next read or write.
   */
  private connection: DatabaseSync | undefined
  /** When the connection was last asked for (`db`), by `performance.now()`. */
  private usedAt = performance.now()
  /** What closes the connection once unused (`sleepWith`); without one it stays open until the journal closes. */
  private dormancy?: JournalDormancy
  /** Times `sleep` asked the primer to checkpoint the WAL before closing (`SLEEP_ASKS`), and the one it waits on. */
  private sleepAsks = 0
  private walSettling?: Promise<boolean>
  /** The primer taking hold of the file for the close (`holdForClose`), and what lets go of it once it holds it. */
  private closeHolding?: Promise<void>
  private closeHeld?: () => Promise<void>
  /** The connection is closed for good (`close`, `discard`): nothing opens it again. */
  private sealed = false
  /** Whether its last commit was of a running turn: its connection stays open through the turn, however quiet. */
  private running = false
  /**
   * A running turn's streamed rows go to a writer thread (`writeWith`) through these, opened at its first streamed flush
   * and let go at rest, and what they have queued since this connection last wrote. Opened for every conversation in
   * memory, the writer held a connection to each of a few hundred journals that hadn't streamed since they were read.
   */
  private writer?: JournalWriter
  private writes?: JournalWrites
  private queued?: { from: number; blocks: Entry[]; revision: number }
  private activityReady: boolean
  private moved: number
  /**
   * The time the activity row holds. A streamed commit writes it only in a new second, which is all its readers
   * (`journalActivity`) go by: about 20 flushes a second otherwise each write that row's page again for nothing. A
   * host commit writes it exact.
   */
  private movedKept = 0
  /** The revision last handed to the writer, which a later activity row alone is written at. */
  private handed?: number
  /** The latest work known to this open journal, including output handed to the writer. No database access. */
  get lastMoved(): number {
    return this.moved
  }
  /** Whether a streamed commit hands `moved` to the writer now: when it is in another second than the row holds. */
  private streamMoved(): boolean {
    if (Math.floor(this.moved / 1000) === Math.floor(this.movedKept / 1000)) return false
    this.movedKept = this.moved
    return true
  }
  private settling = false
  /** Whether the turn index holds every block (`turnIndexed`): then each commit says so again at its revision. */
  private indexed = false
  /** Whether the reply index holds every block (`repliesIndexed`): then each commit says so again at its revision. */
  private repliesIndexed = false
  /** Log events `streamed` found while it looked whether a flush could go to the writer: the commit that follows writes them. */
  private carried?: readonly MakoLogEvent[]
  private readonly path: string
  private readonly appends = new Map<number, number>()
  private rangeWrite?: StatementSync
  /** Mako's log folded, once read; a failed commit drops it so the next reads it again. */
  private log?: MakoLogState
  /** Journals written before `options` had its own row keep it in metadata until their next commit. */
  private optionsStored = false
  /** Whether the requests' order is kept in `request_order`: once one moved from where it came, the rows' order no longer says it. */
  private ordered = false
  /** The stored base counts messages (`readBase`): the next commit writes it and the metadata again. */
  private messageBase = false
  /**
   * What each `base_entries` row holds, by identity; a hole is a row this
   * journal hasn't written or read. The host keeps an entry's object from
   * one reading of its history to the next while it says the same
   * (`sharedEntries`), so a commit writes only the rows whose entry changed:
   * a history of 150MB gains a turn for the cost of that turn. The rows
   * stay while the base row names none of them (`storedBase` keeps no copy,
   * or an earlier build kept it whole), so a turn that makes the journal
   * keep its copy again writes none of them.
   */
  private baseRows: (Entry | undefined)[] = []
  /** Whether rows past `baseRows` may be on disk: none are once a commit has cut them. */
  private baseRowsCut = false
  /** The base `stageBase` is writing into rows a slice at a time, while the base row names none. */
  private staging?: { base: ThreadPage; at: number; waiting: (() => void)[] }
  /** The base whose entries the rows last held whole, so a flush of the same base looks no further. */
  private stagedBase?: ThreadPage
  /** The pages a commit checkpoints the journal at when it isn't writing rows ahead (`STAGE_CHECKPOINT_PAGES`). */
  private checkpointPages?: number
  private checkpoints?: WalCheckpoint
  /** Where a running turn's checkpoints go (`checkpointWhile`), and a place on the worker this journal is still leaving. */
  private primer?: WalPrimer
  /** When this journal last committed, and the timer that lets a journal at rest go from the worker once it's quiet. */
  private committedAt?: number
  private quiet?: ReturnType<typeof setTimeout>
  private readonly statements = new Map<string, StatementSync>()
  private left?: Promise<void>
  private foregroundPages = 1_000
  private checkpointPolicyDirty = false
  /** Whether the base row names the rows; unknown until the journal is read or writes it. */
  private rowsNamed?: boolean
  private closed = false
  /** The entries this journal's rows hold that the host reads back instead of holding (`paged-entries.ts`). */
  private readonly pager: EntryPager
  /** A closed journal waiting for its paged entries to go before it tidies its file (`close`). */
  private closing?: Promise<void>
  /** `keepFile`: the tidying `closing` waits to do is no longer this journal's. */
  private untidy = false
  /** Resolves `closedAndReleased` once this journal closed and its close settled. */
  private onClosed?: () => void
  private readonly releaseKey: string
  /** This opening of the journal, one of its own (`writeStamp`): another opening of the same file never shares it. */
  private readonly opening = randomUUID()
  /** Writes this journal has begun on its file: its commits, streamed ones too, and every other write. */
  private writesBegun = 0
  // Only the exact committed snapshot can attest to a sweep. A weak key
  // lets a batch of commits drop each snapshot even within the same turn.
  private readonly committedViews = new WeakMap<LiveSnapshot, number>()

  holdsCommit(snapshot: LiveSnapshot): boolean {
    return !this.closed && this.committedViews.get(snapshot) === this.writesBegun
  }

  /** The journal's database file. */
  get file(): string {
    return this.path
  }

  /**
   * What this journal has written while open, as a stamp that changes with each write it makes. Its files' times and
   * sizes change besides, with nothing written: a checkpoint moves its log into the database file, on the worker after
   * a commit and again as it lets go of its place there, seconds after the write it follows.
   */
  writeStamp(): string {
    return `${this.opening}:${this.writesBegun}`
  }

  constructor(root: string, id: string) {
    UuidSchema.parse(id)
    mkdirSync(root, { recursive: true })
    this.path = join(root, `${id}.sqlite`)
    this.releaseKey = join(realpathSync(root), `${id}.sqlite`)
    journalOpened.publish(this.releaseKey)
    // A different LiveRecords owner, or an independent opener, takes the same file too. Even a failed open keeps
    // its data: an old close must not tidy a file another owner may already have begun opening.
    const connection = this.connection = new DatabaseSync(this.path)
    try {
      // The checkpoint owner's final close may still hold the WAL lock. Install the existing wait before opening it.
      this.db
        // The tables in one transaction: each statement by itself is a commit of its own, thirteen writes of a new
        // journal's file where one does, and thirty Fins started together waited on them 40 to 85 ms each. For a
        // journal that has them the transaction writes nothing and takes no lock.
        .exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=${WAL_KEPT_BYTES};
      BEGIN;
      CREATE TABLE IF NOT EXISTS metadata (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS options (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS progress (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS base (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS base_entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS blocks (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS request_order (id INTEGER PRIMARY KEY, keys TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompted (id INTEGER PRIMARY KEY, at INTEGER, requests INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS harness_turns (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      ${BLOCK_APPENDS_TABLE};
      ${TURN_INDEX_TABLE};
      ${REPLY_INDEX_TABLE};
      ${MAKO_LOG_TABLE};
      ${BASE_HEADER_TABLES}
      COMMIT`)
      backfillBaseHeader(connection)
      const activity = journalActivity(connection)
      this.moved = this.movedKept = activity.at
      this.activityReady = activity.ready
      this.indexed = turnIndexed(connection)
      this.repliesIndexed = repliesIndexed(connection)
      for (const value of this.db
        .prepare(
          "SELECT block_id, count(*) AS count FROM block_appends GROUP BY block_id"
        )
        .all()) {
        const row = AppendCountSchema.parse(value)
        this.appends.set(row.block_id, row.count)
      }
      this.optionsStored = Boolean(this.db.prepare("SELECT 1 FROM options WHERE id=1").get())
      this.ordered = Boolean(this.db.prepare("SELECT 1 FROM request_order WHERE id=1").get())
      // Every commit writes the metadata and the base row together: a journal without the one has neither.
      if (!this.db.prepare("SELECT 1 FROM metadata WHERE id=1").get()) this.rowsNamed = false
    } catch (error) {
      connection.close()
      throw error
    }
    this.pager = new EntryPager(journalRows(() => this.db, () => this.appends))
  }

  /** Closes the connection once the conversation is at rest and unused for a while (`JournalDormancy`). */
  sleepWith(dormancy: JournalDormancy): void {
    if (this.sealed) return
    this.dormancy = dormancy
    if (this.connection) dormancy.woke(this)
  }

  /**
   * Closes the connection if nothing has asked for it for `idleMs` and nothing is under way on it: no transaction, no
   * writes with the writer, no place on the checkpoint worker, no rows being written ahead. With its connection go its
   * descriptors (the database file, once more for each kind of connection another thread closed on it meanwhile, the
   * WAL and its shared memory) and SQLite's memory for it. Closing the last connection checkpoints the WAL on this
   * thread, so a WAL ahead of its checkpoint is checkpointed on the primer's thread first and this closes at the next
   * pass.
   */
  sleep(now: number, idleMs: number): "slept" | "awake" | "gone" {
    const connection = this.connection
    if (this.sealed || !connection) return "gone"
    if (now - this.usedAt < idleMs || this.walSettling) return "awake"
    if (this.running || this.writes || this.queued || this.settling || this.checkpoints || this.staging || this.checkpointPages !== undefined || this.checkpointPolicyDirty || connection.isTransaction) return "awake"
    try {
      if (this.primer && this.sleepAsks < SLEEP_ASKS && checkpointCountersAvailable()) {
        const { log, checkpointed } = WalCountersSchema.parse(connection.prepare("PRAGMA wal_checkpoint(NOOP)").get())
        if (log > checkpointed) {
          const asked = this.primer.checkpoint(this.path)
          if (asked) {
            this.sleepAsks += 1
            const settling = this.walSettling = asked.finally(() => { if (this.walSettling === settling) this.walSettling = undefined })
          }
          return "awake"
        }
      }
      this.statements.clear()
      this.rangeWrite = undefined
      connection.close()
    } catch (error) {
      hostWarn("journal", "a journal at rest couldn't close its connection", { path: this.path, error: errorMessage({ error }) })
      return "awake"
    }
    this.connection = undefined
    this.sleepAsks = 0
    return "slept"
  }

  /** The connection, opened again if it was closed at rest (`sleep`). */
  private open(): DatabaseSync {
    if (this.connection) return this.connection
    if (this.sealed) throw new Error("The journal is closed")
    const connection = new DatabaseSync(this.path)
    try {
      connection.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=${WAL_KEPT_BYTES}`)
    } catch (error) {
      connection.close()
      throw error
    }
    this.connection = connection
    this.dormancy?.woke(this)
    return connection
  }

  /**
   * The journal's own connection, once what its writer still holds is written (`settleWrites`): every read of its rows
   * and every write made here comes through this, so neither goes ahead of a streamed row given before it.
   */
  private get db(): DatabaseSync {
    if (this.writes) this.settleWrites()
    this.usedAt = performance.now()
    return this.open()
  }

  /**
   * Live resident only: a running turn's streamed flushes are written by `writer`, off this thread (`streamed`).
   * Everything else this journal writes, it writes itself as before.
   */
  writeWith(writer: JournalWriter): void {
    if (this.closed) return
    this.writer = writer
  }

  /** A separate read-only connection must not outrun this journal's writer.
   * This only waits. The reader still has to verify the actual revision. */
  waitForWrites(): Promise<void> | undefined {
    return this.writes?.pending() ? this.writes.throughCurrent() : undefined
  }

  /**
   * Waits for the writer to have written what it was given. A write that failed there is made good here, at once: each
   * block the writer was given since this connection last wrote is written whole from what memory holds, so the rows
   * say what a commit of the same flushes would have, and the writer is let go of. Failing that too, the journal
   * couldn't be written, as any commit that can't be (`JournalWriteError`).
   */
  private settleWrites(): void {
    const writes = this.writes
    if (!writes || this.settling) return
    if (!writes.pending() && !this.queued) return
    this.settling = true
    try {
      const failure = writes.settle()
      const queued = this.queued
      this.queued = undefined
      if (failure === undefined) return
      this.writes = undefined
      writes.close()
      hostWarn("journal", "a journal's writer couldn't write its streamed rows; the journal writes them itself", { path: this.path, error: failure })
      if (!queued) return
      const db = this.open()
      try {
        db.exec("BEGIN IMMEDIATE")
        db.prepare("INSERT OR REPLACE INTO progress VALUES (1, ?)").run(queued.revision)
        if (this.indexed) db.prepare(TURN_INDEX_THROUGH).run(queued.revision)
        if (this.repliesIndexed) db.prepare(REPLY_INDEX_THROUGH).run(queued.revision)
        // The writer's own activity rows can be lost with it: write the time exact.
        db.prepare(STREAM_ACTIVITY).run(this.moved)
        this.movedKept = this.moved
        const upsert = db.prepare("INSERT OR REPLACE INTO blocks VALUES (?, ?)")
        const clear = db.prepare("DELETE FROM block_appends WHERE block_id=?")
        for (let index = queued.from; index < queued.blocks.length; index += 1) {
          upsert.run(index, JSON.stringify(queued.blocks[index]))
          clear.run(index)
          this.appends.delete(index)
          const turn = turnRowOf(queued.blocks[index])
          if (turn) db.prepare(TURN_INDEX_PUT).run(index, ...turn)
          else db.prepare(TURN_INDEX_DROP).run(index)
          const reply = replyRowOf(queued.blocks[index])
          if (reply) db.prepare(REPLY_INDEX_PUT).run(index, ...reply)
          else db.prepare(REPLY_INDEX_DROP).run(index)
        }
        db.exec("COMMIT")
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK")
        throw new JournalWriteError(error)
      }
    } finally {
      this.settling = false
    }
  }

  /**
   * Hands a flush to the writer when a turn streams new or growing blocks, its activity time and revision.
   * Anything else in it (a request, the session's state, the base, the controls, Mako's log) is this connection's to
   * commit, and so is every flush of a turn that isn't running that changes anything the journal keeps, so what a
   * window or a harness is told happened is committed before either hears it, as it always was. A flush that changes
   * nothing kept (a roster of Fins moving) has only its revision to write, and that goes to the writer too: a host
   * killed then reads the revision a few such flushes back, and the roster again from its Fins, as every start does. What streams rides behind by what the writer hasn't written
   * yet: one transaction under way and one waiting, whatever the disk does.
   */
  private streamed(next: LiveSnapshot, previous: LiveSnapshot | undefined, grown: ReadonlyMap<number, ToolGrowth> | undefined): boolean {
    if (!this.activityReady || (!this.writes && !this.writer) || !previous || this.closed || this.settling) return false
    // The writer closed every journal's writes as the host stops (`JournalWriter.closeAll`): this one writes its own.
    if (this.writes?.closed()) {
      this.settleWrites()
      this.writes = undefined
      this.writer = undefined
      return false
    }
    // Of a turn that isn't running, only a flush that changes nothing the journal keeps: its Fins' roster moved (an
    // Apex's, at each step of each Fin), which is never saved, so all there is to write is the revision.
    const running = next.session.status === "running" && previous.session.status === "running"
    if (!running && (next.session.status !== previous.session.status || next.blocks !== previous.blocks)) return false
    if (!this.optionsStored || this.messageBase || next.session.configOptions !== previous.session.configOptions) return false
    if (next.requests !== previous.requests || next.harnessTurns !== previous.harnessTurns || next.blocks.length < previous.blocks.length) return false
    if ((!this.rowsNamed && next.base) || this.staging || storedBase(next) !== storedBase(previous) || metadataChanged(previous, next)) return false
    if (this.checkpointPolicyDirty) return false
    const events = this.logState().advance(makoFacts(next))
    if (events.length) {
      this.carried = [...(this.carried ?? []), ...events]
      return false
    }
    const writes = this.writes ?? (this.writes = this.writer?.open(this.path, WAL_KEPT_BYTES))
    // A writer still starting opens nothing yet, and this journal writes its own until it runs; one stopped, lost or
    // closing for the host's stop opens nothing more.
    if (!writes) {
      if (this.writer?.gone()) this.writer = undefined
      return false
    }
    const { blocks } = next
    const ops: JournalWriteOp[] = []
    const counts = new Map<number, number>()
    const from = changedEntryStart(previous.blocks, blocks)
    for (let index = from; index < blocks.length; index++) {
      const block = blocks[index]
      const before = previous.blocks[index]
      if (block === before) continue
      const count = this.appends.get(index) ?? 0
      const delta = count < 128 ? appendValue(before, block, grown?.get(index)) : undefined
      if (delta !== undefined) {
        this.pager.detach("blocks", index)
        ops.push(["append", index, count, delta.value, delta.patch])
        counts.set(index, count + 1)
      } else {
        this.pager.detach("blocks", index, block)
        ops.push(["block", index, JSON.stringify(block), turnRowOf(block), replyRowOf(block)])
        counts.set(index, 0)
      }
    }
    for (const [index, count] of counts) {
      if (count) this.appends.set(index, count)
      else this.appends.delete(index)
    }
    this.queued = { from: Math.min(this.queued?.from ?? from, from), blocks, revision: next.revision }
    if (next.activityAt !== undefined && next.activityAt > this.moved) {
      this.moved = next.activityAt
      if (this.streamMoved()) ops.push(["activity", this.moved])
    }
    writes.write(next.revision, ops, { turns: this.indexed, replies: this.repliesIndexed })
    this.handed = next.revision
    return true
  }

  /**
   * What the writer holds is written, and its connection let go of without waiting on this thread: the close is
   * awaited with the worker's checkpoints (`leftWorker`) before anything tidies the file.
   */
  private leaveWriter(): void {
    try {
      // Closing, the row takes the exact time the streamed flushes held back within their second.
      if (this.writes && this.handed !== undefined && this.moved !== this.movedKept) {
        this.writes.write(this.handed, [["activity", this.moved]], { turns: this.indexed, replies: this.repliesIndexed })
        this.movedKept = this.moved
      }
      this.settleWrites()
    } finally {
      this.writer = undefined
      this.releaseWrites(true)
    }
  }

  /**
   * The writer's connection let go of; one opens again at the next streamed flush. At rest only once nothing of it is
   * pending; closing, whatever it still holds is written before it closes, in order.
   */
  private releaseWrites(closing = false): void {
    const writes = this.writes
    if (!writes || (!closing && (writes.pending() || this.queued))) return
    this.writes = undefined
    const left = Promise.all([this.left, writes.release()]).then(() => {})
    this.left = left
    void left.then(() => { if (this.left === left) this.left = undefined })
  }

  /** Live resident only: listings and independent read connections retain their original policy. */
  checkpointWith(primer: WalPrimer): void {
    if (!this.closed) this.primer = primer
  }

  /**
   * Gives back the pages its connection read: SQLite keeps up to 2 MB of them for each connection until it closes,
   * and a few hundred conversations in memory, each read in once and at rest since, held 240 MB of them. A journal
   * at work keeps its pages; one read in, or gone quiet, reads the few its next commit touches from the disk's cache.
   */
  rest(): void {
    if (this.closed) return
    this.releaseWrites()
    const connection = this.connection
    if (!connection || connection.isTransaction) return
    try {
      connection.exec("PRAGMA shrink_memory")
    } catch { /* The pages stay until it closes. */ }
  }

  /**
   * The worker checkpoints this journal while it commits (a turn running, or commits coming often), and no longer. A resident took its place on the worker
   * as it was read in and kept it at rest: with a few hundred conversations in memory the worker's places went to
   * the first ones read, and the ones at work checkpointed inside their own commits, 96% of the commits of 30 Fins.
   */
  private checkpointWhile(running: boolean): void {
    if (this.closed) return
    this.running = running
    // A journal at rest that still commits often (an Apex's, which takes its Fins' roster as they work) keeps a place
    // too, until it has been quiet a while: its commits were the slowest left once the running ones had theirs.
    const now = performance.now()
    const often = !running && this.committedAt !== undefined && now - this.committedAt < OFTEN_MS
    this.committedAt = now
    clearTimeout(this.quiet)
    this.quiet = undefined
    if (running || often) {
      if (!this.checkpoints && this.primer) this.lease(this.primer)
      if (!running && this.checkpoints) {
        this.quiet = setTimeout(() => {
          this.leaveWorker()
          this.rest()
        }, QUIET_MS)
        this.quiet.unref()
      }
      return
    }
    this.leaveWorker()
    this.rest()
  }

  /**
   * Before `close`: the primer holds this journal's file on its worker, so the connection closed here isn't the last.
   * Closing the last connection to a WAL database checkpoints its log and removes its files on the thread that closes
   * it, a few milliseconds a journal on a busy disk; the worker's connection closes after this one (`leftWorker`) and
   * does that there. Undefined when there's nothing to hold for: no connection open (one at rest closed it), a turn's
   * place on the worker (whose connection already closes after this one), or no primer. `releaseHold` lets go of a
   * hold no close followed.
   */
  holdForClose(): Promise<void> | undefined {
    const primer = this.primer
    if (this.closed || !this.connection || this.checkpoints || !primer || this.closeHolding || this.closeHeld) return undefined
    const holding = primer.hold(this.path).then((release) => {
      const wanted = this.closeHolding === holding && !this.closed
      if (this.closeHolding === holding) this.closeHolding = undefined
      // Let go of, or closed meanwhile with nothing held to close after it: the worker lets go of the file at once.
      if (wanted) this.closeHeld = release
      else if (release) void release()
    })
    this.closeHolding = holding
    return holding
  }

  /** Lets go of a hold for a close (`holdForClose`) that didn't follow: closed, the close let go of it. */
  releaseHold(): void {
    if (this.closed) return
    this.closeHolding = undefined
    const held = this.closeHeld
    this.closeHeld = undefined
    if (held) void held()
  }

  /** Lets go of its place on the worker, which checkpoints what it left as it closes its connection. */
  private leaveWorker(): void {
    if (this.closed) return
    const held = this.checkpoints
    if (!held) return
    this.checkpoints = undefined
    const closed = held.close()
    const left = Promise.all([this.left, closed]).then(() => {})
    this.left = left
    void left.then(() => { if (this.left === left) this.left = undefined })
  }

  private lease(primer: WalPrimer): void {
    if (this.checkpointPolicyDirty) return
    // With no place free on the worker this answers nothing, and the next commit of the turn asks again.
    const held = primer.watch(this.path, () => {
      if (this.closed) return
      this.checkpointPolicyDirty = true
      try { this.checkpointPolicy() }
      catch (error) { hostWarn("journal", "foreground checkpoint policy will be retried before the next write", { error: errorMessage({ error }) }) }
    })
    if (!held) return
    this.foregroundPages = AutoCheckpointSchema.parse(this.db.prepare("PRAGMA wal_autocheckpoint").get()).wal_autocheckpoint
    this.checkpoints = held
    held.pages(this.foregroundPages)
  }

  /** A statement every commit runs, prepared once for this connection: prepared at each commit, four of them were a fifth of a streamed commit. */
  private kept(sql: string): StatementSync {
    let statement = this.statements.get(sql)
    if (!statement) this.statements.set(sql, statement = this.db.prepare(sql))
    return statement
  }

  private checkpointPolicy(): void {
    this.db.exec(`PRAGMA wal_autocheckpoint=${this.checkpoints?.active() ? 0 : this.foregroundPages}`)
    this.checkpointPolicyDirty = false
  }

  private beforeWrite(): void {
    this.writesBegun += 1
    // A failed policy restoration must stop the next write, never leave a dead worker owning an unbounded WAL.
    if (this.checkpointPolicyDirty) this.checkpointPolicy()
  }

  /**
   * Pages `blocks[from, to)` in place, as far as `until` (a `performance.now()`
   * deadline) lets it: each block's content is read back from its row from
   * then on. The caller holds that the rows hold these blocks as they are:
   * this journal's last commit wrote them. Report both progress and actual
   * replacements. A sweep can visit short entries without changing any.
   */
  pageBlocks(blocks: Entry[], from: number, to: number, until: number, inlineChars?: number) {
    let changed = false
    let exact = true
    let at = from
    for (; at < to && performance.now() < until; at++) {
      const entry = blocks[at]
      const paged = this.pager.page(entry, "blocks", at, inlineChars)
      if (paged !== entry) {
        // A plain row was written from this entry as JSON. Never infer
        // equivalence from a pending write or an append reconstruction.
        if (this.appends.has(at) || (this.queued && at >= this.queued.from)) exact = false
        blocks[at] = paged
        changed = true
      }
    }
    return { at, changed, exact }
  }

  /**
   * Pages the entries of `entries[from, to)` whose row holds them, in place,
   * as `pageBlocks` does. Until a turn needs a copy, the sweep can page
   * long fields of a restored history without growing the journal.
   */
  pageBase(entries: Entry[], from: number, to: number, until: number, inlineChars?: number) {
    let changed = false
    let exact = true
    let at = from
    for (; at < to && performance.now() < until; at++) {
      const entry = entries[at]
      if (this.closed) break
      const held = this.baseRows[at] === entry
      if (!held && (this.rowsNamed !== false || this.staging || this.baseRowsCut || this.baseRows.length)) continue
      // Its row holds the record's inline copy of an image it holds as a file (`recordCopy`): read back, it would be that.
      if (held && holdsRetainedFile(entry)) continue
      const paged = this.pager.page(entry, held ? "base" : "temporary", at, inlineChars)
      if (paged !== entry) {
        // Only a row bound by entry identity can certify a prior copy.
        // A temporary spill still reclaims memory without giving evidence.
        if (!held) exact = false
        entries[at] = paged
        if (held) this.baseRows[at] = paged
        changed = true
      }
    }
    return { at, changed, exact }
  }

  /**
   * Pages the requests of `requests[from, to)` that `pages` names in place, as `pageBlocks`
   * does, each read back from its row in `requests`: the caller holds that
   * this journal's last commit wrote them as they are. The Mako log's state
   * holds the paged ones from then on, so the warm ones can go.
   */
  pageRequests(requests: LiveRequest[], from: number, to: number, until: number, pages: (request: LiveRequest) => boolean, inlineChars?: number) {
    let changed = false
    let at = from
    for (; at < to && performance.now() < until; at++) {
      const request = requests[at]
      if (!pages(request)) continue
      const paged = this.pager.pageRequest(request, inlineChars)
      if (paged === request) continue
      requests[at] = paged
      this.log?.replaced("request", request, paged)
      changed = true
    }
    return { at, changed }
  }

  /** Lets go of the rows its paged entries read back since the sweep last asked (`EntryPager.forgetReads`). */
  forgetReads(): void {
    this.pager.forgetReads()
  }

  /** How many entries this journal paged are still in memory somewhere: what a closed journal waits on before its rows written ahead go. */
  pagedCount(): number {
    return this.pager.pagedCount()
  }

  /**
   * The metadata row with the session's model options put back. They change
   * far less often than the session (Devin offers 721 model choices, 113KB),
   * so they have their own row instead of riding along with every status.
   */
  private metadata(): string | null {
    return metadataRow(this.db)
  }

  summary() {
    const metadata = this.metadata()
    if (!metadata) return null
    const { steeredAt, transferWakeAt, ...summary } = journalSummary(metadata)
    const wakeAt = sooner(this.wakeAt(), transferWakeAt)
    const promptedAt = laterPrompt(this.requestedAt(), steeredAt)
    const unsettled = this.unsettled()
    const { cut, tookWorkAt } = this.newest()
    const hasSignInHold = this.db.prepare(`SELECT 1 FROM requests WHERE value LIKE '%"signIn":%' AND json_extract(value, '$.signIn') IS NOT NULL AND json_extract(value, '$.status') != 'canceled' LIMIT 1`).get() !== undefined
    const folderHold = HeldFolderRowSchema.parse(this.db.prepare(`SELECT json_extract(value, '$.folder.path') AS path FROM requests WHERE value LIKE '%"folder":%' AND json_extract(value, '$.folder.path') IS NOT NULL AND json_extract(value, '$.status') = 'held' LIMIT 1`).get())?.path
    return { ...summary, lastMoved: this.moved, revision: Math.max(summary.revision, this.revision()), ...wakeAt !== undefined && { wakeAt }, ...promptedAt !== undefined && { promptedAt }, ...unsettled && { unsettled }, ...cut && { cut }, ...tookWorkAt !== undefined && { tookWorkAt }, ...hasSignInHold && { hasSignInHold: true }, ...folderHold !== undefined && { folderHold } }
  }

  /**
   * What a starting host asks of the newest requests here, learned without reading the journal in: whether the last that
   * ran was cut short (`cutLast`), what it watches a Fin for, and when work was last taken up (`workTakenAt`), which a
   * Fin's report is read against. They're read newest first, in the queue's order where the journal keeps one, and only
   * these facts of each, until both are known.
   */
  private newest() {
    const facts = this.db.prepare(`SELECT ${NEWEST_FACTS} FROM requests WHERE id = ?`)
    const newest: (CutFacts & WorkFacts)[] = []
    let ran = false
    let worked = false
    const enough = (read: NewestRow | undefined) => {
      if (!read) return false
      const request = { status: read.status, ...read.reason && { interruption: { reason: read.reason } }, createdAt: read.created ?? undefined, dispatchedAt: read.dispatched ?? undefined, notification: Boolean(read.aside) }
      newest.unshift(request)
      ran ||= read.status !== "queued" && read.status !== "held" && read.status !== "canceled"
      worked ||= workTakenAt([request]) !== undefined
      return ran && worked
    }
    const order = this.ordered ? this.db.prepare("SELECT keys FROM request_order WHERE id=1").get() : undefined
    const keys = order ? KeyListSchema.safeParse(JSON.parse(RowKeysSchema.parse(order).keys)).data : undefined
    if (keys) {
      for (let index = keys.length - 1; index >= 0; index--) if (enough(NewestRowSchema.safeParse(facts.get(keys[index])).data)) break
    } else {
      for (const row of this.db.prepare(`SELECT ${NEWEST_FACTS} FROM requests ORDER BY rowid DESC`).iterate()) if (enough(NewestRowSchema.safeParse(row).data)) break
    }
    const tookWorkAt = workTakenAt(newest)
    return { ...cutLast(newest) && { cut: true as const }, ...tookWorkAt !== undefined && { tookWorkAt } }
  }

  /** Whether a message here was waiting, paused or running as the journal was last written; only rows that name such a status are parsed. */
  private unsettled(): true | undefined {
    const rows = this.db.prepare(`SELECT value FROM requests WHERE value LIKE '%"status":"queued"%' OR value LIKE '%"status":"held"%' OR value LIKE '%"status":"dispatching"%'`).all()
    for (const row of rows) {
      const status = StoredRequestSchema.safeParse(JSON.parse(RowSchema.parse(row).value)).data?.status
      if (status === "queued" || status === "held" || status === "dispatching") return true
    }
    return undefined
  }

  /**
   * When the person last sent a request here (`personPromptedAt`), as each commit that writes the requests keeps it, so
   * a startup that lists every journal reads one row of each. The row names how many requests it was read from: a
   * journal from before it was kept, or one an older build added requests to since, reads its requests once again, and
   * keeps the answer.
   */
  private requestedAt(): number | undefined {
    const kept = PromptedRowSchema.safeParse(this.db.prepare("SELECT at, requests FROM prompted WHERE id=1").get())
    const { count } = CountSchema.parse(this.db.prepare("SELECT count(*) AS count FROM requests").get())
    if (kept.success && kept.data.requests === count) return kept.data.at ?? undefined
    const at = personPromptedAt(this.requestTimes())
    this.db.prepare("INSERT OR REPLACE INTO prompted VALUES (1, ?, ?)").run(at ?? null, count)
    return at
  }

  /** Who sent each request and when it was admitted, read without parsing a request's text. */
  private requestTimes(): PromptedRequest[] {
    return this.db
      .prepare("SELECT json_extract(value, '$.createdAt') AS at, json_extract(value, '$.actor.kind') AS kind FROM requests")
      .all()
      .flatMap((row) => {
        const parsed = RequestTimeSchema.safeParse(row)
        if (!parsed.success || parsed.data.at === null) return []
        const { at, kind } = parsed.data
        return [kind === null ? { createdAt: at } : { createdAt: at, actor: { kind } }]
      })
  }

  /** The soonest a held request here sends itself (`LiveRequest.wake`, `LiveRequest.retry`); only rows that name one are parsed. */
  private wakeAt(): number | undefined {
    let soonest: number | undefined
    for (const row of this.db.prepare("SELECT value FROM requests WHERE value LIKE '%\"wake\"%' OR value LIKE '%\"retry\"%'").all()) {
      const request = StoredRequestSchema.safeParse(JSON.parse(RowSchema.parse(row).value)).data
      const hold = request && holdOf(request)
      const at = hold && holdDue(hold)
      if (at !== undefined && (soonest === undefined || at < soonest)) soonest = at
    }
    return soonest
  }

  /** The revision of the last commit; the metadata row keeps the one it was last written at. */
  private revision(): number {
    return ProgressSchema.safeParse(this.db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision ?? 0
  }

  read(): LiveSnapshot | null {
    return atOnce(this.reading())
  }

  /**
   * `read` a slice at a time (`inSlices`), for a conversation opened while
   * the host goes on: a journal of 150MB read at once held the loop for a
   * third of a second. Nothing else may use this journal until it resolves.
   */
  readSliced(stopping?: () => boolean, reader?: JournalReader): Promise<LiveSnapshot | null> {
    if (!reader) return inSlices(this.reading(), undefined, stopping)
    // Its rows are read and parsed on a reader, off the loop; the snapshot is made here, a slice at a time. Nothing
    // writes the file meanwhile: nothing else may use this journal until this resolves, and this host is its writer.
    // A stop ends the wait at once, as it ends a read on the loop at its next step; the reader's rows go unused.
    let watching: ReturnType<typeof setInterval> | undefined
    const stopped = new Promise<never>((_, reject) => {
      if (!stopping) return
      watching = setInterval(() => { if (stopping()) reject(new StepsStopped()) }, STOP_LOOK_MS)
      watching.unref?.()
    })
    stopped.catch(() => undefined)
    return Promise.race([reader(this.path, !this.log), stopped]).finally(() => clearInterval(watching)).then(
      (rows) => inSlices(this.fromRows(rows), undefined, stopping),
      (error) => {
        if (error instanceof StepsStopped) throw error
        hostWarn("journal", "a journal's reader failed; it's read here instead", { path: this.path, error: errorMessage({ error }) })
        return inSlices(this.reading(), undefined, stopping)
      })
  }

  /** `read` as `Steps`, its rows read and parsed `ROWS_PER_STEP` at a time, in one read transaction. */
  private *reading(): Steps<LiveSnapshot | null> {
    this.db.exec("BEGIN")
    let rows: JournalRows | null
    try {
      rows = yield* journalRowSteps(this.db, !this.log)
      this.db.exec("COMMIT")
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK")
      throw error
    }
    return yield* this.fromRows(rows)
  }

  /** The snapshot `rows` make, with Mako's log brought up to them. */
  private *fromRows(rows: JournalRows | null): Steps<LiveSnapshot | null> {
    if (!rows) return null
    const snapshot = yield* this.readRows(rows)
    const begun = Boolean(this.log) || rows.logBegun
    this.log ??= foldMakoLog(rows.log ?? (yield* this.makoLogSteps()))
    this.reconcile(snapshot, begun)
    return snapshot
  }

  private *readRows(rows: JournalRows): Steps<LiveSnapshot> {
    const stored = MetadataSchema.parse(JSON.parse(rows.metadata))
    const metadata = { ...stored, revision: Math.max(stored.revision, rows.revision) }
    const blocks = assembledBlocks(rows)
    const read = storedBaseOf(rows.base)
    // Until the next commit writes both, the base row and `baseLiveStart` stay in messages.
    this.messageBase = Boolean(read?.entryIndex)
    this.rowsNamed = Boolean(read && !read.whole)
    // The rows hold what was read; merged again below, an entry that reads the same keeps the object its row holds.
    if (read && !read.whole) this.baseRows = [...read.base.entries]
    const baseLiveStart = read?.entryIndex && metadata.baseLiveStart !== undefined ? read.entryIndex(metadata.baseLiveStart) : metadata.baseLiveStart
    const { requests, harnessTurns } = rows
    const order = this.ordered ? rows.order : undefined
    if (order) inOrder(requests, order)
    // A base an earlier build kept unmerged reads as every other reading of it does.
    const base = read
      ? yield* sharedBase(read.base, (yield* mergedBaseSteps(read.base, blocks, metadata.baseCoveredBlocks ?? 0, baseLiveStart, { cutOff: cutOffRequests(requests) })).base)
      : null
    if (read && !read.whole && base) this.bindRecordCopies(base)
    return {
      ...metadata,
      ...harnessTurns.length && { harnessTurns },
      ...baseLiveStart !== undefined && { baseLiveStart },
      base,
      blocks,
      requests,
    }
  }

  /**
   * Brings Mako's log up to the rows it caches. Every commit writes both, so
   * they differ only for a journal a build before the log wrote, whose facts
   * are taken in as the journal had them, or by a fault, which is logged.
   */
  private reconcile(snapshot: LiveSnapshot, begun: boolean): void {
    const events = this.logState().advance(makoFacts(snapshot))
    if (!events.length) return
    if (begun) hostWarn("journal", "Mako's log differed from its rows; took the rows' facts in", {
      conversation: snapshot.session.id, events: events.length, kinds: [...new Set(events.map((event) => event.kind))].join(","),
    })
    this.beforeWrite()
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.appendLog(events, "journal")
      this.db.exec("COMMIT")
      this.checkpoints?.committed()
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK")
      this.log = undefined
      throw error
    }
  }

  private logState(): MakoLogState {
    this.log ??= foldMakoLog(this.makoLog())
    return this.log
  }

  private appendLog(events: readonly MakoLogEvent[], origin: "host" | "journal"): number {
    const insert = this.db.prepare("INSERT INTO log (at, kind, value, origin, schema) VALUES (?, ?, ?, ?, ?)")
    const at = Date.now()
    for (const event of events) insert.run(at, event.kind, logRow(event), origin, MAKO_LOG_SCHEMA)
    return at
  }

  /** `grown`: tool blocks of `next` that differ from `previous` only by these appends (`deliverLiveUpdates`). */
  commit(next: LiveSnapshot, previous?: LiveSnapshot, grown?: ReadonlyMap<number, ToolGrowth>, cause: "live" | "restore" = "live"): void {
    this.writesBegun += 1
    if (this.streamed(next, previous, grown)) {
      this.committedViews.set(next, this.writesBegun)
      return
    }
    const timed = journalCommits.heard ? performance.now() : undefined
    try {
      this.beforeWrite()
      this.db.exec("BEGIN IMMEDIATE")
    } catch (error) {
      throw new JournalWriteError(error)
    }
    const begun = timed === undefined ? 0 : performance.now()
    let written: BaseWrite | undefined
    try {
      const { blocks, requests, harnessTurns, ...metadata } = next
      const { configOptions, ...session } = metadata.session
      // Comes from the live harness each time and is not read back.
      delete session.commands
      const writeOptions = !this.optionsStored || configOptions !== previous?.session.configOptions
      if (writeOptions)
        this.db.prepare("INSERT OR REPLACE INTO options VALUES (1, ?)").run(JSON.stringify(configOptions))
      if (!previous || writeOptions || this.messageBase || metadataChanged(previous, next))
        this.db
          .prepare("INSERT OR REPLACE INTO metadata VALUES (1, ?)")
          .run(JSON.stringify({ ...metadata, session: { ...session, failureEvidence: session.failureEvidence && storedFailureEvidence(session.failureEvidence) }, nativeAgents: providerRoster(metadata.nativeAgents), control: controlRow(metadata.control), base: undefined, activityAt: undefined, nativeActivity: undefined, side: undefined, turnWait: undefined, suggestion: undefined, historyFailure: undefined, spentThrough: undefined }))
      this.kept("INSERT OR REPLACE INTO progress VALUES (1, ?)").run(next.revision)
      if (this.indexed) this.kept(TURN_INDEX_THROUGH).run(next.revision)
      if (this.repliesIndexed) this.kept(REPLY_INDEX_THROUGH).run(next.revision)
      // An unread base stays unread here: Mako's own blocks can follow it
      // meanwhile, and nothing reaches its harness until it is read.
      const stored = storedBase(next)
      if (!previous || this.messageBase || stored !== storedBase(previous)) written = this.writeBase(stored)
      const upsertBlock = this.kept("INSERT OR REPLACE INTO blocks VALUES (?, ?)")
      const counts = new Map<number, number>()
      const append = this.kept(APPEND)
      const clear = this.kept("DELETE FROM block_appends WHERE block_id=?")
      const writeBlock = (index: number) => {
        const value = JSON.stringify(blocks[index])
        this.pager.detach("blocks", index, blocks[index])
        upsertBlock.run(index, value)
        clear.run(index)
        counts.set(index, 0)
        // Its line of the turn index, in the same transaction as the block: neither is ever there without the other.
        const turn = turnRowOf(blocks[index])
        if (turn) this.kept(TURN_INDEX_PUT).run(index, ...turn)
        else this.kept(TURN_INDEX_DROP).run(index)
        const reply = replyRowOf(blocks[index])
        if (reply) this.kept(REPLY_INDEX_PUT).run(index, ...reply)
        else this.kept(REPLY_INDEX_DROP).run(index)
      }
      const from = previous ? changedEntryStart(previous.blocks, blocks) : 0
      for (let index = from; index < blocks.length; index++) {
        const block = blocks[index]
        const before = previous?.blocks[index]
        if (block === before) continue
        const count = this.appends.get(index) ?? 0
        const delta = next.session.status === "running" && count < 128 ? appendValue(before, block, grown?.get(index)) : undefined
        if (delta !== undefined) {
          this.pager.detach("blocks", index)
          appended(append.run(index, count, delta.value))
          if (delta.patch !== null) {
            this.rangeWrite ??= prepareRangeWrite(this.db)
            this.rangeWrite.run(index, count, delta.patch)
          }
          counts.set(index, count + 1)
        } else writeBlock(index)
      }
      if (next.session.status !== "running")
        for (const index of this.appends.keys()) {
          if (index < blocks.length && !counts.has(index)) writeBlock(index)
        }
      if (!previous || blocks.length < previous.blocks.length) {
        this.pager.detachFrom("blocks", blocks.length)
        this.db.prepare("DELETE FROM blocks WHERE id>=?").run(blocks.length)
        this.db.prepare("DELETE FROM turn_index WHERE id>=?").run(blocks.length)
        this.db.prepare("DELETE FROM reply_index WHERE id>=?").run(blocks.length)
        this.db
          .prepare("DELETE FROM block_appends WHERE block_id>=?")
          .run(blocks.length)
        for (const index of this.appends.keys())
          if (index >= blocks.length) counts.set(index, 0)
      }
      if (requests !== previous?.requests) {
        // Most commits change a request or two where it is: the two lists are walked side by side, and a request is
        // looked up by its ID only where they part. Built for every commit, the map, the set and the order's JSON of
        // a Thread's 4,000 requests made 1.5 MB of garbage and 4 to 34 ms a change.
        const before = previous?.requests ?? []
        let byId: Map<string, LiveRequest> | undefined
        // Whether `before` is where it was at the start of `requests`: nothing moved or went.
        let aligned = before.length <= requests.length
        const upsertRequest = this.kept("INSERT INTO requests VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value=excluded.value")
        for (let index = 0; index < requests.length; index++) {
          const request = requests[index]
          const was = before[index]
          if (was === request) continue
          if (was !== undefined && was.id !== request.id) {
            aligned = false
            byId ??= new Map(before.map((old) => [old.id, old]))
            if (byId.get(request.id) === request) continue
          } else if (was === undefined && byId?.get(request.id) === request) continue
          this.pager.detachRequest(request.id, request)
          upsertRequest.run(request.id, requestRow(request))
        }
        if (!previous || !aligned) {
          const kept = new Set(requests.map((request) => request.id))
          if (!previous || before.some((request) => !kept.has(request.id))) {
            this.pager.detachRequestsBut(kept)
            this.db.prepare("DELETE FROM requests WHERE id NOT IN (SELECT value FROM json_each(?))").run(JSON.stringify([...kept]))
          }
        }
        // The kept order changes only when a request came, moved or went: one changed where it is leaves it as it was.
        const sameOrder = previous !== undefined && aligned && before.length === requests.length
        if (!sameOrder && (this.ordered || !appendedTo(previous?.requests, requests))) {
          this.kept("INSERT OR REPLACE INTO request_order VALUES (1, ?)").run(JSON.stringify(requests.map((request) => request.id)))
          this.ordered = true
        }
        this.kept("INSERT OR REPLACE INTO prompted VALUES (1, ?, ?)").run(personPromptedAt(requests) ?? null, requests.length)
      }
      // Each is kept as it ends and never changes.
      if (harnessTurns !== previous?.harnessTurns && harnessTurns?.length) {
        const kept = new Set(previous?.harnessTurns?.map((turn) => turn.id))
        const insert = this.db.prepare("INSERT OR IGNORE INTO harness_turns VALUES (?, ?)")
        for (const turn of harnessTurns) if (!kept.has(turn.id)) insert.run(turn.id, JSON.stringify(turn))
      }
      const events = [...(this.carried ?? []), ...this.logState().advance(makoFacts(next))]
      this.carried = undefined
      const loggedAt = events.length ? this.appendLog(events, "host") : 0
      // Recovery can pause a goal or settle an interrupted turn. Those are facts about the previous host's work.
      const moved = Math.max(this.moved, next.createdAt, next.activityAt ?? 0, cause === "live" && events.some(workChanged) ? loggedAt : 0)
      // Create this row on a commit, so listing older journals never writes a schema change to each one.
      if (!this.activityReady)
        this.db.exec("CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, through INTEGER NOT NULL)")
      if (!this.activityReady || events.length || moved !== this.movedKept) this.kept(KEEP_ACTIVITY).run(moved)
      if (events.length && process.env.MAKO_LOG_CHECK === "1") {
        const difference = makoLogDifference(this.makoLog(), makoFacts(next))
        if (difference) throw new Error(`Mako's log lost a change to ${next.session.id}'s facts. ${difference}`)
      }
      const rows = timed === undefined ? 0 : performance.now()
      this.db.exec("COMMIT")
      this.moved = this.movedKept = moved
      this.activityReady = true
      if (timed !== undefined) journalCommits.publish({ conversation: next.session.id, running: next.session.status === "running", beginMs: begun - timed, rowsMs: rows - begun, commitMs: performance.now() - rows, background: this.checkpoints?.active() ?? false })
      this.checkpoints?.committed()
      this.checkpointWhile(next.session.status === "running")
      if (writeOptions) this.optionsStored = true
      this.messageBase = false
      for (const [index, count] of counts) {
        if (count) this.appends.set(index, count)
        else this.appends.delete(index)
      }
      if (written) this.wroteBase(written)
    } catch (error) {
      // SQLite rolls a full disk, an I/O error or a busy lock back itself, and a ROLLBACK then would throw over why.
      if (this.db.isTransaction) this.db.exec("ROLLBACK")
      this.rangeWrite = undefined // The transaction may have rolled back creation of the table.
      this.log = undefined
      this.carried = undefined
      // What the rows hold is no longer known: the next write of the base writes each.
      if (written) this.forgetBaseRows()
      throw new JournalWriteError(error)
    }
    // Restoring a covered history advances the view, but no turn needs its own copy yet. Writing one on
    // every read doubled the journal until close, when the compactor removed exactly what the read wrote.
    // Keep legacy whole copies and rows already in use up to date. A queued turn or switch starts the
    // sliced write before dispatch waits for it, whether the queue or the history arrived first.
    if (!this.rowsNamed && next.base && (this.staging || this.baseRowsCut || storedBase(next) ||
      next.session.status === "running" || next.session.status === "starting" ||
      next.requests.some(request => request.status === "queued" || request.status === "dispatching") ||
      next.control?.transfers.some(transfer => transfer.state.kind === "queued" || transfer.state.kind === "preparing")))
      this.stageBase(next.base)
    this.committedViews.set(next, this.writesBegun)
  }

  /**
   * Writes the base row, inside the commit's transaction: none, or the
   * page and the rows of its entries that don't hold them yet.
   */
  private writeBase(stored: ThreadPage | null): BaseWrite {
    if (!stored) {
      this.db.prepare("INSERT OR REPLACE INTO base VALUES (1, 'null')").run()
      return { kept: false }
    }
    const { entries, ...page } = stored
    // Rows written ahead under a base row that named none: a compaction since (`JournalReclaims`) may have dropped them.
    // It drops every row the base row doesn't name, so one row written still there says they all are: counting them
    // read the whole history off disk, 200ms at 150MB, on the commit that starts a turn.
    if (!this.rowsNamed && this.baseRows.length) {
      let last = this.baseRows.length - 1
      while (last >= 0 && !this.baseRows[last]) last--
      if (last >= 0 && !this.db.prepare("SELECT 1 AS found FROM base_entries WHERE id = ?").get(last)) {
        this.baseRows = []
        this.baseRowsCut = false
      }
    }
    const { rows } = this.writeBaseRows(entries, 0, entries.length)
    if (this.baseRowsCut === false || this.baseRows.length > entries.length) {
      this.pager.detachFrom("base", entries.length)
      this.db.prepare("DELETE FROM base_entries WHERE id >= ?").run(entries.length)
    }
    this.db.prepare("INSERT OR REPLACE INTO base VALUES (1, ?)").run(JSON.stringify({ ...page, entryRows: entries.length }))
    return { kept: true, rows, length: entries.length }
  }

  /**
   * A row holds the record's inline copy of each image the merge read in as a retained file (`recordCopy`): the entry
   * the merge made of it is what the row holds, so the next commit doesn't write it again.
   */
  private bindRecordCopies(base: ThreadPage): void {
    for (const [index] of coveredAttachments(base) ?? []) {
      const at = index - base.start
      const row = this.baseRows[at]
      const entry = base.entries[at]
      if (row && entry && row !== entry && entry.type === "tool" && row.type === "tool" && holdsRetainedFile(entry) &&
          isDeepStrictEqual({ ...entry, attachments: row.attachments }, row)) this.baseRows[at] = entry
    }
  }

  /** Writes `entries[from, to)` whose rows don't hold them, until `until` when given; what each row then holds. */
  private writeBaseRows(entries: readonly Entry[], from: number, to: number, until?: number): RowsWritten {
    const upsert = this.db.prepare("INSERT OR REPLACE INTO base_entries VALUES (?, ?)")
    const rows = new Map<number, Entry>()
    let at = from
    for (; at < to && (until === undefined || performance.now() < until); at++) {
      const entry = entries[at]
      if (this.baseRows[at] === entry) continue
      // The row keeps the record's copy whole: the journal's history may be the only one, and go where its assets don't.
      const value = JSON.stringify(recordCopy(entry))
      this.pager.detach("base", at, entry)
      upsert.run(at, value)
      rows.set(at, entry)
    }
    return { at, rows }
  }

  /** What a committed `writeBase` left in the rows. */
  private wroteBase(write: BaseWrite): void {
    this.rowsNamed = write.kept
    if (!write.kept) return
    this.stopStaging()
    this.stagedBase = undefined
    for (const [index, entry] of write.rows) this.baseRows[index] = entry
    this.pager.baseWritten()
    this.baseRows.length = write.length
    this.baseRowsCut = true
  }

  private forgetBaseRows(): void {
    this.stagedBase = undefined
    this.baseRows = []
    this.baseRowsCut = false
    this.rowsNamed = undefined
    this.stopStaging()
  }

  /**
   * While the base row names no rows, writes the rows of
   * `base`'s entries a slice at a time between other work, so a turn that
   * makes it keep one again (`baseKeptBecause`) commits only the page. The
   * rows mean nothing until the base row names them.
   */
  private stageBase(base: ThreadPage): void {
    if (this.closed || this.staging?.base === base || this.stagedBase === base) return
    const { entries } = base
    if (entries.length === this.baseRows.length && this.baseRowsCut && entries.every((entry, index) => this.baseRows[index] === entry)) {
      this.stagedBase = base
      return
    }
    const scheduled = this.staging
    this.staging = { base, at: 0, waiting: scheduled?.waiting ?? [] }
    if (scheduled) return
    this.checkpointAt(STAGE_CHECKPOINT_PAGES)
    setImmediate(() => this.stageSlice())
  }

  /** Commits checkpoint the journal every `pages` pages of its write-ahead log; at undefined, as they did before. */
  private checkpointAt(pages: number | undefined): void {
    if (this.closed) return
    try {
      if (this.checkpoints) {
        if (pages !== undefined) {
          this.checkpointPages ??= this.foregroundPages
          this.foregroundPages = pages
        } else if (this.checkpointPages !== undefined) {
          this.foregroundPages = this.checkpointPages
          this.checkpointPages = undefined
        }
        this.checkpoints.pages(this.foregroundPages)
        this.checkpointPolicyDirty = true
        this.checkpointPolicy()
      } else if (pages !== undefined) {
        this.checkpointPages ??= AutoCheckpointSchema.parse(this.db.prepare("PRAGMA wal_autocheckpoint").get()).wal_autocheckpoint
        this.db.exec(`PRAGMA wal_autocheckpoint=${pages}`)
      } else if (this.checkpointPages !== undefined) {
        this.db.exec(`PRAGMA wal_autocheckpoint=${this.checkpointPages}`)
        this.checkpointPages = undefined
      }
    } catch (error) {
      hostWarn("journal", "a journal's checkpoints couldn't be set", { path: this.path, error: errorMessage({ error }) })
    }
  }

  /**
   * Writes the rows of `base`'s entries ahead of the commit that first names
   * them, a slice at a time, so that commit writes only the page: a session
   * of 150MB taken in otherwise held the loop for as long as writing it took.
   */
  writeAhead(base: ThreadPage): Promise<void> {
    if (this.rowsNamed !== false) return Promise.resolve()
    this.stageBase(base)
    const staging = this.staging
    return staging ? new Promise((resolve) => staging.waiting.push(resolve)) : Promise.resolve()
  }

  /**
   * Resolves once the rows being written ahead hold the base (or writing
   * them stopped); undefined when none are being written. Meanwhile they're
   * written in longer slices. A turn waits for them before it starts: the
   * commit that starts it names them, and wrote every one still missing in
   * its one transaction, 0.7s for a history of 150MB.
   */
  writtenAhead(): Promise<void> | undefined {
    const staging = this.staging
    return staging && new Promise((resolve) => staging.waiting.push(resolve))
  }

  /** Writing ahead ended, done or not; whoever waits on it goes on. */
  private stopStaging(): void {
    const waiting = this.staging?.waiting ?? []
    this.staging = undefined
    this.checkpointAt(undefined)
    for (const resolve of waiting) resolve()
  }

  private stageSlice(): void {
    const staging = this.staging
    if (!staging || this.closed || this.rowsNamed !== false) {
      this.stopStaging()
      return
    }
    const { entries } = staging.base
    try {
      this.beforeWrite()
      this.db.exec("BEGIN IMMEDIATE")
      const written = this.writeBaseRows(entries, staging.at, entries.length, performance.now() + (staging.waiting.length ? STAGE_SLICE_WAITED_MS : STAGE_SLICE_MS))
      const done = written.at >= entries.length
      if (done && (this.baseRowsCut === false || this.baseRows.length > entries.length)) {
        this.pager.detachFrom("base", entries.length)
        this.db.prepare("DELETE FROM base_entries WHERE id >= ?").run(entries.length)
      }
      this.db.exec("COMMIT")
      this.checkpoints?.committed()
      for (const [index, entry] of written.rows) this.baseRows[index] = entry
      if (!done) {
        staging.at = written.at
        setImmediate(() => this.stageSlice())
        return
      }
      this.pager.baseWritten()
      this.baseRows.length = entries.length
      this.baseRowsCut = true
      this.stagedBase = staging.base
      this.stopStaging()
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK")
      this.forgetBaseRows()
      hostWarn("journal", "a journal's history rows couldn't be written ahead; a turn writes them", { path: this.path, error: errorMessage({ error }) })
    }
  }

  /** Mako's log, oldest first. */
  makoLog(): MakoLogEntry[] {
    return atOnce(this.makoLogSteps())
  }

  private makoLogSteps(): Steps<MakoLogEntry[]> {
    return makoLogRowSteps(this.db)
  }

  /**
   * `compact` is handed the closed file when a dropped copy left much of it
   * free (`JournalReclaims`). Entries paged from its rows (`paged-entries.ts`)
   * may outlive it, in a window's view or a read under way: they read
   * through a connection of their own, and the rows written ahead stay, and
   * the file isn't compacted, until the last of them is collected
   * (`released`). The returned promise joins checkpoint release and tidying; await it before removing the root.
   * A later open cancels this close's delayed tidy synchronously. `abandon` skips tidy: the host is stopping.
   */
  close(compact?: (path: string) => void | Promise<Reclaimed | void>, abandon = false): Promise<void> {
    if (this.closed) return this.released()
    this.closed = true
    clearTimeout(this.quiet)
    if (abandon) this.keepFile()
    this.stopStaging()
    // Rows written ahead that the base row doesn't name go with the journal: dropped by the compaction, off this
    // thread, as 150MB of them take a few hundred milliseconds to free.
    const ahead = this.rowsNamed === false && this.rowsAhead()
    const free = compact !== undefined && (ahead || this.mostlyFree())
    const paged = this.pager.pagedCount() > 0
    if (ahead && !compact && !paged) {
      try {
        this.beforeWrite()
        this.db.exec("DELETE FROM base_entries")
        this.checkpoints?.committed()
      } catch (error) {
        hostWarn("journal", "a journal's history rows couldn't be dropped", { path: this.path, error: errorMessage({ error }) })
      }
    }
    this.leaveWriter()
    this.seal()
    // Closed, it writes nothing more, so it lets go of what its rows held by identity: kept, they were the paged
    // entries' last holder, so none was ever collected and a journal waiting on them (`LiveRecords.releasing`) stayed
    // for the host's life with its connection and its log (2026-11-12: 68 journals, 80 MB, after 60 opens).
    this.baseRows = []
    this.stagedBase = undefined
    const tidy = () => {
      if (this.untidy) return
      if (ahead && !compact && paged) dropRowsAhead(this.path)
      if (free) return Promise.resolve(compact(this.path)).then(result => {
        if (result && "skipped" in result) this.keepFile()
      })
    }
    const freed = this.pager.release(readOnlyRows(this.path))
    const checkpointsClosed = this.leftWorker()
    if (checkpointsClosed || (paged && !abandon)) {
      const unwatch = journalOpened.subscribe(opened => {
        if (opened === this.releaseKey) this.keepFile()
      })
      this.closing = Promise.all([checkpointsClosed, paged && !abandon ? freed : undefined]).then(tidy).then(() => {}).finally(() => {
        unwatch()
      })
    } else this.closing = Promise.resolve(tidy()).then(() => {})
    this.settleClosed()
    return this.closing
  }

  /**
   * Closes a journal read in that another one opened at the same time got
   * ahead of (`LiveRecords.loadSliced`): the file is that one's, so nothing of
   * it is tidied here.
   */
  discard(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.quiet)
    this.untidy = true
    this.stopStaging()
    this.leaveWriter()
    this.seal()
    this.closing = this.leftWorker()
    this.settleClosed()
  }

  /** Closes the connection for good, if it is open. */
  private seal(): void {
    this.sealed = true
    this.connection?.close()
  }

  /**
   * Once the worker holds no connection to this journal's file: the place it has, one it was already leaving, and one
   * it held for the close (`holdForClose`), whose close, after this thread's, checkpoints the log and removes its files.
   */
  private leftWorker(): Promise<void> | undefined {
    const closed = this.checkpoints?.close()
    const held = this.closeHeld?.()
    this.closeHeld = undefined
    return closed || held || this.left ? Promise.all([this.left, closed, held]).then(() => {}) : undefined
  }

  /** Once the journal closed and what it waited on before tidying its file (`close`) is done. */
  released(): Promise<void> {
    return this.closing ?? Promise.resolve()
  }

  /**
   * Once this journal has closed (or been discarded) and its close has settled: its checkpoint left and its file tidied.
   * Unlike `released`, it waits for a close that hasn't begun yet.
   */
  closedAndReleased(): Promise<void> {
    if (this.closed) return this.released()
    return new Promise<void>((resolve) => {
      const before = this.onClosed
      this.onClosed = () => {
        before?.()
        resolve()
      }
    })
  }

  /** Its close has begun: whoever waits for it (`closedAndReleased`) hears once the close settled. */
  private settleClosed(): void {
    const waiting = this.onClosed
    this.onClosed = undefined
    if (waiting) void this.released().catch(() => undefined).finally(waiting)
  }

  /**
   * The conversation was read in again before this closed journal tidied its
   * file: the journal open now owns it, rows written ahead included, and
   * tidies it when it closes.
   */
  keepFile(): void {
    this.untidy = true
  }

  /** A later opener or shutdown took away this closed journal's right to tidy the file. */
  get tidyingCancelled(): boolean {
    return this.untidy
  }

  private rowsAhead(): boolean {
    try {
      return Boolean(this.db.prepare("SELECT 1 FROM base_entries LIMIT 1").get())
    } catch {
      return false
    }
  }

  private mostlyFree(): boolean {
    try {
      const { page_size: size } = PageSizeRow.parse(this.db.prepare("PRAGMA page_size").get())
      const { page_count: pages } = PageCountRow.parse(this.db.prepare("PRAGMA page_count").get())
      const { freelist_count: free } = FreelistRow.parse(this.db.prepare("PRAGMA freelist_count").get())
      return free * size >= RECLAIM_MIN_BYTES && free * 4 >= pages
    } catch (error) {
      hostWarn("journal", "a journal's free space could not be read", { path: this.path, error: errorMessage({ error }) })
      return false
    }
  }
}

/** Rows as the journal at `db` holds them; a block's appends (`appends`, by block) are folded in. */
function journalRows(connection: () => DatabaseSync, appends: () => ReadonlyMap<number, number>): PagedRows {
  let on: DatabaseSync | undefined
  let base: ReturnType<DatabaseSync["prepare"]> | undefined
  let block: ReturnType<DatabaseSync["prepare"]> | undefined
  let request: ReturnType<DatabaseSync["prepare"]> | undefined
  return {
    readRequest(id: string): string | undefined {
      const db = connection()
      if (db !== on) {
        on = db
        base = block = request = undefined
      }
      request ??= db.prepare("SELECT value FROM requests WHERE id=?")
      return RowSchema.safeParse(request.get(id)).data?.value
    },
    read(table: PagedTable, row: number): string | undefined {
      // Asked for at each read: a journal whose streamed rows are still with its writer waits for them first, and one
      // whose connection closed at rest opens another, which the statements are prepared on again.
      const db = connection()
      if (db !== on) {
        on = db
        base = block = request = undefined
      }
      if (table === "base") {
        base ??= db.prepare("SELECT value FROM base_entries WHERE id=?")
        return RowSchema.safeParse(base.get(row)).data?.value
      }
      block ??= db.prepare("SELECT value FROM blocks WHERE id=?")
      const value = RowSchema.safeParse(block.get(row)).data?.value
      if (value === undefined || !appends().get(row)) return value
      // The first range patch may have arrived since this connection read an earlier block.
      const tail = appendRows(db, true)
      let entry = EntrySchema.parse(JSON.parse(value))
      for (const part of tail.all(row))
        entry = applyAppend(entry, decodeAppend(AppendRowSchema.parse(part)))
      return JSON.stringify(entry)
    },
  }
}

/** A closed journal's rows, for the entries paged from them, through a read-only connection opened on the first read. */
function readOnlyRows(path: string): PagedRows {
  let open: { db: DatabaseSync; rows: PagedRows } | undefined
  const rows = (): PagedRows => {
    if (!open) {
      const db = new DatabaseSync(path, { readOnly: true })
      const counts = new Map<number, number>()
      for (const value of db.prepare("SELECT block_id, count(*) AS count FROM block_appends GROUP BY block_id").all()) {
        const counted = AppendCountSchema.parse(value)
        counts.set(counted.block_id, counted.count)
      }
      open = { db, rows: journalRows(() => db, () => counts) }
    }
    return open.rows
  }
  return {
    read: (table, row) => rows().read(table, row),
    readRequest: (id) => rows().readRequest(id),
    close() {
      open?.db.close()
      open = undefined
    },
  }
}

/** Drops the rows a closed journal wrote ahead (`stageBase`), when its base row names none. */
function dropRowsAhead(path: string): void {
  try {
    const db = new DatabaseSync(path)
    try {
      db.exec("PRAGMA busy_timeout=5000")
      // The saved header says whether the row names its rows; only a row without one is parsed (`base_header`).
      db.exec(`DELETE FROM base_entries WHERE NOT EXISTS (SELECT 1 FROM base WHERE id=1 AND coalesce(
        (SELECT entry_rows IS NOT NULL FROM base_header h WHERE h.id=1 AND h.bytes=octet_length(base.value)),
        json_extract(value, '$.entryRows') IS NOT NULL))`)
    } finally {
      db.close()
    }
  } catch (error) {
    hostWarn("journal", "a journal's history rows couldn't be dropped", { path, error: errorMessage({ error }) })
  }
}

/** Look up a retained file without reading any transcript blocks or waking an idle conversation. */
export function promptFile(root: string, id: string, real: string, resident?: LiveSnapshot) {
  const match = (file: { path?: string }) => file.path === real
  const fromControl = (control: LiveSnapshot["control"]) => {
    for (const transfer of control?.transfers ?? []) {
      const file = transfer.input.attachments.find(match)
      if (file) return file
    }
    for (const action of control?.actions ?? []) {
      if (action.input.kind === "compact") continue
      const file = action.input.attachments.find(match)
      if (file) return file
    }
  }
  if (resident) {
    for (const request of resident.requests) {
      const file = request.attachments.find(match)
      if (file) return file
    }
    return fromControl(resident.control)
  }
  const path = join(root, `${id}.sqlite`)
  if (!existsSync(path)) return
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const name = basename(real)
    for (const row of db.prepare("SELECT value FROM requests WHERE instr(value, ?) > 0").iterate(name)) {
      const file = StoredRequestSchema.parse(JSON.parse(RowSchema.parse(row).value)).attachments.find(match)
      if (file) return file
    }
    const metadata = metadataRow(db)
    if (metadata?.includes(name)) return fromControl(MetadataSchema.parse(JSON.parse(metadata)).control)
  } finally {
    db.close()
  }
}

/**
 * One request as journal `id` keeps it, read without loading the
 * conversation: a turn's review reads a conversation nobody has open.
 * Undefined when the journal or the request isn't there.
 */
export function storedRequest(root: string, id: string, requestId: string): LiveRequest | undefined {
  const path = join(root, `${id}.sqlite`)
  if (!existsSync(path)) return undefined
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = db.prepare("SELECT value FROM requests WHERE id=?").get(requestId)
    return row ? StoredRequestSchema.parse(JSON.parse(RowSchema.parse(row).value)) : undefined
  } finally {
    db.close()
  }
}

/** A saved cut report needs the request order and recovery state, even when the transcript has a native base. */
export function storedQueue(root: string, id: string): Pick<LiveSnapshot, "requests" | "control"> | undefined {
  const path = join(root, `${id}.sqlite`)
  if (!existsSync(path)) return undefined
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec("BEGIN")
    const metadata = metadataRow(db)
    if (!metadata) return undefined
    const { control } = MetadataSchema.parse(JSON.parse(metadata))
    const { requests, order } = atOnce(requestRowSteps(db))
    if (order) inOrder(requests, order)
    return { requests, control }
  } finally {
    db.close()
  }
}

/**
 * The first message sent in journal `id` that wasn't taken back, read without loading the conversation: a Thread a split
 * made is named from it (`ThreadTitler.retitleDerived`). In the order the conversation keeps its requests, else as they
 * were written. Undefined when the journal or such a request isn't there.
 */
export function storedFirstRequest(root: string, id: string): LiveRequest | undefined {
  const path = join(root, `${id}.sqlite`)
  if (!existsSync(path)) return undefined
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const orderRow = db.prepare("SELECT keys FROM request_order WHERE id=1").get()
    const order = orderRow ? KeyListSchema.safeParse(JSON.parse(RowKeysSchema.parse(orderRow).keys)).data : undefined
    const byId = db.prepare("SELECT value FROM requests WHERE id=?")
    const ordered = order?.map((key) => byId.get(key)) ?? db.prepare("SELECT value FROM requests ORDER BY rowid").iterate()
    for (const row of ordered) {
      if (!row) continue
      const request = StoredRequestSchema.parse(JSON.parse(RowSchema.parse(row).value))
      if (request.status !== "canceled") return request
    }
    return undefined
  } finally {
    db.close()
  }
}

/** Retirement reads only metadata and pending request rows, never transcript blocks or a writable journal. */
export function storedRetirementState(root: string, id: string): { finished: boolean; at: number } | undefined {
  const path = join(root, `${id}.sqlite`)
  if (!existsSync(path)) return undefined
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const metadata = metadataRow(db)
    if (!metadata) return undefined
    const summary = journalSummary(metadata)
    let pending = false
    for (const row of db.prepare(`SELECT value FROM requests WHERE value LIKE '%"status":"queued"%' OR value LIKE '%"status":"held"%' OR value LIKE '%"status":"dispatching"%'`).all()) {
      const request = StoredRequestSchema.parse(JSON.parse(RowSchema.parse(row).value))
      if (request.status === "queued" || request.status === "held" || request.status === "dispatching") pending = true
    }
    // When work last moved in it, as the journal records it, never the file's time: a host opening, checkpointing or
    // migrating journals rewrites them while nobody works. On 2026-12-18, 509 of one Mac's ~650 journals had been
    // rewritten within two days, so quiet Threads read as just used and their worktrees and scratch were never retired.
    return {
      finished: !pending && !summary.hasSessionQuestions && !summary.hasCompactionRecovery && summary.transferWakeAt === undefined &&
        (summary.session.status === "ready" || summary.session.status === "failed" || summary.session.status === "closed"),
      at: Math.max(summary.createdAt, journalActivity(db).at),
    }
  } finally { db.close() }
}

/** The bytes of the copy of its history journal `id` keeps; 0 when it keeps none. */
export function copiedBaseBytes(root: string, id: string): number {
  return atOnce(copiedBaseBytesSteps(root, id))
}

/** `copiedBaseBytes` as `Steps`: the host's sweep measures a copy of 150MB a slice at a time (`inSlices`), not in 150ms at once. */
export function* copiedBaseBytesSteps(root: string, id: string): Steps<number> {
  const db = new DatabaseSync(join(root, `${id}.sqlite`), { readOnly: true })
  try {
    return (yield* baseHeader(db))?.copiedBytes ?? 0
  } finally {
    db.close()
  }
}

const BaseHeaderSchema = z.lazy(() => z.object({
  bytes: z.number().nullable(),
  start: z.number().nullable(),
  hasEarlier: z.number().nullable(),
  preview: z.number().nullable(),
  harness: z.string().nullable(),
  nativeId: z.string().nullable(),
  path: z.string().nullable(),
  /** A copy an entry a row: how many rows; null for one kept whole, or none. */
  entryRows: z.number().nullable(),
  /** A copy kept whole: how many entries it holds. */
  entries: z.number().nullable(),
}))
type BaseHeader = z.infer<typeof BaseHeaderSchema>
const RowBytesSchema = z.lazy(() => z.object({ bytes: z.number().nullable() }))
const OptionalRowBytesSchema = RowBytesSchema.optional()
const OptionalBaseHeaderSchema = BaseHeaderSchema.optional()
const BASE_HEADER_COLUMNS = "bytes, start, has_earlier AS hasEarlier, preview, harness, native_id AS nativeId, path, entry_rows AS entryRows, entries"
const BASE_HEADER_FIELDS = `octet_length(value) AS bytes, json_extract(value, '$.start') AS start, json_extract(value, '$.hasEarlier') AS hasEarlier,
  json_extract(value, '$.preview') AS preview, json_extract(value, '$.ref.harness') AS harness, json_extract(value, '$.ref.nativeId') AS nativeId,
  json_extract(value, '$.ref.path') AS path, json_extract(value, '$.entryRows') AS entryRows, json_array_length(value, '$.entries') AS entries`

/**
 * Gives a base row written before its journal had `base_header` its header, as a writable opening finds it: at once
 * for a page's row, which reads in well under a millisecond. A copy kept whole gets one at its next write, which the
 * sweep makes as it moves the copy onto its session's record; until then readers measure it by its size alone.
 */
function backfillBaseHeader(db: DatabaseSync): void {
  const row = OptionalRowBytesSchema.parse(db.prepare("SELECT octet_length(value) AS bytes FROM base WHERE id=1 AND NOT EXISTS (SELECT 1 FROM base_header WHERE id=1)").get())
  if (row?.bytes == null || row.bytes > SMALL_BASE_BYTES) return
  db.prepare(`INSERT OR REPLACE INTO base_header SELECT id, ${baseHeaderOf("value")} FROM base WHERE id=1 AND json_valid(value)`).run()
}

/**
 * The base row's header (`base_header`) without parsing the row. Where it has none, or one for a row of another size,
 * a page's row is read itself; a copy kept whole is measured by its size alone, which `octet_length` reads from the
 * row's record without loading it, unless `whole` asks for the rest (an inspection), which parses all of it.
 */
function storedBaseHeader(db: DatabaseSync, whole: boolean): BaseHeader | undefined {
  const stored = OptionalRowBytesSchema.parse(db.prepare("SELECT octet_length(value) AS bytes FROM base WHERE id=1").get())
  if (!stored) return undefined
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='base_header'").get()) {
    const saved = OptionalBaseHeaderSchema.parse(db.prepare(`SELECT ${BASE_HEADER_COLUMNS} FROM base_header WHERE id=1`).get())
    if (saved && saved.bytes === stored.bytes) return saved
  }
  if (whole || (stored.bytes ?? 0) <= SMALL_BASE_BYTES) return OptionalBaseHeaderSchema.parse(db.prepare(`SELECT ${BASE_HEADER_FIELDS} FROM base WHERE id=1`).get())
  return { bytes: stored.bytes, start: null, hasEarlier: null, preview: null, harness: null, nativeId: null, path: null, entryRows: null, entries: null }
}

/** How many rows of a copy one step of `baseHeader` sums: a couple of milliseconds' reading. */
const ROWS_SUMMED = 512

/**
 * The base row's page, read without decoding its entries, and the bytes of the copy it names: 0 when it names none.
 * `whole`: the page of a copy an earlier build kept whole in the row too, which parses the row (`storedBaseHeader`).
 */
function* baseHeader(db: DatabaseSync, whole = false) {
  const header = storedBaseHeader(db, whole)
  if (!header) return undefined
  const kept = header.bytes !== null && header.bytes > "null".length
  // Rows past the copy's count, or under a base row that names none, are rows written ahead (`stageBase`), not a copy.
  let rows = 0
  if (kept && header.entryRows !== null) {
    const sum = db.prepare("SELECT sum(octet_length(value)) AS bytes FROM base_entries WHERE id >= ? AND id < ?")
    for (let from = 0; from < header.entryRows; from += ROWS_SUMMED) {
      rows += RowBytesSchema.parse(sum.get(from, Math.min(from + ROWS_SUMMED, header.entryRows))).bytes ?? 0
      yield
    }
  }
  return { ...header, entries: header.entryRows ?? header.entries, copiedBytes: kept ? (header.bytes ?? 0) + rows : 0 }
}
const PragmaSchema = z.lazy(() => z.object({ size: z.number(), pages: z.number(), free: z.number() }))

export type JournalInspection = ReturnType<typeof inspectJournal>

/**
 * What journal `id` keeps, read without writing or decoding its content:
 * its size and free space, and where its base comes from and why.
 */
export function inspectJournal(root: string, id: string) {
  const path = join(root, `${id}.sqlite`)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = metadataRow(db)
    if (!row) throw new Error("The journal has no metadata row")
    const metadata = MetadataSchema.parse(JSON.parse(row))
    const header = atOnce(baseHeader(db, true))
    const base = header?.harness && header.nativeId && header.path && header.start !== null
      ? { start: header.start, hasEarlier: Boolean(header.hasEarlier), preview: Boolean(header.preview), ref: { harness: header.harness, nativeId: header.nativeId, path: header.path } }
      : null
    const { count: blocks } = CountRow.parse(db.prepare("SELECT count(*) AS count FROM blocks").get())
    const pages = PragmaSchema.parse(db.prepare("SELECT (SELECT page_size FROM pragma_page_size) AS size, (SELECT page_count FROM pragma_page_count) AS pages, (SELECT freelist_count FROM pragma_freelist_count) AS free").get())
    const facts = { base, baseSource: metadata.baseSource, baseCoveredBlocks: metadata.baseCoveredBlocks, blocks: { length: blocks }, control: metadata.control }
    // What the sweep holds: the base as its refresh reads it again.
    const refreshed = refreshedFacts(facts)
    const candidate = refreshed.base && !metadata.baseSource ? sourceOfPage(refreshed.base) : undefined
    return {
      id,
      path,
      session: { harness: metadata.session.harness, nativeId: metadata.session.nativeId, title: metadata.session.title },
      createdAt: metadata.createdAt,
      fork: metadata.control?.ancestry?.kind === "fork",
      blocks,
      bytes: pages.size * pages.pages,
      freeBytes: pages.size * pages.free,
      copiedBaseBytes: header?.copiedBytes ?? 0,
      baseEntries: header?.entries ?? 0,
      baseSource: metadata.baseSource,
      /** Null when the base is read from `baseSource` on open, or there is none. */
      keptBecause: base || metadata.baseSource ? baseKeptBecause(facts) : null,
      /** The session a stored base could be read from instead, once the sweep has read it again and the record store holds it. */
      candidate,
      /** Why the copy would stay even then; null when the sweep drops it. */
      keptOnceHeldBecause: candidate ? baseKeptOnceHeld(refreshed) : null,
    }
  } finally {
    db.close()
  }
}

export { journalIds } from "./journal-files.js"

/** What a saved journal says of its conversation (`LiveJournal.summary`), or why it couldn't be read. */
export type ListedJournal = { found: ReturnType<LiveJournal["summary"]> } | { error: string }

/** A saved journal's listing (`ListedJournal`): opened, its summary read, and closed again. */
export function listJournal(root: string, id: string): ListedJournal {
  try {
    const journal = new LiveJournal(root, id)
    try {
      return { found: journal.summary() }
    } finally {
      journal.close()
    }
  } catch (error) {
    return { error: errorMessage({ error }) }
  }
}

/** A block that begins a turn or names a request, as a cold journal's index holds it (`ColdJournal`). */
const TurnRowSchema = z.lazy(() => z.object({ id: z.number().int().nonnegative(), type: z.string().nullable(), steering: z.number().int(), request: z.string().nullable(), message: z.string().nullable() }))
const BlockCountSchema = z.lazy(() => z.object({ count: z.number().int().nonnegative(), last: z.number().int().nullable() }))
/** What a block the reply index names none of says to the reply rule: it draws, naming no model, carrying no usage. */
const DRAWS_ON: ReplyFacts = { type: "text" }

/** The first place in `sorted` holding `value` or more. */
function lowerBound<T>(sorted: readonly T[], value: number, key: (item: T) => number): number {
  let lo = 0, hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (key(sorted[mid]!) < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** What a block's line of the reply index says, as SQLite reads it of the block's row. */
const REPLY_COLUMNS = `id, json_extract(value,'$.type') AS type, json_extract(value,'$.model') IS NOT NULL AS model,
  json_extract(value,'$.usage') IS NOT NULL AS usage, json_extract(value,'$.retries') IS NOT NULL AS retries`
/** What `replyOpened` reads of a block, newest first: what `ReplyFacts` says of it. */
const REPLY_ROWS = `SELECT ${REPLY_COLUMNS} FROM blocks WHERE id >= ? AND id <= ? ORDER BY id DESC`
/** How many rows `repliesOpenedSteps` reads between two stops. */
const REPLY_ROWS_PER_STEP = 1024
const ReplyRowSchema = z.lazy(() => z.object({ id: z.number().int().nonnegative(), type: z.string(), model: z.number().int(), usage: z.number().int(), retries: z.number().int() }))
const TURN_ROWS_WHERE = "WHERE json_extract(value,'$.type') IN ('user','provider-turn') ORDER BY id"

/**
 * The turn index: one line for each block that begins a turn or names a request (what `TURN_ROWS` reads of it),
 * written in the transaction that writes the block, so a cold open reads these few lines and the newest blocks and
 * never walks `blocks`. Walked, a 158 MB journal's first read was 2.3 s with its pages in the disk's cache and 8 to
 * 10 s without. The index holds every block only once it was built from a walk (`buildTurnIndex`, on a reader's
 * thread the first time a journal is opened cold); from then each commit says so again by writing its revision in
 * `progress` row 2. A commit by a build that knows no index writes row 1 alone, the two differ, and the journal is
 * walked and its index built again.
 */
const TURN_INDEX_TABLE = "CREATE TABLE IF NOT EXISTS turn_index (id INTEGER PRIMARY KEY, type TEXT NOT NULL, steering INTEGER NOT NULL, request TEXT, message TEXT)"
const TURN_INDEX_PUT = "INSERT OR REPLACE INTO turn_index VALUES (?, ?, ?, ?, ?)"
const TURN_INDEX_DROP = "DELETE FROM turn_index WHERE id=?"
const TURN_INDEX_THROUGH = "INSERT OR REPLACE INTO progress VALUES (2, ?)"
const TablesFoundSchema = z.lazy(() => z.object({ found: z.number().int() }))
const ThroughRowsSchema = z.lazy(() => z.array(z.object({ id: z.number(), revision: z.number() })))
const LastBlockSchema = z.lazy(() => z.object({ last: z.number().int().nullable() }))

/** A block's line of the turn index, as `TURN_ROWS` reads the same block; null for one that has none. */
function turnRowOf(block: Entry): [type: string, steering: number, request: string | null, message: string | null] | null {
  if (block.type !== "user" && block.type !== "provider-turn") return null
  const steering = "steeringFor" in block && block.steeringFor !== undefined && block.steeringFor !== null ? 1 : 0
  const request = "requestId" in block ? block.requestId ?? null : null
  const message = "messageId" in block ? block.messageId ?? null : null
  return [block.type, steering, request, message]
}

/** Whether the journal's turn index holds every block as of its last commit. */
function turnIndexed(db: DatabaseSync): boolean {
  return indexedThrough(db, 2)
}

/** Whether the journal's reply index holds every block as of its last commit (`REPLY_INDEX_TABLE`). */
function repliesIndexed(db: DatabaseSync): boolean {
  return indexedThrough(db, 3)
}

/** Whether `progress` row `row`, the revision an index is whole through, is the journal's last commit's. */
function indexedThrough(db: DatabaseSync, row: number): boolean {
  const rows = ThroughRowsSchema.safeParse(db.prepare("SELECT id, revision FROM progress WHERE id IN (1, ?)").all(row)).data ?? []
  const through = rows.find((found) => found.id === row)?.revision
  return through !== undefined && through === rows.find((found) => found.id === 1)?.revision
}

/** Whether the journal has table `name`. */
function hasTable(db: DatabaseSync, name: string): boolean {
  return TablesFoundSchema.parse(db.prepare("SELECT count(*) AS found FROM sqlite_master WHERE type='table' AND name=?").get(name)).found === 1
}

/** Which of the journal's indexes hold every block: a cold open reads a whole one and walks no row for it. */
function indexesWhole(db: DatabaseSync): JournalIndexes {
  return { turns: hasTable(db, "turn_index") && turnIndexed(db), replies: hasTable(db, "reply_index") && repliesIndexed(db) }
}

/** Which of a journal's indexes are whole, at the revision of its last commit. */
export interface JournalIndexState extends JournalIndexes {
  revision: number
}

/**
 * Which of the indexes of the journal at `path` are whole. With its turn index whole, its cold open needs no reader's
 * walk; with its reply index not (a journal a build from before it wrote), a reader builds that one after
 * (`indexReplies`), and the open reads where a reply opened back through its rows in steps meanwhile.
 */
export function journalIndexes(path: string): JournalIndexState {
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      return { ...indexesWhole(db), revision: journalRevision(db) }
    } finally {
      db.close()
    }
  } catch {
    return { turns: false, replies: false, revision: 0 }
  }
}

/** The revision of the journal's last commit (`progress` row 1). */
function journalRevision(db: DatabaseSync): number {
  return ProgressSchema.safeParse(db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision ?? 0
}

/** What a reader's build of a journal's reply index came to (`indexReplies`), at the revision it read. */
export interface ReplyIndexBuild {
  built: boolean
  revision: number
}

/** What a build of the reply index reads, in one read transaction: the lines only where they're to be built. */
function replyIndexRead(db: DatabaseSync) {
  db.exec("BEGIN")
  try {
    const whole = indexesWhole(db)
    return { revision: journalRevision(db), replies: whole.replies, lines: whole.turns && !whole.replies ? replyLines(db) : undefined }
  } finally {
    db.exec("COMMIT")
  }
}

/**
 * Builds the reply index of the open journal `db` when its turn index is whole and its reply index isn't (a journal a
 * build from before it wrote): its lines read in one read transaction (`replyLines`), then written in a short one
 * (`buildReplyIndex`). Not built when either index stands otherwise, when a commit came between, or when the journal
 * can't be written (a read-only file, a full disk): then `built` is false at the revision it read.
 */
export function indexReplies(db: DatabaseSync): ReplyIndexBuild {
  const { revision, replies, lines } = replyIndexRead(db)
  if (!lines) return { built: replies, revision }
  try {
    return { built: buildReplyIndex(db, revision, lines), revision }
  } catch {
    return { built: false, revision }
  }
}

/**
 * `coldScan`, from the turn index and no walk of `blocks`, with the reply index's lines where that one is whole too;
 * undefined for a journal whose turn index doesn't hold every block.
 */
export function readTurnIndex(db: DatabaseSync): ColdScan | undefined {
  const whole = indexesWhole(db)
  if (!whole.turns) return undefined
  const revision = journalRevision(db)
  const last = LastBlockSchema.parse(db.prepare("SELECT max(id) AS last FROM blocks").get()).last
  const appended = db.prepare("SELECT block_id, count(*) AS count FROM block_appends GROUP BY block_id").all().map((value): [number, number] => {
    const row = AppendCountSchema.parse(value)
    return [row.block_id, row.count]
  })
  const turns = db.prepare("SELECT id, type, steering, request, message FROM turn_index ORDER BY id").all().map((row) => TurnRowSchema.parse(row))
  const replies = whole.replies ? db.prepare("SELECT id, type, model, usage, retries FROM reply_index ORDER BY id").all().map((row) => ReplyRowSchema.parse(row)) : undefined
  // Blocks are written by index from the first, so the newest one's id is how many there are: what the walk counted.
  return { revision, count: last === null ? 0 : last + 1, last, appended, turns, ...replies && { replies } }
}

/**
 * Writes the turn index from a walk (`scan`) and marks it whole, when the journal is still as the walk found it and
 * its blocks are numbered from the first with none missing. Returns whether it did.
 */
export function buildTurnIndex(db: DatabaseSync, scan: WalkedScan): boolean {
  if (scan.last !== (scan.count === 0 ? null : scan.count - 1)) return false
  db.exec("BEGIN IMMEDIATE")
  try {
    const revision = ProgressSchema.safeParse(db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision
    if (revision !== scan.revision) {
      db.exec("ROLLBACK")
      return false
    }
    db.exec(`${TURN_INDEX_TABLE}; DELETE FROM turn_index; ${REPLY_INDEX_TABLE}; DELETE FROM reply_index`)
    const put = db.prepare(TURN_INDEX_PUT)
    for (const turn of scan.turns) put.run(turn.id, turn.type, turn.steering, turn.request, turn.message)
    const reply = db.prepare(REPLY_INDEX_PUT)
    for (const row of scan.replies) reply.run(row.id, row.type, row.model, row.usage, row.retries)
    db.prepare(TURN_INDEX_THROUGH).run(scan.revision)
    db.prepare(REPLY_INDEX_THROUGH).run(scan.revision)
    db.exec("COMMIT")
    return true
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK")
    throw error
  }
}

/**
 * The reply index's lines from a walk of `blocks` that reads only what the reply index keeps of each row, for a journal
 * whose turn index is whole and whose reply index isn't (`buildReplyIndex`).
 */
export function replyLines(db: DatabaseSync): ReplyRow[] {
  return db.prepare(REPLY_LINES).all().map((row) => ReplyRowSchema.parse(row))
}

/**
 * Writes the reply index from `lines` (`replyLines`, read at `revision`) and marks it whole, when the journal still
 * stands at that revision. Returns whether it did. The walk ran in a read transaction before; this one only writes the
 * few lines, so a host taking the journal up waits on no walk.
 */
export function buildReplyIndex(db: DatabaseSync, revision: number, lines: readonly ReplyRow[]): boolean {
  db.exec("BEGIN IMMEDIATE")
  try {
    // The revision is the guard: every commit that changes what a block's line says moves it, so lines read before a
    // commit never stand for the blocks after it, nor take the place of an index another reader made whole since.
    if (ProgressSchema.safeParse(db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision !== revision) {
      db.exec("ROLLBACK")
      return false
    }
    db.exec(`${REPLY_INDEX_TABLE}; DELETE FROM reply_index`)
    const reply = db.prepare(REPLY_INDEX_PUT)
    for (const row of lines) reply.run(row.id, row.type, row.model, row.usage, row.retries)
    db.prepare(REPLY_INDEX_THROUGH).run(revision)
    db.exec("COMMIT")
    return true
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK")
    throw error
  }
}

/**
 * What a cold journal's opening reads of every block: how many there are, which have appends, and the ones that begin
 * a turn or name a request, with the revision they were read at. Each is a walk of the whole `blocks` table, most of a
 * 158 MB journal's file: read where the file had left the disk's cache, the count alone held the host's thread 8.6 s.
 * A reader thread makes it (`JournalReaders.scan`), and the opening uses it when the journal still stands at its
 * revision.
 */
export const ColdScanSchema = z.lazy(() => z.object({
  revision: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  last: z.number().int().nullable(),
  appended: z.array(z.tuple([z.number().int(), z.number().int()])),
  turns: z.array(z.object({ id: z.number().int().nonnegative(), type: z.string().nullable(), steering: z.number().int(), request: z.string().nullable(), message: z.string().nullable() })),
  // Absent while the journal's reply index isn't whole: a cold read then reads where a reply opened in steps.
  replies: z.array(ReplyRowSchema).optional(),
}))
export type ColdScan = z.infer<typeof ColdScanSchema>
type ReplyRow = z.infer<typeof ReplyRowSchema>
/** A scan from a walk of every block (`coldScan`), which reads both indexes' lines. */
export type WalkedScan = ColdScan & { replies: ReplyRow[] }

/** `ColdScan` of an open journal, in one read transaction the caller holds. */
export function coldScan(db: DatabaseSync): WalkedScan {
  const revision = ProgressSchema.safeParse(db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision ?? 0
  const counted = BlockCountSchema.parse(db.prepare("SELECT count(*) AS count, max(id) AS last FROM blocks").get())
  const appended = db.prepare("SELECT block_id, count(*) AS count FROM block_appends GROUP BY block_id").all().map((value): [number, number] => {
    const row = AppendCountSchema.parse(value)
    return [row.block_id, row.count]
  })
  // One walk of the blocks for both indexes' lines.
  const turns: z.infer<typeof TurnRowSchema>[] = []
  const replies: z.infer<typeof ReplyRowSchema>[] = []
  for (const value of db.prepare(INDEX_ROWS).iterate()) {
    const row = IndexRowSchema.parse(value)
    if (row.type === "user" || row.type === "provider-turn") turns.push(TurnRowSchema.parse(row))
    else if (row.reply === 1) replies.push(ReplyRowSchema.parse(row))
  }
  return { revision, count: counted.count, last: counted.last, appended, turns, replies }
}

const TURN_ROWS = `SELECT id, json_extract(value,'$.type') AS type, json_extract(value,'$.steeringFor') IS NOT NULL AS steering,
  json_extract(value,'$.requestId') AS request, json_extract(value,'$.messageId') AS message FROM blocks`
/** The blocks with a line in the reply index (`replyRowOf` for one block): one definition for both walks below. */
const HAS_REPLY_LINE = `(type IN ('event', 'unread') OR (type NOT IN ('user', 'provider-turn') AND (model OR usage)))`
/** What a walk reads of each block for the turn index and the reply index, only of the rows either keeps. */
const INDEX_ROWS = `SELECT *, ${HAS_REPLY_LINE} AS reply FROM (SELECT ${REPLY_COLUMNS}, json_extract(value,'$.steeringFor') IS NOT NULL AS steering,
  json_extract(value,'$.requestId') AS request, json_extract(value,'$.messageId') AS message FROM blocks)
  WHERE type IN ('user', 'provider-turn') OR ${HAS_REPLY_LINE} ORDER BY id`
/** What a walk reads of each block for the reply index alone (`replyLines`), only of the rows it keeps. */
const REPLY_LINES = `SELECT * FROM (SELECT ${REPLY_COLUMNS} FROM blocks) WHERE ${HAS_REPLY_LINE} ORDER BY id`
const IndexRowSchema = z.lazy(() => z.object({ id: z.number().int().nonnegative(), type: z.string().nullable(), steering: z.number().int(),
  request: z.string().nullable(), message: z.string().nullable(), model: z.number().int(), usage: z.number().int(), retries: z.number().int(),
  reply: z.number().int().nullable() }))

/**
 * A journal read where it lies, for a window reading a conversation no host holds in memory (`LiveHistoryReader`'s cold
 * views): one read transaction pinned on a read-only connection until `close`, so every page reads the rows as they were
 * when it opened, whatever is written after, and nothing of the conversation is read in. `snapshot` is its metadata and
 * requests with no blocks; a page reads its blocks by index (`at`), each kept for the view's life so a preview and the
 * detail read later are the same entry, and the counts a page carries (`before`) come from an index of the blocks that
 * begin a turn or name a request, made by SQLite once. A journal that keeps its own history needs a resident.
 * A session covering every block can be paged from the record or, for a passive reader, merged with the covered
 * stream here without a writer (`LiveSources.passiveBase`).
 *
 * Reading a 122 MB journal in whole took 1.8 s and 50 to 100 MB of heap, all of it paged out again 15 s later.
 */
export class ColdJournal {
  readonly snapshot: LiveSnapshot
  readonly length: number
  /** Its file as compaction names it (`journalOpened`): a cold view holds it, so nothing compacts it meanwhile. */
  readonly key: string
  readonly #db: DatabaseSync
  readonly #block: ReturnType<DatabaseSync["prepare"]>
  readonly #tail?: ReturnType<DatabaseSync["prepare"]>
  readonly #appended: ReadonlyMap<number, number>
  readonly #read = new Map<number, Entry>()
  #turns: z.infer<typeof TurnRowSchema>[] | undefined
  // The reply index's lines, by block, beside the turn index's (`#turns`): where a reply can open or end. Present only
  // where the journal's reply index holds every block (`ColdScan.replies`), so a block neither names draws on in its
  // reply. Its own lines alone, about one for every five turns: the turn rows are the view's already.
  readonly #bounds?: { ids: number[]; facts: ReplyFacts[] }
  // The replies `repliesOpenedSteps` read, back to `from`: where each opened, the newest block read of it, and the
  // blocks in it that draw nothing; and the blocks it read them for.
  readonly #replies: { from: number; opened: number; to: number; passes: ReadonlySet<number> }[] = []
  readonly #repliesRead: { from: number; lo: number; hi: number }[] = []
  #chars = 0
  readonly #stamp?: string

  private constructor(db: DatabaseSync, key: string, snapshot: LiveSnapshot, length: number, appended: ReadonlyMap<number, number>,
    scan?: Pick<ColdScan, "turns" | "replies">, stamp?: string) {
    this.#stamp = stamp
    this.#db = db
    this.#turns = scan?.turns
    if (scan?.replies)
      this.#bounds = { ids: scan.replies.map((reply) => reply.id), facts: scan.replies.map((reply) => replyFactsOf(reply.type, reply.model, reply.usage, reply.retries)) }
    this.key = key
    this.snapshot = snapshot
    this.length = length
    this.#appended = appended
    this.#block = db.prepare("SELECT value FROM blocks WHERE id=?")
    if (appended.size) this.#tail = appendRows(db, true)
  }

  /** Conversation `id`'s journal under `root`, read cold; undefined when there is none, or it keeps a base. */
  static open(root: string, id: string): ColdJournal | undefined {
    return atOnce(ColdJournal.opening(root, id))
  }

  /** `open` as `Steps`, its requests parsed `ROWS_PER_STEP` at a time: a long Fin's 793 held the loop 73 ms at once. */
  static *opening(root: string, id: string, scanned?: ColdScan, passive = false): Steps<ColdJournal | undefined> {
    const path = join(root, `${id}.sqlite`)
    if (!existsSync(path)) return undefined
    const key = join(realpathSync(root), `${id}.sqlite`)
    // An opener takes away any older close's right to tidy the file, and cancels a compaction waiting for it.
    journalOpened.publish(key)
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      db.exec("BEGIN")
      const metadata = metadataRow(db)
      const base = db.prepare("SELECT value FROM base WHERE id=1").get()
      const stamp = passive ? journalStamp(key) : undefined
      const kept = base !== undefined && RowSchema.parse(base).value !== "null"
      if (!metadata || kept) {
        ColdJournal.#end(db)
        return undefined
      }
      const stored = MetadataSchema.parse(JSON.parse(metadata))
      const revision = ProgressSchema.safeParse(db.prepare("SELECT revision FROM progress WHERE id=1").get()).data?.revision ?? 0
      // What a reader thread read of every block stands while the journal is at the revision it read; one written
      // since is read here, as every one was.
      const scan = scanned?.revision === revision ? scanned : readTurnIndex(db)
      const counted = scan ?? BlockCountSchema.parse(db.prepare("SELECT count(*) AS count, max(id) AS last FROM blocks").get())
      // A passive read can merge a whole, covered record without starting a writer. A fork needs its parent's
      // history, a span may need an older capture, and a hand-off or recovery needs the resident's own checks.
      const source = stored.baseSource
      const control = stored.control
      const binding = control?.bindings.length === 1 ? control.bindings[0] : undefined
      const merge = passive && source && counted.count > 0 && stored.session.id === id && binding &&
        binding.provider === source.harness && binding.id === control?.activeBindingId &&
        !control.ancestry && !control.compactionRecovery && !control.questions?.length && !control.transfers.length &&
        !control.actions?.some(action => action.state.kind === "dispatching") &&
        !control.approvalResponses?.some(response => response.state.kind === "dispatching") &&
        stored.baseSupplied === undefined && baseKeptBecause({ ...stored, base: null, blocks: { length: counted.count } }) === null
      const covered = source && !source.span && (stored.baseCoveredBlocks ?? 0) === counted.count &&
        (stored.baseLiveStart === undefined || merge)
      if ((source && !covered) || (counted.last ?? -1) !== counted.count - 1) {
        ColdJournal.#end(db)
        return undefined
      }
      const { requests, order } = yield* requestRowSteps(db)
      if (order) inOrder(requests, order)
      const harnessTurns = db.prepare("SELECT value FROM harness_turns ORDER BY rowid").all()
        .map((row) => HarnessTurnSchema.parse(JSON.parse(RowSchema.parse(row).value)))
      const appended = new Map<number, number>(scan?.appended)
      if (!scan)
        for (const value of db.prepare("SELECT block_id, count(*) AS count FROM block_appends GROUP BY block_id").all()) {
          const row = AppendCountSchema.parse(value)
          appended.set(row.block_id, row.count)
        }
      const snapshot: LiveSnapshot = {
        ...stored,
        revision: Math.max(stored.revision, revision),
        ...harnessTurns.length && { harnessTurns },
        base: null,
        blocks: [],
        requests,
      }
      return new ColdJournal(db, key, snapshot, counted.count, appended, scan, stamp)
    } catch (error) {
      ColdJournal.#end(db)
      throw error
    }
  }

  static #end(db: DatabaseSync): void {
    if (db.isTransaction) db.exec("ROLLBACK")
    db.close()
  }

  /** A transaction still shows the original rows after a write or file replacement. Only reuse an unchanged one. */
  current(): boolean {
    try {
      return this.#db.isOpen && this.#stamp !== undefined && this.#stamp === journalStamp(this.key)
    } catch {
      return false
    }
  }

  /** The covered stream for one merge. Keep only the merged history in the view once the merge ends. */
  *stream(): Steps<Entry[]> {
    const blocks: Entry[] = []
    for (let at = 0; at < this.length; at++) {
      const entry = this.#entry(at, false)
      if (!entry) throw new Error("A block of the covered stream is missing")
      blocks.push(entry)
      yield
    }
    return blocks
  }

  /** Block `index` as the journal held it when this opened, its appends folded in; the same object each time. */
  at(index: number): Entry | undefined {
    return this.#entry(index, true)
  }

  #entry(index: number, keep: boolean): Entry | undefined {
    if (index < 0 || index >= this.length) return undefined
    const held = this.#read.get(index)
    if (held) return held
    const row = this.#block.get(index)
    if (!row) return undefined
    const value = RowSchema.parse(row).value
    let entry = EntrySchema.parse(JSON.parse(value))
    let chars = value.length
    if (this.#tail && this.#appended.get(index)) {
      for (const stored of this.#tail.all(index)) {
        const row = AppendRowSchema.parse(stored)
        chars += row.value.length + (row.patch?.length ?? 0)
        entry = applyAppend(entry, decodeAppend(row))
      }
    }
    if (keep) {
      this.#read.set(index, entry)
      this.#chars += chars
    }
    return entry
  }

  /**
   * What a page ending at `index` carries of the blocks before it: how many turns begin among those from `covered`
   * (`isTurnStart`), and the requests whose prompt is among them, as `historyPage` counts them over an array.
   */
  before(index: number, covered: number): PageCounts {
    let turnStart = 0
    const earlierRequests: string[] = []
    for (const row of this.#turnRows()) {
      if (row.id >= index) break
      if (row.type === "user" && row.request) earlierRequests.push(row.request)
      if (row.id >= covered && ((row.type === "user" && !row.steering) || row.type === "provider-turn")) turnStart++
    }
    return { turnStart, earlierRequests }
  }

  /**
   * Where the reply the block at `index` draws in opened, read back no further than `from` (`replyOpened`), from what
   * SQLite takes out of each row: its type and whether it names a model, carries usage or retries, which no append
   * changes. Read once (`repliesOpenedSteps`): a page read in steps first finds it read.
   */
  replyOpened(index: number, from: number): number | undefined {
    if (this.#bounds) return this.#indexedReplyOpened(this.#bounds, index, from)
    let reply = this.#replyHolding(index, from)
    if (!reply && !this.#repliesRead.some((read) => read.from === from && read.lo <= index && index < read.hi)) {
      atOnce(this.repliesOpenedSteps(index, index + 1, from))
      reply = this.#replyHolding(index, from)
    }
    return reply && !reply.passes.has(index) ? reply.opened : undefined
  }

  /**
   * `replyOpened` from the reply index: back from `index`, block by block as `replyOpened` goes, but over each run of
   * blocks the index names none of (each draws on in the reply before it, naming no model and carrying no usage) at
   * once, to the line before it. A long reply is a few lines, whatever its rows.
   */
  #indexedReplyOpened(bounds: { ids: number[]; facts: ReplyFacts[] }, index: number, from: number): number | undefined {
    if (index < 0 || index >= this.length) return undefined
    const turns = this.#turns ?? []
    // The newest line before `at` of either index, and what it says of its block.
    const before = (at: number): { id: number; facts: ReplyFacts } | undefined => {
      const reply = lowerBound(bounds.ids, at, (id) => id) - 1
      const turn = lowerBound(turns, at, (row) => row.id) - 1
      const replyId = reply >= 0 ? bounds.ids[reply]! : -1
      const turnId = turn >= 0 ? turns[turn]!.id : -1
      if (replyId < 0 && turnId < 0) return undefined
      if (replyId > turnId) return { id: replyId, facts: bounds.facts[reply]! }
      // A turn row of no type (`TurnRowSchema`) says nothing of a reply: it draws on, as a block neither index names.
      return { id: turnId, facts: turns[turn]!.type === null ? DRAWS_ON : { type: turns[turn]!.type! } }
    }
    const own = before(index + 1)
    let opener = own?.id === index ? own.facts : DRAWS_ON
    if (replyRole(opener) !== "draws") return undefined
    let opened = index
    for (let cursor = index; ;) {
      const line = before(cursor)
      const named = line && line.id >= from ? line.id : from - 1
      // The blocks between it and `cursor` each draw on in the reply: the reply goes back through them unless it opens here.
      if (named < cursor - 1) {
        if (replyGoesBack(opener, DRAWS_ON) !== "continues") return opened
        opened = named + 1
        opener = DRAWS_ON
      }
      if (named < from) return opened
      const earlier = line!.facts
      const goes = replyGoesBack(opener, earlier)
      if (goes === "ends") return opened
      if (goes === "continues") {
        opened = named
        opener = earlier
      }
      cursor = named
    }
  }

  #replyHolding(index: number, from: number) {
    return this.#replies.find((reply) => reply.from === from && reply.opened <= index && index <= reply.to)
  }

  /**
   * Reads where the reply each block from `lo` to before `hi` draws in opened, back no further than `from`, a few rows at
   * a time: the rows from `hi` back to where the reply holding `lo` opened, which for a long reply is many. A reply
   * never reaches back past its turn's start, so the read begins at the newest turn row before `lo`.
   */
  *repliesOpenedSteps(lo: number, hi: number, from: number): Steps<void> {
    // The reply index answers each at once.
    if (this.#bounds) return
    const held = this.#replyHolding(lo, from)
    if ((held && hi - 1 <= held.to) || this.#repliesRead.some((read) => read.from === from && read.lo <= lo && hi <= read.hi)) return
    let bound = from
    for (const row of this.#turnRows()) {
      if (row.id >= lo) break
      if (row.id > bound) bound = row.id
    }
    let reply: { opened: number; to: number; passes: Set<number>; opener: ReplyFacts } | undefined
    let read = 0
    // Its own statement: another read can be in the middle of one between this one's steps.
    for (const value of this.#db.prepare(REPLY_ROWS).iterate(bound, hi - 1)) {
      if (++read % REPLY_ROWS_PER_STEP === 0) yield
      const row = ReplyRowSchema.parse(value)
      const facts: ReplyFacts = { type: row.type, ...row.model && { model: true }, ...row.usage && { usage: true }, ...row.retries && { retries: true } }
      const goes = reply && replyGoesBack(reply.opener, facts)
      if (reply && goes === "passes") reply.passes.add(row.id)
      if (reply && goes !== "ends") {
        if (goes === "continues") Object.assign(reply, { opened: row.id, opener: facts })
        continue
      }
      if (reply) this.#replies.push({ from, opened: reply.opened, to: reply.to, passes: reply.passes })
      reply = undefined
      if (row.id < lo) break
      if (replyRole(facts) === "draws") reply = { opened: row.id, to: row.id, passes: new Set(), opener: facts }
    }
    if (reply) this.#replies.push({ from, opened: reply.opened, to: reply.to, passes: reply.passes })
    this.#repliesRead.push({ from, lo, hi })
  }

  /**
   * The blocks from `covered` that open a turn as `thread_history` numbers them (`opensTurn`: a person's prompt or a
   * turn its harness began, not a steer, nor a chunk continuing the message before it), in order. A search that reads
   * only the newest turns numbers them from here, as `read` would.
   */
  turnOpeners(covered: number): number[] {
    const opens: number[] = []
    let previous: z.infer<typeof TurnRowSchema> | undefined
    for (const row of this.#turnRows()) {
      const prompt = row.type === "user" && !row.steering
      const chunk = prompt && previous?.type === "user" && previous.id === row.id - 1 && row.message !== null && row.message === previous.message
      if (row.id >= covered && (row.type === "provider-turn" || (prompt && !chunk))) opens.push(row.id)
      previous = row
    }
    return opens
  }

  /** The blocks from `from` that are a prompt and not a steer, with the request each names, by the turn index: the prompt index reads only these rows. */
  promptRows(from: number): { index: number; request: string | null }[] {
    return this.#turnRows().flatMap((row) => row.id >= from && row.type === "user" && !row.steering ? [{ index: row.id, request: row.request }] : [])
  }

  /** About what the blocks read so far weigh, for the views' budget. */
  get chars(): number {
    return this.#chars
  }

  /** Ends the read transaction and the connection; a view let go calls it once. */
  close(): void {
    if (!this.#db.isOpen) return
    ColdJournal.#end(this.#db)
  }

  #turnRows(): z.infer<typeof TurnRowSchema>[] {
    if (this.#turns) return this.#turns
    // One scan of the blocks, whatever order a row's keys are in: a probe for that first was a second whole scan, about
    // 40 ms more a call on a 117 MB journal (pr-review, 2026-11-16).
    const rows = this.#db.prepare(`${TURN_ROWS} ${TURN_ROWS_WHERE}`).all()
    this.#turns = rows.map((row) => TurnRowSchema.parse(row))
    return this.#turns
  }
}

const SnapshotRequestRowSchema = z.lazy(() => z.object({ status: z.string(), at: z.number().nullable(), snapshots: z.string().nullable() }))
/** The parts of a journal's metadata its settlement reads, taken out by SQLite (`settlementFacts`). */
const SettlementFactsSchema = z.lazy(() => z.object({ cwd: z.string(), status: z.string(), questions: z.number().nullable(), recovery: z.string().nullable(), transfers: z.string().nullable() }))
/** What `transferDue` reads of a transfer: whether one waits to go again. */
const TransferDueSchema = z.lazy(() => z.array(z.object({ state: z.object({ kind: z.string() }), retry: z.object({ at: z.number() }).optional() })))

/**
 * A journal's folder, and whether its own work is unfinished (a question, a recovery, a transfer due, or a status not
 * at rest), as `journalSummary` would say, from the few fields that say it: settlement parsed and checked each changed
 * journal's whole metadata, its model options put back, for these. A native or reconciling recovery is kept as
 * `pendingCompactionRecovery` (`controlRow`), which the control's schema reads back as the recovery.
 */
function settlementFacts(db: DatabaseSync) {
  const row = db.prepare(`SELECT json_extract(value, '$.session.cwd') AS cwd, json_extract(value, '$.session.status') AS status,
    json_array_length(value, '$.control.questions') AS questions, coalesce(json_extract(value, '$.control.pendingCompactionRecovery'), json_extract(value, '$.control.compactionRecovery')) AS recovery,
    json_extract(value, '$.control.transfers') AS transfers FROM metadata WHERE id=1`).get()
  if (!row) throw new Error("Conversation metadata is unavailable.")
  const facts = SettlementFactsSchema.parse(row)
  const recovery = facts.recovery === null ? undefined : CompactionRecoverySchema.parse(JSON.parse(facts.recovery))
  const transfers = facts.transfers === null ? [] : TransferDueSchema.parse(JSON.parse(facts.transfers))
  const transferDue = recovery?.state.kind === "reconcile" || transfers.some((transfer) => transfer.state.kind === "queued" && transfer.retry)
  return { cwd: facts.cwd, busy: Boolean(facts.questions) || compactionPending(recovery) || transferDue || !["ready", "failed", "closed"].includes(facts.status) }
}

/** Only request status/checkpoint metadata, never transcript content or request text. */
export function storedSnapshotSettlement(root: string, elsewhere: (id: string) => boolean = () => false): SnapshotSettlement {
  return atOnce(snapshotSettlementSteps(root, elsewhere, new Map()))
}
export function readSnapshotSettlement(root: string, elsewhere: (id: string) => boolean = () => false): Promise<SnapshotSettlement> {
  return inSlices(snapshotSettlementSteps(root, elsewhere, new Map()))
}

/** The rewind points one conversation's turns name. */
interface TurnPoints {
  /** Each point, with when the turn naming it went. */
  named: [id: string, at: number][]
  /** Those of requests not settled: one running, or one nobody can say arrived, is still rewound to its start. */
  open: string[]
  /** Those of the newest turn that has any: what an open question, a recovery or a transfer due goes on from. */
  last: string[]
}

/** What one journal says of its checkpoints, as its files stood (`stamp`). */
interface JournalSettlement extends TurnPoints {
  stamp: string
  /** The conversation's folder, resolved, before it's looked for on disk; absent when not even it could be read. */
  cwd?: string
  /** Its own work is unfinished: a question, a recovery, a transfer, or a status not at rest. */
  busy: boolean
  failed: boolean
}

const SETTLED_REQUESTS = new Set(["completed", "failed", "interrupted", "canceled"])

function turnPoints() {
  const points: TurnPoints = { named: [], open: [], last: [] }
  let newest = Number.NEGATIVE_INFINITY
  return {
    points,
    add(status: string, at: number, snapshots: RunSnapshots | undefined) {
      const ids = [snapshots?.before, snapshots?.after].flatMap((boundary) => boundary?.kind === "ready" ? [boundary.snapshot.id] : [])
      if (!ids.length) return
      for (const id of ids) points.named.push([id, at])
      if (!SETTLED_REQUESTS.has(status)) points.open.push(...ids)
      if (at >= newest) {
        newest = at
        points.last = ids
      }
    },
  }
}

/** The points of a conversation held in memory, read once for each state of its requests (never changed in place). */
const residentPoints = new WeakMap<readonly LiveRequest[], TurnPoints>()
function pointsOf(requests: readonly LiveRequest[]): TurnPoints {
  let known = residentPoints.get(requests)
  if (!known) {
    const turns = turnPoints()
    for (const request of requests) turns.add(request.status, request.dispatchedAt ?? request.createdAt ?? 0, request.snapshots)
    known = turns.points
    residentPoints.set(requests, known)
  }
  return known
}

/**
 * The rewind budget's settlement evidence, read again only from journals whose files changed since the last read.
 * Every read had opened every journal and parsed every request's checkpoints (367 journals, about a second of the
 * host's thread on one Mac), and the budget read it once a pass and again before each checkpoint it evicted.
 */
export class SnapshotSettlementReader {
  readonly #root: string
  readonly #elsewhere: (id: string) => boolean
  readonly #resident: (id: string) => readonly LiveRequest[] | undefined
  readonly #known = new Map<string, JournalSettlement>()
  /**
   * `resident`: the requests of a conversation this host holds in memory. It's asked there, never its journal: memory
   * is what the journal is written from, and read again at every pass as its turns wrote, 30 Fins at work kept 3.8 s
   * of a 245 s bench's thread opening their journals (2026-12-03).
   */
  constructor(root: string, elsewhere: (id: string) => boolean = () => false, resident: (id: string) => readonly LiveRequest[] | undefined = () => undefined) {
    this.#root = root
    this.#elsewhere = elsewhere
    this.#resident = resident
  }
  /** Each journal's files are stamped off the host's thread first (`journalStamps`), then read a slice at a time. */
  async read(): Promise<SnapshotSettlement> {
    const listed = await journalStamps(this.#root)
    return inSlices(snapshotSettlementSteps(this.#root, this.#elsewhere, this.#known, this.#resident, listed))
  }
}

/** How many journals' files are stamped at once (`journalStamps`). */
const STAMPS_AT_ONCE = 32

/**
 * Every journal under `root` and its files' stamp (`journalStamp`), read with the file system's own threads: two
 * `statSync` calls a journal, 2,343 journals a pass, had held the host's (2026-12-20). Undefined when `root` is gone;
 * a journal whose stamp couldn't be read is stamped where it's read instead. A stamp read before its journal is, and
 * changed since, only reads it again at the next pass.
 */
async function journalStamps(root: string): Promise<{ names: string[]; stamps: Map<string, string> } | undefined> {
  let names: string[]
  try {
    names = (await readdir(root)).filter((name) => name.endsWith(".sqlite"))
  } catch {
    return undefined
  }
  const part = async (file: string) => {
    const info = await stat(file, { bigint: true }).catch(() => undefined)
    return info ? `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : "-"
  }
  const stamps = new Map<string, string>()
  for (let from = 0; from < names.length; from += STAMPS_AT_ONCE) {
    await Promise.all(names.slice(from, from + STAMPS_AT_ONCE).map(async (name) => {
      const path = join(root, name)
      const [database, log] = await Promise.all([part(path), part(`${path}-wal`)])
      stamps.set(name, `${database}/${log}`)
    }))
  }
  return { names, stamps }
}

/** A journal's files as they stand: any write changes its write-ahead log, a checkpoint its database. */
function journalStamp(path: string): string {
  const part = (file: string) => {
    const info = statSync(file, { bigint: true, throwIfNoEntry: false })
    return info ? `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : "-"
  }
  return `${part(path)}/${part(`${path}-wal`)}`
}

function* journalSettlement(path: string, stamp: string): Steps<JournalSettlement> {
  let cwd: string | undefined
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    const turns = turnPoints()
    let busy: boolean
    try {
      const facts = settlementFacts(db)
      cwd = resolve(facts.cwd)
      busy = facts.busy
      for (const row of db.prepare(`SELECT json_extract(value, '$.status') AS status, coalesce(json_extract(value, '$.dispatchedAt'), json_extract(value, '$.createdAt')) AS at,
        json_extract(value, '$.snapshots') AS snapshots FROM requests`).all()) {
        yield
        const { status, at, snapshots } = SnapshotRequestRowSchema.parse(row)
        if (snapshots) turns.add(status, at ?? 0, RunSnapshotsSchema.parse(JSON.parse(snapshots)))
      }
    } finally { db.close() }
    return { stamp, cwd, busy, ...turns.points, failed: false }
  } catch {
    // No partial IDs from a failed journal become settlement evidence.
    hostWarn("checkpoints", "A conversation's rewind evidence is unavailable; retaining its unproven checkpoints.")
    return { stamp, ...(cwd !== undefined && { cwd }), busy: true, named: [], open: [], last: [], failed: true }
  }
}

/** The checkpoints' scope of a conversation in `cwd`: its folder with links resolved, or as it was named once gone. */
function settlementScope(cwd: string): string {
  try {
    return realpathSync(cwd)
  } catch {
    // A deleted cwd still holds its original scope; it is not a global evidence failure.
    return cwd
  }
}

/** `listed`: the journals and their stamps as `journalStamps` read them; read here, on the thread, when absent. */
function* snapshotSettlementSteps(root: string, elsewhere: (id: string) => boolean, known: Map<string, JournalSettlement>, resident: (id: string) => readonly LiveRequest[] | undefined = () => undefined,
  listed?: { names: string[]; stamps: Map<string, string> }): Steps<SnapshotSettlement> {
  const named = new Map<string, number>(), held = new Set<string>(), unread: string[] = [], read = new Map<string, boolean>()
  const taken = (id: string, points: TurnPoints, busy: boolean) => {
    read.set(id, points.named.length > 0)
    for (const [point, at] of points.named) if (at >= (named.get(point) ?? 0)) named.set(point, at)
    for (const point of points.open) held.add(point)
    // One that goes on elsewhere may come back to its last turn here.
    if (busy || elsewhere(id)) for (const point of points.last) held.add(point)
  }
  let valid = true, failed = false
  try {
    const names = listed?.names ?? (existsSync(root) ? readdirSync(root).filter((name) => name.endsWith(".sqlite")) : [])
    const present = new Set(names)
    for (const name of known.keys()) if (!present.has(name)) known.delete(name)
    for (const name of names) {
      const id = name.slice(0, -7), path = join(root, name)
      const requests = resident(id)
      if (requests) taken(id, pointsOf(requests), true)
      else {
        let journal = known.get(name)
        try {
          const stamp = listed?.stamps.get(name) ?? journalStamp(path)
          if (journal?.stamp !== stamp) {
            known.delete(name)
            const before = journal?.cwd
            journal = yield* journalSettlement(path, stamp)
            if (journal.failed && before !== undefined) journal.cwd ??= before
            known.set(name, journal)
          }
        } catch {
          known.delete(name)
          journal = { ...(journal?.cwd !== undefined && { cwd: journal.cwd }), stamp: "", busy: true, named: [], open: [], last: [], failed: true }
          hostWarn("checkpoints", "A conversation's rewind evidence is unavailable; retaining its unproven checkpoints.")
        }
        if (!journal.failed) taken(id, journal, journal.busy)
        else {
          failed = true
          if (journal.cwd !== undefined) unread.push(settlementScope(journal.cwd))
        }
      }
      yield
    }
  } catch { valid = false }
  // A store of rewind points beside no journal at all is one whose journals aren't where they were.
  return { valid, named, held, unread, read, complete: valid && !failed && read.size > 0 }
}

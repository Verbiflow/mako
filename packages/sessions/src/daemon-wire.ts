import { LinkFormSchema, ReceivedRecordsSchema, ReceivingSessionSchema, RecordsLinkSchema, type LinkForm, SentRecordsSchema, StagedRecordsSchema, type ReceivedRecords, type ReceivingSession, type RecordsLink, type SentRecords, type StagedRecords } from "./record-sync.js"
import { CopyPageSchema, type CopyPage } from "./reading-copies.js"
import { CatalogSyncStatusSchema, ColdOutcomeSchema, HELD_QUERY_MOST, HeldQuerySchema, HeldVerdictSchema, SYNC_SCOPE_MOST, SyncScopeSchema, SyncScopeSessionSchema, SyncTierSchema, emptyTier, type CatalogSyncStatus, type ColdOutcome, type HeldQuery, type HeldVerdict, type SyncScope, type SyncTier, type TierCount } from "./scoped-uploads.js"
import { z } from "zod"
import {
  ThreadRefSchema,
  UnreadRecordSchema,
} from "./thread-schema.js"
import { EntrySchema, type Entry } from "./entries.js"
import { EntryOriginalSchema, type EntryOriginal } from "./record-original.js"
import type {
  Thread,
  ThreadPage,
  ThreadRef,
  UnreadRecord,
} from "./format.js"
import { ChildTranscriptsSchema, type ChildTranscripts } from "./children.js"
import { KeptRestoreSchema, type KeptRestore } from "./kept-restore.js"
import { ForeignWritesSchema, InstalledReadingSchema, type ForeignWrites, type InstalledReading } from "./record-writers.js"

export { LineAssembler } from "./line-assembler.js"

export interface DaemonStats {
  pid: number
  startedAt: number
  sessions: number
  version: number
  /** The entry script this daemon runs; a client from another build retires it. */
  script?: string
  /** Reader code, native roots, archive and runtime identity. */
  catalogIdentity?: string
  /** The Node runtime executing that script. */
  runtime?: string
  rss?: number
  heapUsed?: number
  eventLoopP99Ms?: number
  clients?: number
  fullScans?: number
  watchers?: number
  observations?: number
  cpuUserMicros?: number
  cpuSystemMicros?: number
}

type JsonScalar = boolean | number | string | null
type JsonValue = JsonScalar | JsonRecord | JsonValue[]

export interface JsonRecord {
  [key: string]: JsonValue | undefined
}

export type DaemonRequestFrame =
  | { id: number; op: "ping" }
  | { id: number; op: "list"; cwd?: string; harness?: string; saved?: boolean }
  | { id: number; op: "open"; path: string }
  | {
      id: number
      op: "page"
      path: string
      before?: number
      limit?: number
      toolOutput?: number
      maxChars?: number
      preview?: boolean
      stale?: boolean
      asOf?: number
    }
  | { id: number; op: "entry"; path: string; entry: string }
  | { id: number; op: "original"; path: string; entry: string }
  | { id: number; op: "children"; path: string }
  | { id: number; op: "hold"; path: string }
  /** `installed`: the version of the harness here, which the restore gate compares with the records' writers (`restoreGate`). */
  | { id: number; op: "restore"; path: string; installed?: string | InstalledReading | null }
  /** Writes to the session no launch of Mako's made, for the rule Mako's own build resumes it in place by (`SessionCatalog.foreignWrites`). */
  | { id: number; op: "foreign"; path: string }
  /** `reloads`: the client takes a `reload` event, where a follow would otherwise read a large session whole in the daemon. */
  | { id: number; op: "follow"; path: string; fromByte: number; reloads?: true }
  | { id: number; op: "unfollow"; path?: string }
  | { id: number; op: "retire" }
  /** Where the store's records are kept in step (`SessionCatalog.syncRecords`); null stops. */
  | { id: number; op: "records"; link: RecordsLink | null }
  /** Where this device's reading copies go (`SessionCatalog.syncCopies`); null stops them. */
  | { id: number; op: "copies"; link: RecordsLink | null }
  /** Where this device's originals go (`SessionCatalog.syncOriginals`); null stops them. */
  | { id: number; op: "originals"; link: RecordsLink | null }
  /** Which Sessions it keeps in the account, most wanted first: copies and originals (`SessionCatalog.scopeSync`). */
  | { id: number; op: "sync-scope"; scope: SyncScope }
  /** How its sync stands (`SessionCatalog.syncStatus`). */
  | { id: number; op: "sync-status" }
  /** Whether the account holds each Session whole, verified by hash (`SessionCatalog.verifyHeld`). */
  | { id: number; op: "verify-held"; sessions: HeldQuery[] }
  /** Cold records: which Sessions' records may go from this Mac, and with `evict`, they go (`SessionCatalog.evictCold`). */
  | { id: number; op: "cold-records"; sessions: HeldQuery[]; evict: boolean }
  /** Sends sessions' records to a remote store now (`SessionCatalog.sendRecords`). */
  | { id: number; op: "send-records"; link: RecordsLink; paths: string[] }
  /** Takes sessions' records from a remote store into their harnesses' stores here (`SessionCatalog.receiveRecords`). */
  | { id: number; op: "receive-records"; link: RecordsLink; sessions: ReceivingSession[]; installed: Record<string, InstalledReading | null>; keepOutdated?: boolean }
  /** Pulls sessions' records from a remote store into this one ahead of a move (`SessionCatalog.stageRecords`). */
  | { id: number; op: "stage-records"; link: RecordsLink; sessions: ReceivingSession[] }
  /** A page of the copy another device keeps of a Session, at its records in the account (`SessionCatalog.copyPage`). */
  | { id: number; op: "copy-page"; link: RecordsLink; harness: string; nativeId: string; before?: number; limit: number }

export type DaemonResponseFrame =
  | {
      id: number
      ok: true
      result:
        | DaemonStats
        | ThreadRef[]
        | Thread
        | ThreadPage
        | Entry
        | EntryOriginal
        | ChildTranscripts
        | KeptRestore
        | ForeignWrites
        | SentRecords[]
        | ReceivedRecords[]
        | StagedRecords[]
        | CopyPage
        | CatalogSyncStatus
        | HeldVerdict[]
        | ColdOutcome[]
        | boolean
        | null
    }
  | { id: number; ok: false; error: string }

export type DaemonEvent =
  | { event: "added" | "updated"; ref: ThreadRef }
  | { event: "removed"; path: string }
  | {
      event: "entries"
      path: string
      entries: Entry[]
      replace: boolean
      replaceFrom?: number
    }
  /** A follow that asked for `reloads` ended: page the session again and follow it from there. */
  | { event: "reload"; path: string }
  /** A link's token is due or was refused (`LinkCredential`): send that link again, renewed. */
  | { event: "link-due"; form: LinkForm }

type DaemonServerFrame = DaemonResponseFrame | DaemonEvent

interface PendingBase {
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface PingPending extends PendingBase {
  kind: "ping"
  resolve: (stats: DaemonStats) => void
}

interface ListPending extends PendingBase {
  kind: "list"
  resolve: (refs: ThreadRef[]) => void
}

interface OpenPending extends PendingBase {
  kind: "open"
  resolve: (thread: Thread | null) => void
}

interface PagePending extends PendingBase {
  kind: "page"
  resolve: (page: ThreadPage | null) => void
}

interface EntryPending extends PendingBase {
  kind: "entry"
  resolve: (entry: Entry | null) => void
}

interface OriginalPending extends PendingBase {
  kind: "original"
  resolve: (original: EntryOriginal | null) => void
}

interface ChildrenPending extends PendingBase {
  kind: "children"
  resolve: (children: ChildTranscripts | null) => void
}

interface HoldPending extends PendingBase {
  kind: "hold"
  resolve: (held: boolean) => void
}

interface RestorePending extends PendingBase {
  kind: "restore"
  resolve: (restored: KeptRestore) => void
}

interface ForeignPending extends PendingBase {
  kind: "foreign"
  resolve: (foreign: ForeignWrites | null) => void
}

interface SendRecordsPending extends PendingBase {
  kind: "send-records"
  resolve: (sent: SentRecords[]) => void
}

interface ReceiveRecordsPending extends PendingBase {
  kind: "receive-records"
  resolve: (received: ReceivedRecords[]) => void
}

interface StageRecordsPending extends PendingBase {
  kind: "stage-records"
  resolve: (staged: StagedRecords[]) => void
}

interface CopyPagePending extends PendingBase {
  kind: "copy-page"
  resolve: (page: CopyPage | null) => void
}

interface SyncStatusPending extends PendingBase {
  kind: "sync-status"
  resolve: (status: CatalogSyncStatus) => void
}

interface VerifyHeldPending extends PendingBase {
  kind: "verify-held"
  resolve: (verdicts: HeldVerdict[]) => void
}

interface ColdRecordsPending extends PendingBase {
  kind: "cold-records"
  resolve: (outcomes: ColdOutcome[]) => void
}

interface AckPending extends PendingBase {
  kind: "ack"
  resolve: () => void
}

export type PendingRequest =
  | PingPending
  | ListPending
  | OpenPending
  | PagePending
  | EntryPending
  | OriginalPending
  | ChildrenPending
  | HoldPending
  | RestorePending
  | ForeignPending
  | SendRecordsPending
  | ReceiveRecordsPending
  | StageRecordsPending
  | CopyPagePending
  | SyncStatusPending
  | VerifyHeldPending
  | ColdRecordsPending
  | AckPending

export type ParsedDaemonResponse =
  | { kind: "ping"; pending: PingPending; result: DaemonStats }
  | { kind: "list"; pending: ListPending; result: ThreadRef[] }
  | { kind: "open"; pending: OpenPending; result: Thread | null }
  | { kind: "page"; pending: PagePending; result: ThreadPage | null }
  | { kind: "entry"; pending: EntryPending; result: Entry | null }
  | { kind: "original"; pending: OriginalPending; result: EntryOriginal | null }
  | { kind: "children"; pending: ChildrenPending; result: ChildTranscripts | null }
  | { kind: "hold"; pending: HoldPending; result: boolean }
  | { kind: "restore"; pending: RestorePending; result: KeptRestore }
  | { kind: "foreign"; pending: ForeignPending; result: ForeignWrites | null }
  | { kind: "send-records"; pending: SendRecordsPending; result: SentRecords[] }
  | { kind: "receive-records"; pending: ReceiveRecordsPending; result: ReceivedRecords[] }
  | { kind: "stage-records"; pending: StageRecordsPending; result: StagedRecords[] }
  | { kind: "copy-page"; pending: CopyPagePending; result: CopyPage | null }
  | { kind: "sync-status"; pending: SyncStatusPending; result: CatalogSyncStatus }
  | { kind: "verify-held"; pending: VerifyHeldPending; result: HeldVerdict[] }
  | { kind: "cold-records"; pending: ColdRecordsPending; result: ColdOutcome[] }
  | { kind: "ack"; pending: AckPending }
  | { kind: "error"; pending: PendingRequest; error: Error }

export function serializeDaemonFrame(
  frame: DaemonRequestFrame | DaemonServerFrame
): string {
  return `${JSON.stringify(frame)}\n`
}

/**
 * The sync tiers of an earlier build, whose window was 30 days: its `month` reads as this build's `week`, the oldest
 * tier it orders and counts. One daemon serves whichever build's host is let in (`daemonIsForeign` keeps other builds
 * apart; this is for the moment they meet anyway), so a scope it sent still goes up, in its order.
 */
const EARLIER_TIERS = { month: "week" } as const satisfies Record<string, SyncTier>
const SyncTierWireSchema = z.lazy(() => z.union([SyncTierSchema, z.enum(["month"]).transform((tier): SyncTier => EARLIER_TIERS[tier])]))
const SyncScopeWireSchema = SyncScopeSchema.extend({
  sessions: z.array(SyncScopeSessionSchema.extend({ tier: SyncTierWireSchema })).max(SYNC_SCOPE_MOST),
})

/**
 * A sync status as the wire carries it: with an empty `month` beside this build's tiers, which an earlier build's host
 * requires to read the status at all. This build's reader drops it (`CatalogSyncStatusSchema` keeps only its tiers).
 */
export function syncStatusOnWire(status: CatalogSyncStatus): CatalogSyncStatus & { tiers: { month: TierCount } } {
  return { ...status, tiers: { ...status.tiers, month: emptyTier() } }
}

/**
 * What can be read of a request `parseDaemonRequest` refused: its id, to answer, its op, to say which, and why, in the
 * words of the check that failed. An op this build doesn't know comes from another build; a known op whose arguments
 * don't read names the field. On 2026-12-07 every refusal said "it may come from another Mako build" while the host and
 * its daemon were one build: the cloud's connection tokens had grown past the link's length limit, and the guess sent
 * the search to the wrong place.
 */
export interface RefusedRequest {
  id: number | undefined
  op: string | undefined
  why: string
}

export function refusedRequest(raw: string): RefusedRequest {
  const record = parseJsonRecord(raw)
  if (!record) return { id: undefined, op: undefined, why: "it isn't a JSON object" }
  const number = readNumber(record, "id")
  const id = number !== undefined && Number.isInteger(number) && number >= 0 ? number : undefined
  const op = readString(record, "op")
  if (id === undefined || !op) return { id, op, why: "it carries no request id or op" }
  if (!isDaemonOp(op)) return { id, op, why: "this build has no such request: it comes from another Mako build" }
  const schema = REQUEST_ARGUMENTS.get(op)
  const issue = schema?.safeParse(record).error?.issues[0]
  // Zod's messages say what was expected, never the value: a link's credential stays out of the log.
  return { id, op, why: issue ? `${issue.path.join(".") || "its arguments"}: ${issue.message}` : "its arguments don't read" }
}

export function parseJsonRecord(raw: string): JsonRecord | null {
  try {
    const value: JsonValue = JSON.parse(raw)
    return isJsonRecord(value) ? value : null
  } catch {
    return null
  }
}

export function readDaemonFrameId(record: JsonRecord): number | undefined {
  return readNumber(record, "id")
}

const SentRecordsList = z.lazy(() => z.array(SentRecordsSchema))
const ReceivedRecordsList = z.lazy(() => z.array(ReceivedRecordsSchema))
const StagedRecordsList = z.lazy(() => z.array(StagedRecordsSchema))
const UnreadRecordList = z.lazy(() => z.array(UnreadRecordSchema))
/** The record operations' arguments, each schema made once: one built per request compiles anew each time. */
const SendRecordsSchema = z.lazy(() => z.object({ link: RecordsLinkSchema, paths: z.array(z.string().min(1)) }))
const ReceiveRecordsSchema = z.lazy(() => z.object({
  link: RecordsLinkSchema,
  sessions: z.array(ReceivingSessionSchema),
  installed: z.record(z.string(), InstalledReadingSchema.nullable()),
  /** A session the build here may not read stays kept and refuses nothing (`SessionCatalog.receiveRecords`). */
  keepOutdated: z.boolean().optional(),
}))
const StageRecordsSchema = z.lazy(() => z.object({ link: RecordsLinkSchema, sessions: z.array(ReceivingSessionSchema) }))
const VerifyHeldRequest = z.lazy(() => z.object({ sessions: z.array(HeldQuerySchema).max(HELD_QUERY_MOST) }))
const HeldVerdictList = z.lazy(() => z.array(HeldVerdictSchema))
const ColdRecordsRequest = z.lazy(() => z.object({ sessions: z.array(HeldQuerySchema).max(HELD_QUERY_MOST), evict: z.boolean() }))
const ColdOutcomeList = z.lazy(() => z.array(ColdOutcomeSchema))
const CopyPageRequest = z.lazy(() => z.object({ link: RecordsLinkSchema, harness: z.string().min(1), nativeId: z.string().min(1), before: z.number().int().nonnegative().optional(), limit: z.number().int().positive().max(1_000) }))

/** Every op this build reads: one outside it is another build's (`refusedRequest`). */
const DAEMON_OPS = {
  ping: true, list: true, open: true, page: true, entry: true, original: true, children: true, hold: true, restore: true, foreign: true,
  follow: true, unfollow: true, retire: true, records: true, copies: true, originals: true, "sync-scope": true,
  "sync-status": true, "verify-held": true, "cold-records": true, "send-records": true, "receive-records": true,
  "stage-records": true, "copy-page": true,
} as const satisfies Record<DaemonRequestFrame["op"], true>

function isDaemonOp(op: string): op is DaemonRequestFrame["op"] {
  return Object.hasOwn(DAEMON_OPS, op)
}

const LinkArgument = z.lazy(() => z.object({ link: RecordsLinkSchema.nullable() }))
/** The arguments of the ops `parseDaemonRequest` reads by schema, checked again to say why one was refused. */
const REQUEST_ARGUMENTS = new Map<DaemonRequestFrame["op"], z.ZodType>([
  ["records", LinkArgument],
  ["copies", LinkArgument],
  ["originals", LinkArgument],
  ["sync-scope", z.lazy(() => z.object({ scope: SyncScopeWireSchema }))],
  ["verify-held", VerifyHeldRequest],
  ["cold-records", ColdRecordsRequest],
  ["send-records", SendRecordsSchema],
  ["receive-records", ReceiveRecordsSchema],
  ["stage-records", StageRecordsSchema],
  ["copy-page", CopyPageRequest],
])

/**
 * Every schema this wire reads a frame with, both ways, and the ops it knows: what `protocol-fingerprint.json` hashes
 * against `PROTOCOL_VERSION`. The ops read field by field (`page`, `follow`) aren't in it; their fields are typed above.
 */
export function daemonWireSurface() {
  return {
    ops: Object.keys(DAEMON_OPS).sort(),
    requests: Object.fromEntries(REQUEST_ARGUMENTS),
    answers: {
      ThreadRefSchema, EntrySchema, EntryOriginalSchema, ChildTranscriptsSchema, KeptRestoreSchema, SentRecordsList, ReceivedRecordsList,
      StagedRecordsList, CopyPageSchema, CatalogSyncStatusSchema, HeldVerdictList, ColdOutcomeList, UnreadRecordList, InstalledReadingSchema, ForeignWritesSchema,
    },
    events: { LinkFormSchema },
    limits: { SYNC_SCOPE_MOST, HELD_QUERY_MOST },
  }
}

export function parseDaemonRequest(raw: string): DaemonRequestFrame | null {
  const record = parseJsonRecord(raw)
  if (!record) return null
  const id = readNumber(record, "id")
  const op = readString(record, "op")
  if (id === undefined || !Number.isInteger(id) || id < 0 || !op) return null
  switch (op) {
    case "ping":
      return { id, op }
    case "list":
      return {
        id,
        op,
        cwd: readString(record, "cwd"),
        harness: readString(record, "harness"),
        ...(readBoolean(record, "saved") === true && { saved: true }),
      }
    case "open": {
      const path = readString(record, "path")
      return path ? { id, op, path } : null
    }
    case "page": {
      const path = readString(record, "path")
      const before = readNumber(record, "before")
      const limit = readNumber(record, "limit")
      const toolOutput = readNumber(record, "toolOutput")
      const maxChars = readNumber(record, "maxChars")
      const preview = readBoolean(record, "preview")
      const stale = readBoolean(record, "stale")
      return path ? { id, op, path, before, limit, toolOutput, maxChars, preview, stale } : null
    }
    case "entry":
    case "original": {
      const path = readString(record, "path")
      const entry = readString(record, "entry")
      return path && entry ? { id, op, path, entry } : null
    }
    case "children":
    case "hold":
    case "foreign": {
      const path = readString(record, "path")
      return path ? { id, op, path } : null
    }
    case "restore": {
      const path = readString(record, "path")
      if (!path) return null
      const reading = InstalledReadingSchema.safeParse(record.installed)
      const installed = record.installed === null ? null : reading.success ? reading.data : readString(record, "installed")
      return installed === undefined ? { id, op, path } : { id, op, path, installed }
    }
    case "follow": {
      const path = readString(record, "path")
      const fromByte = readNumber(record, "fromByte")
      if (!path || fromByte === undefined || fromByte < 0) return null
      return readBoolean(record, "reloads") === true ? { id, op, path, fromByte, reloads: true } : { id, op, path, fromByte }
    }
    case "unfollow":
      return { id, op, path: readString(record, "path") }
    case "retire":
      return { id, op }
    case "records": {
      if (record.link === null) return { id, op, link: null }
      const link = RecordsLinkSchema.safeParse(record.link)
      return link.success ? { id, op, link: link.data } : null
    }
    case "copies": {
      if (record.link === null) return { id, op, link: null }
      const link = RecordsLinkSchema.safeParse(record.link)
      return link.success ? { id, op, link: link.data } : null
    }
    case "originals": {
      if (record.link === null) return { id, op, link: null }
      const link = RecordsLinkSchema.safeParse(record.link)
      return link.success ? { id, op, link: link.data } : null
    }
    case "sync-scope": {
      const scope = SyncScopeWireSchema.safeParse(record.scope)
      return scope.success ? { id, op, scope: scope.data } : null
    }
    case "sync-status":
      return { id, op }
    case "verify-held": {
      const parsed = VerifyHeldRequest.safeParse(record)
      return parsed.success ? { id, op, sessions: parsed.data.sessions } : null
    }
    case "cold-records": {
      const parsed = ColdRecordsRequest.safeParse(record)
      return parsed.success ? { id, op, sessions: parsed.data.sessions, evict: parsed.data.evict } : null
    }
    case "send-records": {
      const parsed = SendRecordsSchema.safeParse(record)
      return parsed.success ? { id, op, ...parsed.data } : null
    }
    case "receive-records": {
      const parsed = ReceiveRecordsSchema.safeParse(record)
      return parsed.success ? { id, op, ...parsed.data } : null
    }
    case "stage-records": {
      const parsed = StageRecordsSchema.safeParse(record)
      return parsed.success ? { id, op, ...parsed.data } : null
    }
    case "copy-page": {
      const parsed = CopyPageRequest.safeParse(record)
      if (!parsed.success) return null
      const { before, ...rest } = parsed.data
      return before === undefined ? { id, op, ...rest } : { id, op, ...rest, before }
    }
    default:
      return null
  }
}

export function parseDaemonResponse(
  record: JsonRecord,
  pending: PendingRequest
): ParsedDaemonResponse | null {
  const ok = readBoolean(record, "ok")
  if (ok === false) {
    return {
      kind: "error",
      pending,
      error: new Error(readString(record, "error") ?? "daemon error"),
    }
  }
  if (ok !== true) return null
  switch (pending.kind) {
    case "ping": {
      const result = parseDaemonStats(record.result)
      return result ? { kind: "ping", pending, result } : null
    }
    case "list": {
      const result = parseArray(record.result, parseThreadRef)
      return result ? { kind: "list", pending, result } : null
    }
    case "open": {
      if (record.result === null) return { kind: "open", pending, result: null }
      const result = parseThread(record.result)
      return result ? { kind: "open", pending, result } : null
    }
    case "page": {
      if (record.result === null) return { kind: "page", pending, result: null }
      const result = parseThreadPage(record.result)
      return result ? { kind: "page", pending, result } : null
    }
    case "entry": {
      if (record.result === null) return { kind: "entry", pending, result: null }
      const result = EntrySchema.safeParse(record.result)
      return result.success ? { kind: "entry", pending, result: result.data } : null
    }
    case "original": {
      if (record.result === null) return { kind: "original", pending, result: null }
      const result = EntryOriginalSchema.safeParse(record.result)
      return result.success ? { kind: "original", pending, result: result.data } : null
    }
    case "children": {
      if (record.result === null) return { kind: "children", pending, result: null }
      const result = ChildTranscriptsSchema.safeParse(record.result)
      return result.success ? { kind: "children", pending, result: result.data } : null
    }
    case "hold": {
      const result = readBoolean(record, "result")
      return result === undefined ? null : { kind: "hold", pending, result }
    }
    case "restore": {
      const result = KeptRestoreSchema.safeParse(record.result)
      return result.success ? { kind: "restore", pending, result: result.data } : null
    }
    case "foreign": {
      const result = ForeignWritesSchema.nullable().safeParse(record.result)
      return result.success ? { kind: "foreign", pending, result: result.data } : null
    }
    case "send-records": {
      const result = SentRecordsList.safeParse(record.result)
      return result.success ? { kind: "send-records", pending, result: result.data } : null
    }
    case "receive-records": {
      const result = ReceivedRecordsList.safeParse(record.result)
      return result.success ? { kind: "receive-records", pending, result: result.data } : null
    }
    case "stage-records": {
      const result = StagedRecordsList.safeParse(record.result)
      return result.success ? { kind: "stage-records", pending, result: result.data } : null
    }
    case "copy-page": {
      if (record.result === null) return { kind: "copy-page", pending, result: null }
      const result = CopyPageSchema.safeParse(record.result)
      return result.success ? { kind: "copy-page", pending, result: result.data } : null
    }
    case "sync-status": {
      const result = CatalogSyncStatusSchema.safeParse(record.result)
      return result.success ? { kind: "sync-status", pending, result: result.data } : null
    }
    case "verify-held": {
      const result = HeldVerdictList.safeParse(record.result)
      return result.success ? { kind: "verify-held", pending, result: result.data } : null
    }
    case "cold-records": {
      const result = ColdOutcomeList.safeParse(record.result)
      return result.success ? { kind: "cold-records", pending, result: result.data } : null
    }
    case "ack":
      return record.result === null ? { kind: "ack", pending } : null
  }
}

export function parseDaemonEvent(record: JsonRecord): DaemonEvent | null {
  const event = readString(record, "event")
  switch (event) {
    case "added":
    case "updated": {
      const ref = parseThreadRef(record.ref)
      return ref ? { event, ref } : null
    }
    case "removed":
    case "reload": {
      const path = readString(record, "path")
      return path ? { event, path } : null
    }
    case "entries": {
      const path = readString(record, "path")
      const entries = parseArray(record.entries, parseEntry)
      const replace = readBoolean(record, "replace")
      if (!path || !entries || replace === undefined) return null
      const frame: DaemonEvent = { event, path, entries, replace }
      const replaceFrom = readNumber(record, "replaceFrom")
      if (replaceFrom !== undefined) frame.replaceFrom = replaceFrom
      return frame
    }
    case "link-due": {
      const form = LinkFormSchema.safeParse(record.form)
      return form.success ? { event, form: form.data } : null
    }
    default:
      return null
  }
}

function parseDaemonStats(value: JsonValue | undefined): DaemonStats | null {
  if (!isJsonRecord(value)) return null
  const pid = readNumber(value, "pid")
  const startedAt = readNumber(value, "startedAt")
  const sessions = readNumber(value, "sessions")
  const version = readNumber(value, "version")
  if (
    pid === undefined ||
    startedAt === undefined ||
    sessions === undefined ||
    version === undefined
  )
    return null
  const result: DaemonStats = { pid, startedAt, sessions, version }
  const script = readString(value, "script")
  const runtime = readString(value, "runtime")
  if (script !== undefined) result.script = script
  const catalogIdentity = readString(value, "catalogIdentity")
  if (catalogIdentity !== undefined) result.catalogIdentity = catalogIdentity
  if (runtime !== undefined) result.runtime = runtime
  const rss = readNumber(value, "rss")
  const heapUsed = readNumber(value, "heapUsed")
  const eventLoopP99Ms = readNumber(value, "eventLoopP99Ms")
  if (rss !== undefined) result.rss = rss
  if (heapUsed !== undefined) result.heapUsed = heapUsed
  if (eventLoopP99Ms !== undefined) result.eventLoopP99Ms = eventLoopP99Ms
  for (const key of ["clients", "fullScans", "watchers", "observations", "cpuUserMicros", "cpuSystemMicros"] as const) {
    const metric = readNumber(value, key)
    if (metric !== undefined && metric >= 0) result[key] = metric
  }
  return result
}

function parseThread(value: JsonValue | undefined): Thread | null {
  if (!isJsonRecord(value)) return null
  const ref = parseThreadRef(value.ref)
  const entries = parseArray(value.entries, parseEntry)
  if (!ref || !entries) return null
  const result: Thread = { ref, entries }
  const checkpoint = readNumber(value, "checkpoint")
  if (checkpoint !== undefined) result.checkpoint = checkpoint
  const unread = parseUnread(value.unread)
  if (unread) result.unread = unread
  return result
}

function parseUnread(value: JsonValue | undefined): UnreadRecord[] | undefined {
  const parsed = UnreadRecordList.safeParse(value)
  return parsed.success && parsed.data.length ? parsed.data : undefined
}

function parseThreadPage(value: JsonValue | undefined): ThreadPage | null {
  if (!isJsonRecord(value)) return null
  const ref = parseThreadRef(value.ref)
  const entries = parseArray(value.entries, parseEntry)
  const start = readNumber(value, "start")
  const total = readNumber(value, "total")
  const hasEarlier = readBoolean(value, "hasEarlier")
  if (
    !ref ||
    !entries ||
    start === undefined ||
    total === undefined ||
    hasEarlier === undefined
  )
    return null
  const result: ThreadPage = { ref, entries, start, total, hasEarlier }
  const checkpoint = readNumber(value, "checkpoint")
  if (checkpoint !== undefined) result.checkpoint = checkpoint
  const translator = readString(value, "translator")
  if (translator !== undefined) result.translator = translator
  if (readBoolean(value, "preview")) result.preview = true
  const unread = parseUnread(value.unread)
  if (unread) result.unread = unread
  return result
}

/**
 * Every field of a ref crosses the wire. A hand-written reader here once
 * listed the fields it knew and silently dropped `settings`, `identity` and
 * `liveResume`: a catalog served from the worker showed "Reasoning not
 * reported" for every Codex thread and collapsed Cursor's forked stores.
 */
function parseThreadRef(value: JsonValue | undefined): ThreadRef | null {
  const parsed = ThreadRefSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

function parseEntry(value: JsonValue): Entry | null {
  const parsed = EntrySchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

function parseArray<T>(
  value: JsonValue | undefined,
  parse: (item: JsonValue) => T | null
): T[] | null {
  if (!Array.isArray(value)) return null
  const parsed: T[] = []
  for (const item of value) {
    const result = parse(item)
    if (result === null) return null
    parsed.push(result)
  }
  return parsed
}

function isJsonRecord(value: JsonValue | undefined): value is JsonRecord {
  return Object.prototype.toString.call(value) === "[object Object]"
}

function isStringValue(value: JsonValue | undefined): value is string {
  return Object.prototype.toString.call(value) === "[object String]"
}

function isNumberValue(value: JsonValue | undefined): value is number {
  return Object.prototype.toString.call(value) === "[object Number]"
}

function isBooleanValue(value: JsonValue | undefined): value is boolean {
  return Object.prototype.toString.call(value) === "[object Boolean]"
}

function readString(record: JsonRecord, key: string): string | undefined {
  const value = record[key]
  return isStringValue(value) ? value : undefined
}

function readNumber(record: JsonRecord, key: string): number | undefined {
  const value = record[key]
  return isNumberValue(value) && Number.isFinite(value) ? value : undefined
}

function readBoolean(record: JsonRecord, key: string): boolean | undefined {
  const value = record[key]
  return isBooleanValue(value) ? value : undefined
}

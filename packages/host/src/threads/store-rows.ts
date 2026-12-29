/**
 * The Thread store's rows as SQLite gives them back: a schema for each query's row, the records kept in JSON columns,
 * and what turns a row into the value the store hands out. `ThreadStore` (`store.ts`) runs the queries.
 */

import { TurnWaitSchema, type TurnWait } from "../contracts/turn-waits.js"
import { MoveCheckpointSchema } from "@mako/protocol/moves"
import { ApiRunBoundSchema } from "@mako/protocol/device-runs"
import type { SQLOutputValue } from "node:sqlite"
import { z } from "zod"
import { SessionIdSchema, ThreadIdSchema } from "../contracts/thread-identity.js"
import { MoveIdSchema, type Handoff } from "../contracts/thread-execution.js"
import type { IssueLinkHow } from "../contracts/thread-issues.js"
import { AppKeySchema, type ThreadEnvironmentValues } from "../contracts/thread-environments.js"
import type { Report } from "../contracts/agents.js"

export const MetaRowSchema = z.lazy(() => z.object({ value: z.string() }))
export const SessionRowSchema = z.lazy(() => z.object({ session_id: z.string() }))
export const LocatorRowSchema = z.lazy(() => z.object({ session_id: z.string(), harness: z.string(), native_id: z.string().nullable() }))
export const LocatorPathRowSchema = z.lazy(() => z.object({ path: z.string(), harness: z.string() }))
/** An answered ask's row, read for every row each time a Fin's open asks are read, so its schema is made once. */
export const AnsweredAskRowSchema = z.lazy(() => z.object({ ask: z.string() }))
export const ReportStampRowSchema = z.lazy(() => z.object({ seq: z.number(), count: z.number() }))
export const AsksStampRowSchema = z.lazy(() => z.object({ reports: z.number(), reportCount: z.number(), answers: z.number(), answerCount: z.number(), asides: z.number() }))
export const DeliveredAtRowSchema = z.lazy(() => z.object({ delivered_at: z.number().nullable() }))
export const RefusedNoticeRowSchema = z.lazy(() => z.object({ report: z.string() }))
export const PendingActionRowSchema = z.lazy(() => z.object({ parent_thread: z.string(), child_thread: z.string(), owner: z.string().nullable() }))
export const SessionDetailSchema = z.lazy(() => z.object({
  id: z.string(),
  origin: z.string(),
  parent_session: z.string().nullable(),
  created_at: z.number(),
  merged_into: z.string().nullable(),
}))
export const MembershipRowSchema = z.lazy(() => z.object({ thread_id: z.string() }))
/** A journal's Session and the Thread that Session is a member of. */
export const JournalHomeRowSchema = z.lazy(() => z.object({ session_id: z.string(), thread_id: z.string() }))
export const ThreadRowSchema = z.lazy(() => z.object({
  id: z.string(),
  owner_id: z.string(),
  title: z.string().nullable(),
  title_source: z.enum(["user", "frozen", "auto"]).nullable(),
  revision: z.number(),
  merged_into: z.string().nullable(),
}))
/** A Thread's row as the handles' index reads it: its place in the table, which only grows, and its ID. */
export const ThreadPlaceRowSchema = z.lazy(() => z.object({ place: z.number(), id: z.string() }))
export const OperationRowSchema = z.lazy(() => z.object({ kind: z.string(), digest: z.string(), result: z.string() }))
export const PlacementSchema = z.lazy(() => z.object({ thread: ThreadIdSchema, session: SessionIdSchema }))
export const CountSchema = z.lazy(() => z.object({ count: z.number() }))
export const ReminderCounts = z.lazy(() => z.object({ total: z.number(), delegated: z.number(), landing: z.number(), deferred: z.number() }))
export const ReportPositionSchema = z.lazy(() => z.object({ position: z.number() }))
export const FirstJournalSchema = z.lazy(() => z.object({ count: z.number(), first: z.number().nullable() }))
export const VersionSchema = z.lazy(() => z.object({ data_version: z.number() }))
export const TotalChangesSchema = z.lazy(() => z.object({ count: z.number() }))
export const PlacementChangeRowSchema = z.lazy(() => z.object({ seq: z.number(), session_id: z.string() }))
export const ExecutionRowSchema = z.object({
  owner_kind: z.enum(["device", "cloud"]).nullable(),
  owner_id: z.string().nullable(),
  generation: z.number().int().positive(),
  move_id: z.string().nullable(),
})
export type ExecutionRow = z.infer<typeof ExecutionRowSchema>
/** A Session's row beside its execution's, when it has one (`held`): what `executionsOf` reads of many at once. */
export const SessionExecutionRowSchema = ExecutionRowSchema.extend({
  id: z.string(),
  merged_into: z.string().nullable(),
  held: z.string().nullable(),
  generation: z.number().int().positive().nullable(),
})
export const ForkRowSchema = z.lazy(() => z.object({ id: z.string(), parent_session: z.string() }))
/**
 * Where a reader of reports, answers, title changes and journals read them to, by the store's order of taking them
 * (`rowid`, a title change's `seq`).
 */
export interface KeptMark {
  reports: number
  answers: number
  titles: number
  journals: number
}
/** What was kept after a mark, oldest first, and the mark it leaves off at (`keptSince`). */
export interface KeptSince {
  reports: Report[]
  answers: KeptAnswer[]
  /** Threads whose title changed or whose Sessions gained a journal. */
  threads: string[]
  /** The title changes since the mark were pruned before they were read: anything may have changed. */
  lost: boolean
  mark: KeptMark
}
export const SeqRowSchema = z.lazy(() => z.object({ seq: z.number() }))
export const JournalThreadRowSchema = z.lazy(() => z.object({ seq: z.number(), thread_id: z.string() }))
export const SeqRecordRowSchema = z.lazy(() => z.object({ seq: z.number(), record: z.string() }))
export const ThreadConversationRowSchema = z.lazy(() => z.object({ thread: z.string(), session: z.string(), merged: z.string().nullable(), conversation: z.string().nullable() }))
export const ThreadTitleRowSchema = z.lazy(() => z.object({ id: z.string(), title: z.string().nullable(), title_source: z.enum(["user", "frozen", "auto"]).nullable(), merged_into: z.string().nullable() }))
export const GroupMemberRowSchema = z.lazy(() => z.object({ thread_id: z.string(), merged_into: z.string().nullable(), session_id: z.string(), added_at: z.number(), origin: z.string(), parent_session: z.string().nullable(), started: z.number() }))
/** One Session of a Thread's group as a window draws it: a fork says the Session it was forked from. */
export function groupMember(id: string, origin: string, started: boolean, parent: string | null) {
  return { id, origin, started, ...(origin === "fork" && parent && { forkOf: parent }) }
}
export const MovePhaseSchema = z.enum(["leaving", "cancelled", "released", "arrived", "refused", "reclaimed"])
export const MoveRowSchema = z.lazy(() => z.object({
  id: MoveIdSchema,
  thread_id: z.string(),
  source_kind: z.enum(["device", "cloud"]),
  source_id: z.string(),
  target_kind: z.enum(["device", "cloud"]),
  target_id: z.string(),
  phase: MovePhaseSchema,
  handoff: z.string().nullable(),
  outcome: z.string().nullable(),
}))
export type MoveRow = z.infer<typeof MoveRowSchema>
export type MovePhase = z.infer<typeof MovePhaseSchema>
export interface ReleasedMove { move: MoveRow; handoff: Handoff }
export const MoveBeganSchema = z.lazy(() => z.object({ move: MoveIdSchema, thread: ThreadIdSchema, sessions: z.array(SessionIdSchema) }))
export const MovedSchema = z.lazy(() => z.object({ move: MoveIdSchema }))
export const JournalRowSchema = z.lazy(() => z.object({ conversation_id: z.string() }))
export const NativeRowSchema = z.object({ harness: z.string(), native_id: z.string() })
export const ChildNativeRowSchema = NativeRowSchema.extend({ thread_id: z.string() })



export const RetiredRepositorySchema = z.lazy(() => z.object({
  path: z.string().min(1), repoRoot: z.string().min(1), recorded: z.string(), branch: z.string().min(1).optional(),
  head: z.string().min(1), base: z.string(), pinned: z.string().min(1).optional(), checkpoint: MoveCheckpointSchema.optional(),
}))
export const RetiredWorktreeSchema = z.lazy(() => z.object({
  path: z.string().min(1), thread: ThreadIdSchema, repoRoot: z.string().min(1), project: z.string().min(1), recorded: z.string(),
  branch: z.string().min(1).optional(), head: z.string().min(1), base: z.string(), at: z.number(),
  pinned: z.string().min(1).optional(), checkpoint: MoveCheckpointSchema.optional(), repositories: z.array(RetiredRepositorySchema).min(1).optional(),
}))
export const WorktreeRowSchema = z.lazy(() => z.object({
  path: z.string(), thread_id: z.string(), repo_root: z.string(), project: z.string(),
  branch: z.string(), base: z.string(), created_at: z.number(),
}))
export const WorktreeRepositoryRowSchema = z.lazy(() => z.object({ path: z.string(), checkout: z.string(), repo_root: z.string(), base: z.string() }))
/** One repository's worktree in a Thread's checkout of several. */
export interface WorktreeRepository {
  path: string
  repoRoot: string
  base: string
}
export const IssueRowSchema = z.lazy(() => z.object({
  thread_id: z.string(), repository: z.string(), number: z.number(), name: z.string(), title: z.string(), url: z.string(),
  how: z.string(), state: z.string().nullable(), closed_at: z.number().nullable(), done_for: z.number().nullable(), linked_at: z.number(),
}))
export type IssueRow = z.infer<typeof IssueRowSchema>
/** A link's `how`; one a newer build wrote that this one doesn't know reads as a mention. */
export function linkHow(how: string): IssueLinkHow {
  return how === "started" || how === "agent" ? how : "mentioned"
}
export const LooseRecordSchema = z.lazy(() => z.record(z.string(), z.unknown()))
export const SplitOriginRowSchema = z.lazy(() => z.object({ from_thread: z.string(), from_title: z.string().nullable() }))
export const DerivedRowSchema = z.lazy(() => z.object({ thread: z.string(), conversation: z.string().nullable() }))
export const PlaceOriginRowSchema = z.lazy(() => z.object({ why: z.string(), place_thread: z.string(), from_thread: z.string().nullable() }))
export const PeerSendRowSchema = z.lazy(() => z.object({ mine: z.number(), at: z.number() }))
export const MarkRowSchema = z.lazy(() => z.object({
  thread_id: z.string(),
  status: z.string().nullable(),
  status_at: z.number().nullable(),
  status_by: z.string().nullable(),
  unread_at: z.number().nullable(),
}))
export const PurposeRowSchema = z.lazy(() => z.object({ thread_id: z.string(), purpose: z.string(), project: z.string(), created_at: z.number() }))
export const TitleRowSchema = z.lazy(() => z.object({
  id: z.string(),
  title: z.string().nullable(),
  title_source: z.enum(["user", "frozen", "auto"]).nullable(),
}))
export type TitleRow = z.infer<typeof TitleRowSchema>
/**
 * A Thread's name as every surface reads it: its own, else, for a Fin, the name its Apex started it under
 * (`agents_start`'s `name`, kept in `thread_parents`), as a name Mako gave it (`frozen`). A Fin's first Session
 * otherwise named it by the opening words of its brief, the same for every Fin.
 */
export const NAMED_THREADS = `SELECT threads.id AS id, COALESCE(threads.title, fin.name) AS title,
  CASE WHEN threads.title IS NULL AND fin.name IS NOT NULL THEN 'frozen' ELSE threads.title_source END AS title_source,
  threads.merged_into AS merged_into, threads.owner_id AS owner_id, threads.revision AS revision
  FROM threads LEFT JOIN thread_parents fin ON fin.child_thread = threads.id`
export const TITLE_ROW = `SELECT id, title, title_source FROM (${NAMED_THREADS})`
/** A Thread without a name of its own; a title Mako generated isn't one, and a person's or a frozen name replaces it. */
export const UNNAMED = "(title IS NULL OR title_source IS 'auto')"
/** The person decided the Thread's name: no model is asked for one again, and a host asking now has lost its claim. */
export const TITLE_SETTLED = "auto_context = 'settled', title_pending = NULL, title_pending_at = NULL, title_pending_by = NULL"
/** How long a host's request for a Thread's title keeps other hosts from asking; a request ends well inside it. */
export const TITLE_LEASE_MS = 90_000
export const GeneratedTitleRowSchema = z.lazy(() => z.object({
  title: z.string().nullable(),
  auto_context: z.string().nullable(),
  title_pending_at: z.number().nullable(),
}))
export const TitleChangeRowSchema = z.lazy(() => z.object({ seq: z.number(), thread_id: z.string() }))
export const ColumnRowSchema = z.lazy(() => z.object({ name: z.string() }))
export const PurposeKindSchema = z.enum(["setup"])
/**
 * Migration 5's table, from builds that kept a conversation's background agents beside its Session; migration 6
 * moves its rows into `thread_parents` and drops it (`migrateBackgroundAgents`). Read only there.
 */
export const LegacyBackgroundAgentSchema = z.lazy(() => z.object({
  id: z.string(),
  parent: z.string(),
  harness: z.string(),
  nativeId: z.string().optional(),
  title: z.string(),
  detail: z.string().optional(),
  model: z.string().optional(),
  origin: z.enum(["started", "discovered", "linked"]),
  device: z.string().uuid(),
  process: z.object({ pid: z.number().int().positive(), startedAt: z.number().optional() }).optional(),
  runDir: z.string().optional(),
  startedAt: z.number(),
  ended: z.object({ at: z.number(), kind: z.enum(["done", "failed", "stopped", "unknown"]), detail: z.string().max(2000).optional(), toolUses: z.number().int().nonnegative().optional() }).optional(),
}))
export const RecordRowSchema = z.lazy(() => z.object({ record: z.string() }))
export const LimitNoticeRowSchema = z.lazy(() => z.object({ root_thread: z.string(), record: z.string() }))
export const FinMoveRowSchema = z.lazy(() => z.object({ child_thread: z.string(), record: z.string() }))
export const ReportRowSchema = z.lazy(() => z.object({ record: z.string(), wake_request: z.string().nullable() }))

/**
 * The answer that took a question in a Fin's report, kept as it's claimed and before it's delivered: the ask it
 * answers, the operation whose repeat it is, who gave it and its words, and the message that carries it to the Fin
 * under the request it's sent as, so a host that stopped before it was delivered sends that same request once.
 */
export const KeptAnswerSchema = z.lazy(() => z.object({
  ask: z.string().min(1).max(600),
  child: ThreadIdSchema,
  op: z.string().min(1).max(600),
  by: z.enum(["lead", "person"]),
  answer: z.string().max(400),
  /** The original decision before option matching and truncation. Older claims cannot prove an exact retry. */
  fingerprint: z.string().optional(),
  /** Canonical option selected at claim time. Older answers and free text cannot prove a choice. */
  choice: z.string().max(200).optional(),
  request: z.string().min(1).max(200),
  text: z.string().max(20_000),
  actor: z.object({ kind: z.literal("agent"), session: SessionIdSchema }).optional(),
  at: z.number(),
  /** When it reached the Fin's conversation, and how. */
  delivered: z.object({ at: z.number(), delivery: z.enum(["turn", "steer", "queued", "interrupt"]) }).optional(),
}))
export type KeptAnswer = z.infer<typeof KeptAnswerSchema>
export const AnswerRowSchema = z.lazy(() => z.object({ record: z.string(), delivered_at: z.number().nullable() }))
export function keptAnswer(row: Record<string, SQLOutputValue>): KeptAnswer {
  return KeptAnswerSchema.parse(JSON.parse(AnswerRowSchema.parse(row).record))
}

/**
 * The outcome of a pull request that woke a Fin waiting on it, claimed before it's delivered: the wait (its Fin, the
 * dependency's first report, pull request and observation cursor), the outcome, and the note that carries it under the
 * request it's sent as, so a host that stopped before it was delivered sends that same request once, and none sends
 * a wait's outcome twice.
 */
export const KeptPullWakeSchema = z.lazy(() => z.object({
  wait: z.string().min(1).max(1200),
  child: ThreadIdSchema,
  /** A report in the retained dependency registration, and its pull request by `pullKey`: what must still stand for it to go. */
  report: z.string().min(1).max(600),
  pull: z.string().min(1).max(300),
  outcome: z.enum(["settled", "failed", "review", "merged", "closed"]),
  request: z.string().min(1).max(200),
  text: z.string().max(2_000),
  at: z.number(),
  delivered: z.object({ at: z.number(), delivery: z.enum(["turn", "steer", "queued", "interrupt"]) }).optional(),
  /** When its wait stopped holding before its note was sent (withdrawal, changed condition, stop): retired, never sent. */
  obsolete: z.number().optional(),
}))
export type KeptPullWake = z.infer<typeof KeptPullWakeSchema>
export function keptPullWake(row: Record<string, SQLOutputValue>): KeptPullWake {
  return KeptPullWakeSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
}

/**
 * An open pull request a Fin of this host works on, as Mako keeps it current with its base (`PullUpkeep`): the last base
 * merge Mako pushed to it, and the conflict it last told someone of. Written before the note is sent, under the request
 * it goes as, so a host that stopped between the two sends that same note once.
 */
export const FinPullSchema = z.lazy(() => z.object({
  /** Its `pullKey`: `owner/name#12`. */
  pull: z.string().min(1).max(300),
  child: ThreadIdSchema,
  /** The folder its repository's checkouts share here: it outlives the Fin's own worktree. */
  repo: z.string().min(1),
  branch: z.string().min(1).max(300),
  base: z.string().min(1).max(300),
  draft: z.literal(true).optional(),
  /** When it was last read or pushed here. */
  heardAt: z.number(),
  /** Mako's last clean merge of the base: `times` counts those in a row, `followed` once the Fin's checkout has it. */
  taken: z.object({ head: z.string(), at: z.number(), times: z.number(), followed: z.literal(true).optional(), said: z.literal(true).optional() }).optional(),
  /** The last conflict said, and to whom. `open` until the branch merges cleanly again: said once meanwhile. */
  told: z.object({
    head: z.string(), at: z.number(), times: z.number(), to: z.enum(["fin", "lead"]), request: z.string(), text: z.string().max(4_000),
    open: z.literal(true).optional(), sent: z.literal(true).optional(),
  }).optional(),
}))
export type FinPull = z.infer<typeof FinPullSchema>

/**
 * A message one Apex sent another (`agents_send` `to: apex:`), kept before it's sent, under the request it goes as:
 * who sent it and to whom, for the hour's count of the pair, and how the sender's digest names the other, for the reply
 * it's owed. `steered`: the running turn it joined, whose end answers it. `reply`: what the answering turn said, kept
 * before it wakes the sender, so a host that stopped before that wake was queued sends it once, and a turn that ends
 * again (a continuation of one a host's stop cut) replies nothing more.
 */
export const ApexMessageSchema = z.lazy(() => z.object({
  request: z.string().min(1).max(200),
  sender: z.object({ thread: ThreadIdSchema, session: SessionIdSchema }),
  thread: ThreadIdSchema,
  conversation: z.string().min(1).max(200),
  steered: z.string().min(1).max(200).optional(),
  /** Sent with `reply: none`: a turn that answers it and completes owes no reply. */
  notification: z.literal(true).optional(),
  label: z.string(),
  fin: z.object({ name: z.string(), harness: z.string().optional() }),
  at: z.number(),
  reply: z.object({ status: z.enum(["done", "failed"]), summary: z.string().max(16_000), from: SessionIdSchema, at: z.number() }).optional(),
  /** A handoff the person sent back to the Apex it came from (`Agents.sendBack`): when, and the message it went back as. */
  sentBack: z.object({ at: z.number(), id: z.string().min(1).max(200) }).optional(),
  /** Sent by a public API run's tree: the turn that answers it is held to that run's key (`FinCallers.bindingOf`). */
  bound: ApiRunBoundSchema.optional(),
  /**
   * What it is when it isn't a plain message between this host's Threads: mail from another host's Apex, held and
   * delivered by the account (`@mako/protocol/apex-mail`), or a kind this host's own sender gave it. `id` is the
   * message's own; `kind` is ask, answer, handoff or fyi (an fyi wakes nobody and rides the recipient's next turn);
   * `from` names the sender as the recipient replies to it; `chain` and `task` go with what the reply sends on.
   * Absent on a row from before kinds: a local ask.
   */
  mail: z.object({
    id: z.string().min(1).max(200),
    kind: z.enum(["ask", "answer", "handoff", "fyi"]),
    remote: z.literal(true).optional(),
    from: z.object({ session: SessionIdSchema, thread: ThreadIdSchema, name: z.string().max(60), handle: z.string().max(128).optional() }),
    chain: z.object({ root: z.string().min(1).max(200), hop: z.number().int().nonnegative(), path: z.array(z.string()).max(8) }),
    task: z.string().max(200).optional(),
    by: z.number().optional(),
    re: z.string().max(200).optional(),
    text: z.string().max(4_000).optional(),
    /** The person sent this task back to the Apex it came from: their decision, past the handback rule. */
    back: z.literal("person").optional(),
  }).optional(),
}))
export type ApexMessage = z.infer<typeof ApexMessageSchema>
export const ApexSentRowSchema = z.lazy(() => z.object({ at: z.number() }))
export const MailSentRowSchema = z.lazy(() => z.object({ id: z.string(), record: z.string(), at: z.number() }))
/** How long mail the account took stays kept: a week, as long as Between Apexes lists it. */
export const MAIL_SENT_KEPT_MS = 7 * 24 * 60 * 60_000
export const MailOutRowSchema = z.lazy(() => z.object({ id: z.string(), to_session: z.string(), record: z.string(), at: z.number(), next_at: z.number(), tries: z.number() }))
export function apexMessage(row: Record<string, SQLOutputValue>): ApexMessage {
  return ApexMessageSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
}

export function keptTurnWait(row: Record<string, SQLOutputValue>): TurnWait {
  return TurnWaitSchema.parse(JSON.parse(RecordRowSchema.parse(row).record))
}

/** A report its parent hasn't heard yet, and the request already named to carry it, if one was. */
export interface WaitingReport {
  report: Report
  wake?: string
}
export const QueuedSpawnRowSchema = z.lazy(() => z.object({ op: z.string(), tree: z.string(), record: z.string(), at: z.number(), away: z.number() }))
export const EnvironmentRowSchema = z.lazy(() => z.object({ app: z.string(), host: z.string(), port: z.number(), used_at: z.number() }))
export class EnvironmentTaken extends Error {}
export function environmentValues(row: z.infer<typeof EnvironmentRowSchema>): ThreadEnvironmentValues {
  return { app: AppKeySchema.parse(row.app), host: row.host, port: row.port, usedAt: row.used_at }
}

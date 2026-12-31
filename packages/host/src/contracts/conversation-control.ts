import { AgentAskSchema, ModelProposalSchema } from "./agent-asks.js"
import { LiveQuestionSchema } from "./live-questions.js"
import { ApprovalResponseSchema, NativeApprovalDecisionSchema, NativeApprovalIdentitySchema, sameNativeApproval } from "./approval-response.js"
import { SessionSettingsSchema } from "@mako/sessions/settings"
import { z } from "zod"
import { ExecutionContextSchema } from "./execution-context.js"
import { LiveActionSchema } from "./live-actions.js"
import { PromptAttachmentSchema } from "./prompt-attachments.js"
import { StoredFailureFields, readStoredFailure } from "./provider-failure-evidence.js"
import { RETRY_CAUSES, readRetry } from "./retry-cause.js"
import { MessageAnchorSchema } from "./message-anchor.js"
import { ActorSchema } from "./thread-identity.js"
import { INTERRUPTION_REASONS, readReason, type InterruptionReason } from "./live-conversations.js"
import { OutdatedRestoreSchema, type OutdatedRestore } from "./restore-plan.js"
export { PromptAttachmentSchema } from "./prompt-attachments.js"
export { compactionPending, compactionRecovering, quietSwitch } from "./conversation-control-states.js"

/** A local permission for one conversation. The person's selection never changes the model by itself. */
export const ModelGrantSchema = z.object({
  id: z.string().uuid(),
  scope: z.string(),
  login: z.string(),
  models: z.array(z.string().min(1).max(300)).min(1),
  picked: ModelProposalSchema.optional(),
  pending: z.object({ request: z.string().uuid(), model: z.string() }).optional(),
})
export type ModelGrant = z.infer<typeof ModelGrantSchema>

export const ProviderSelectionSchema = SessionSettingsSchema
export const TransferInputSchema = z.lazy(() => z.object({
  /** Explicit retry of a failed compaction handoff; the host verifies the exact episode and destination. */
  recoveryOf: z.string().uuid().optional(),
  bindingId: z.string().uuid().optional(),
  id: z.string().uuid(),
  provider: z.string().min(1),
  text: z.string().max(1_000_000),
  displayText: z.string().max(1_000_000).optional(),
  attachments: z.array(PromptAttachmentSchema).max(100),
  tuning: ProviderSelectionSchema.optional(),
  modeId: z.string().optional(),
  /**
   * Without `modeId`: the access tier its new harness's mode is chosen at (`childMode`: that harness's own mode at the
   * tier, else its widest below it), so a run the account started keeps its access across a switch of harness.
   */
  access: z.enum(["plan", "chat", "ask", "edits", "auto", "full"]).optional(),
  /** The account it goes on, for a Thread moved to another account of its harness: its binding's pin. */
  account: z.string().optional(),
  /** What its message may attach (`LiveRequest.grants`), kept with the words it carries. */
  grants: z.array(z.string().max(1024)).max(100).optional(),
  notification: z.literal(true).optional(),
}))
export type TransferInput = z.infer<typeof TransferInputSchema>
/** A harness's running totals for one native session, as `NativeTotals`. */
export const NativeTotalsSchema = z.lazy(() => z.object({
  tokens: z.object({ input: z.number(), cacheRead: z.number(), cacheWrite: z.number(), output: z.number(), reasoning: z.number().optional() }),
  cost: z.number().nonnegative().optional(),
}))
export const ProviderBindingSchema = z.object({
  executionContext: ExecutionContextSchema.optional(),
  checkpoint: z.string().optional(),
  id: z.string().uuid(),
  provider: z.string(),
  nativeId: z.string().optional(),
  path: z.string().optional(),
  tuning: ProviderSelectionSchema.optional(),
  modeId: z.string().optional(),
  /** An automatic choice stays bound to this login across relaunches, even if the CLI slot changes hands. */
  approvedLogin: z.string().regex(/^login:[a-f0-9]{64}$/).optional(),
  /** The account this binding runs on whatever is selected, for a Thread moved to it: a Fin's or an Apex's alike (`LiveConversations.pinnedAccount`). */
  account: z.string().optional(),
  /**
   * The account its native session ran on before the person's switch re-pinned it (`LiveConversations.moveOn`): a
   * history the provider then refuses goes on once in a new session with the conversation (`continueWithHistory`).
   */
  accountFrom: z.string().optional(),
  coveredBlocks: z.number().int().nonnegative(),
  includesBase: z.boolean(),
  /**
   * The conversation Mako wrote into this native session's store to start it,
   * tool calls as text: the first `native` entries the store reads back as,
   * with their `historyDigest`, are the conversation's first `entries`.
   * A seed without `unit` counted messages, each prompt, marker or reply one,
   * as entries were grouped before 2026-10-15 (`withSeed`).
   */
  seeded: z.object({
    native: z.number().int().nonnegative(),
    entries: z.number().int().nonnegative(),
    digest: z.string(),
    unit: z.literal("entry").optional(),
  }).optional(),
  /** The native session's own totals when the conversation last moved off it, for a resume that restores them. */
  nativeUsage: NativeTotalsSchema.optional(),
  /**
   * It opened a native session that already had its records (a resume, as a Thread arriving from another device
   * does): its provider can close and the same session open again before it runs a turn here.
   */
  resumed: z.literal(true).optional(),
  /**
   * Its harness said it has no such session (`session-lost`: agy's "Session not found" at `session/load`): nothing
   * reopens it, so its next start reads it as lost (`ResumeVerdict.lost`) and goes on in a new session of that harness
   * handed the whole conversation, the queue kept (`markSessionLost`).
   */
  lost: z.literal(true).optional(),
})
export type ProviderBinding = z.infer<typeof ProviderBindingSchema>

/**
 * Whether a saved binding's native session may be picked up again, with
 * ownership and content answered separately. A record that `moved` past the
 * binding's checkpoint is still the same unowned session — the turn Mako
 * lost when its host died finished writing, or the CLI continued it — and a
 * reconnect may go on from it; only a provider switch that reuses an old
 * binding insists on `same`, because it sends context from that point.
 */
export type ResumeVerdict =
  | { kind: "resumable"; record: "same" | "moved" | "unknown" }
  /** Something else has the session open; `by` names it for the user. */
  | { kind: "held"; by: string }
  /**
   * It can't be reopened. `lost`: its harness has no record of it here (its identity or source was never located, or
   * the harness said it can't find it, `ProviderBinding.lost`), so nothing could ever resume it: a message goes on in a
   * new session of that harness, handed the whole conversation.
   */
  | { kind: "unavailable"; reason: string; lost?: true; retry?: never }
  /** Native source or its context could not be read now. Recheck later; this never permits a replacement session. */
  | { kind: "unavailable"; reason: string; retry: true; lost?: never }
  /**
   * The harness keeps this record closed to resumes (a Codex archive, a
   * Cursor desktop chat) and the catalog says so; continuing it starts a new
   * session of the same harness from the conversation, the record untouched.
   * `outdated`: the records are Mako's, and the harness installed here is
   * older than the version that wrote them, so they weren't restored; an
   * update makes the same resume native.
   */
  | { kind: "closed"; reason: string; outdated?: OutdatedRestore }

/** An absent baseline permits no claim that native history is unchanged. */
export function compareNativeCheckpoint(previous: string | undefined, current: string): "same" | "moved" | "unknown" {
  return previous === undefined ? "unknown" : previous === current ? "same" : "moved"
}

export function resumable(verdict: ResumeVerdict, record: "same" | "moved" = "moved"): boolean {
  return verdict.kind === "resumable" && (record === "moved" || verdict.record === "same")
}
export const ContextManifestSchema = z.lazy(() => z.object({
  file: z.string(),
  resources: z.array(z.string()).optional(),
  digest: z.string(),
  sourceRevision: z.number().int().nonnegative(),
  fromBlock: z.number().int().nonnegative(),
  toBlock: z.number().int().nonnegative(),
  includesBase: z.boolean(),
  losses: z.array(z.string()),
  /** How many turns the transcript carries; absent on manifests from before it was counted. */
  turns: z.number().int().nonnegative().optional(),
  /** The harnesses that wrote the carried turns, in the order they first appear. */
  from: z.array(z.string()).optional(),
  /**
   * Why a harness that could have resumed its own session was given the
   * transcript instead: Mako keeps that session's records, and the version
   * installed here is older than the one that wrote them (`restoreGate`).
   */
  outdated: OutdatedRestoreSchema.optional(),
}))
export type ContextManifest = z.infer<typeof ContextManifestSchema>
const TransferStateSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("queued") }),
  z.object({ kind: z.literal("preparing") }),
  z.object({
    kind: z.literal("accepted"),
    bindingId: z.string().uuid(),
    /** The history as a transcript, sent with the request. */
    manifest: ContextManifestSchema,
    /**
     * How an earlier build carried it: `native` when it wrote the history into
     * the destination's own store, which no build does now; absent or
     * `transcript` otherwise. Kept so journals from then read as they were.
     */
    carried: z.enum(["native", "transcript"]).optional(),
    /** Why an earlier build's requested native carry went as transcript instead. */
    fallback: z.string().optional(),
    /** Why the harness could not fork this session itself, so the fork was carried into a new session instead. */
    nativeForkDeclined: z.string().optional(),
  }),
  z.object({
    kind: z.literal("failed"),
    error: z.string(),
    /** What `error` means; see `provider-failure.ts`. */
    ...StoredFailureFields,
    /** Its message left the queue before it went (`withdrawGone`): nothing went wrong with the switch, and nothing is left to retry. */
    removed: z.literal(true).optional(),
  }).overwrite(readStoredFailure),
  z.object({ kind: z.literal("uncertain"), error: z.string() }),
]))
/**
 * An interruption's reason as a journal keeps it (`savedReason`): one every
 * build reads, and the exact one beside it, which is read back when this
 * build knows it and passed over when it doesn't.
 */
export const StoredReason = { reason: z.enum(INTERRUPTION_REASONS), exactReason: z.string().optional() }
export function readStoredReason<Fields extends { reason: InterruptionReason; exactReason?: string }>({ exactReason, ...fields }: Fields): Omit<Fields, "exactReason"> {
  return { ...fields, reason: readReason(fields.reason, exactReason) }
}

/** A message's next attempt after a failure that clears by itself (`RequestRetry`, `delivery-retry.ts`), as the journal keeps it. */
export const RequestRetrySchema = z.lazy(() => z.object({
  at: z.number(),
  attempt: z.number().int().positive(),
  since: z.number(),
  cause: z.enum(RETRY_CAUSES),
  /** A cause older builds don't know, beside the one they read (`savedRetry`); read back as `cause`. */
  exactCause: z.string().optional(),
  reason: z.string(),
  until: z.number().optional(),
  /** A plan's limit or a throttle (`RequestRetry.limit`); an older build's row has none, and drops it. */
  limit: z.enum(["plan", "throttle"]).optional(),
  step: z.number().int().positive().optional(),
  /** The person's own time from the limit card's Wait menu (`RequestRetry.chosen`); older builds drop it. */
  chosen: z.number().optional(),
  planned: z.number().optional(),
}).overwrite(readRetry))

/** One host-owned compaction incident. Original action receipts stay truthful and immutable. */
const CompactionRecoveryBaseSchema = z.object({
  id: z.string().uuid(),
  bindingId: z.string().uuid(),
  target: z.object({ provider: z.string(), account: z.string().optional(), tuning: ProviderSelectionSchema.optional(), modeId: z.string().optional() }),
  requestId: z.string().uuid().optional(),
  createdAt: z.number(),
  epoch: z.string(),
})
const CompactionFinalStateSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("replace"), transferId: z.string().uuid() }),
  z.object({ kind: z.literal("completed"), bindingId: z.string().uuid(), waiting: z.array(z.string().uuid()).optional() }),
  z.object({ kind: z.literal("withdrawn"), reason: z.enum(["stop", "close", "archive", "restart-off", "superseded"]) }),
]))
const ActionCompactionRecoverySchema = CompactionRecoveryBaseSchema.extend({
  origin: z.literal("action").optional(),
  actionId: z.string().uuid(),
  retryActionId: z.string().uuid(),
  state: z.union([CompactionFinalStateSchema, z.object({ kind: z.literal("retry") }),
    z.object({ kind: z.literal("reconcile"), actionId: z.string().uuid(), deadline: z.number(), at: z.number() })]),
})
const NativeCompactionRecoverySchema = CompactionRecoveryBaseSchema.extend({
  origin: z.literal("native"),
  requestId: z.string().uuid(),
  state: CompactionFinalStateSchema,
})
export const CompactionRecoverySchema = z.lazy(() => z.union([ActionCompactionRecoverySchema, NativeCompactionRecoverySchema]))
export type CompactionRecovery = z.infer<typeof CompactionRecoverySchema>

const ContextTransferSchema = z.lazy(() => z.object({
  /** The original prompt's identity survives its conversion to a queued request on reconnect. */
  requestDigest: z.string().optional(),
  inputDigest: z.string().optional(),
  /** Internal same-harness transcript replacement; never a caller-supplied resume/fork verdict. */
  compaction: z.object({ recoveryId: z.string().uuid(), bindingId: z.string().uuid() }).optional(),
  input: TransferInputSchema,
  /** Whether the host marked this delivery to leave other questions open. */
  preserveQuestions: z.literal(true).optional(),
  /** Who asked for the handoff; kept beside the caller's input, never read from it. */
  actor: ActorSchema.optional(),
  /** The cut-short turn a reconnect carries on, set by the host and never by the caller. */
  continues: z.object({
    requestId: z.string(),
    ...StoredReason,
    auto: z.boolean(),
    brief: z.string().optional(),
    since: z.number().optional(),
  }).transform(readStoredReason).optional(),
  createdAt: z.number(),
  state: TransferStateSchema,
  /** A reconnect that failed for a cause that clears by itself: it stays queued and goes again at `at` (`nextRetry`). */
  retry: RequestRetrySchema.optional(),
  /**
   * Asked for while the switch `behind` was committing: it waits for that one to finish and for that one's message
   * (`LiveDispatch.drain`), across a restart too, and reads so until it starts.
   */
  behind: z.string().optional(),
  /** A move's row to go first at its commit, ahead of what waited longer (`arriving`). */
  first: z.string().optional(),
  /**
   * A quiet switch that is the session's own reconnect (`LiveConversations.reconnectQueued`): its record is weighed as
   * a resend's is, so a record its harness keeps closed or can't find goes on with the whole conversation, and a
   * session that never ran a turn starts in its own binding. Host-owned.
   */
  reconnects: z.literal(true).optional(),
}))
export type ContextTransfer = z.infer<typeof ContextTransferSchema>
/** A switch's input saying what its message in the queue says now. */
export function carryingWords(input: TransferInput, message: Pick<TransferInput, "text" | "displayText" | "attachments">): TransferInput {
  return { ...input, text: message.text, displayText: message.displayText, attachments: message.attachments }
}
/** What a quiet switch a Stop reached before it committed, or a restart, leaves, for whoever asked to ask again. */
export const STOP_RETIRED_MOVE = "A Stop reached it before it moved. Nothing changed; ask again to move it."
/** Why Mako's own continuation of a turn went no further: the continue this Mac joined took the Thread to the cloud. */
export const CONTINUED_RETIRED_MOVE = "This Thread went on in the cloud, which has its turn. Nothing ran here."
export const RESTART_RETIRED_MOVE = "Mako restarted before it moved. Nothing changed; ask again to move it."
/** A quiet switch over before it committed: `removed` keeps it from offering a retry, and it has no message to lose. */
export function retiredMove(transfer: ContextTransfer, error: string): ContextTransfer {
  return { ...transfer, retry: undefined, state: { kind: "failed", error, removed: true } }
}
/** What a native session's transcript holds of Mako's note (`ConversationControl.noteHeard`). */
const NoteHeardSchema = z.lazy(() => z.object({
  bindingId: z.string(),
  nativeId: z.string(),
  cwd: z.string(),
  /** Versioned fingerprint of the execution owner, account and context. Older receipts are a cache miss. */
  scope: z.string().optional(),
  lines: z.record(z.string(), z.string()),
  /** Its history was compacted since, so `lines` are only what the harness's own slot holds (`LayerCapabilities.instructionsStay`), until the next note is answered. */
  slot: z.literal(true).optional(),
}))
export type NoteHeard = z.infer<typeof NoteHeardSchema>
export const ConversationControlSchema = z.lazy(() => z.object({
  questions: z.array(LiveQuestionSchema).max(2000).optional(),
  approvalResponses: z.array(ApprovalResponseSchema).optional(),
  // Native questions and later resolutions, independent of local answer intents.
  approvalObservations: z.array(z.object({ bindingId: z.string(), identity: NativeApprovalIdentitySchema, decision: NativeApprovalDecisionSchema.optional() })
    .refine(item => !item.decision || sameNativeApproval(item.identity, item.decision.identity), "Native decision belongs to another question")).max(2000).optional(),
  actions: z.array(LiveActionSchema).optional(),
  compactionRecovery: CompactionRecoverySchema.optional(),
  /**
   * Its harness compacted or rewound its history since Mako's note last carried an Apex's roster: the next prompt,
   * whatever it is, carries it, and the handoff that sends it clears this in the same write. Kept in the journal, so a
   * restart, an unload or a failed send between keeps it.
   */
  rosterForgotten: z.literal(true).optional(),
  /**
   * The standing lines of Mako's note the native session's transcript holds (`heardBy`), by fingerprint: written once
   * the model answers a prompt that carried them, cleared by a compaction or a rewind. A new process resuming the same
   * session in the same folder hears only what changed since; a new session, another binding or folder hears it whole.
   */
  noteHeard: NoteHeardSchema.optional(),
  /** New episodes and phases use a new wire field so older hosts can still read the rest of the journal. */
  pendingCompactionRecovery: CompactionRecoverySchema.optional(),
  /** What its agent asked the person to let it do through Mako's tools, until they answer (`LiveAsks`). */
  modelGrant: ModelGrantSchema.optional(),
  modelDecision: z.object({ proposal: ModelProposalSchema, allow: z.boolean() }).optional(),
  asks: z.array(AgentAskSchema).max(32).optional(),
  merges: z
    .array(
      z.object({
        id: z.string().uuid(),
        sourceId: z.string().uuid(),
        sourceRevision: z.number(),
        manifest: ContextManifestSchema,
        status: z.enum(["pending", "consumed"]),
      })
    )
    .default([]),
  ancestry: z
    .object({
      kind: z.literal("fork"),
      nativeFork: z
        .object({
          provider: z.string(),
          nativeId: z.string(),
          runId: z.string(),
          /** The source session's native store, for a harness that checks whether it can fork it (`NativeFork.declines`). */
          path: z.string().optional(),
          /** Messages sent into the run while it ran (`NativeForkSource.steers`). */
          steers: z.number().int().positive().optional(),
        })
        .optional(),
      provider: z.string().optional(),
      parentId: z.string().uuid(),
      sourceRevision: z.number().int().nonnegative(),
      point: z.string(),
      /**
       * The first request sent in the fork: for one made from just before a prompt (`before-run`), that prompt's next
       * version (`LiveConversations.promptVersions`). Set as it's admitted, so the fork index knows it unloaded.
       */
      firstRequest: z.string().optional(),
      /** A fork made with this set joins its parent's Thread as a tab. Older forks have their own Thread. */
      placement: z.literal("parent-thread").optional(),
      /** The conversation goes on here rather than branching off (`ForkInput.move`): its Thread moves, it isn't a new one. */
      move: z.literal(true).optional(),
      /** The Session it was asked to go into (`ForkInput.session`). */
      session: z.string().uuid().optional(),
    })
    .optional(),
  /** The Thread-store Session this journal was started in (a `+` tab), recorded before the first commit. */
  session: z.string().uuid().optional(),
  activeBindingId: z.string().uuid(),
  bindings: z.array(ProviderBindingSchema),
  transfers: z.array(ContextTransferSchema),
}).transform(({ pendingCompactionRecovery, ...control }) => pendingCompactionRecovery
  ? { ...control, compactionRecovery: pendingCompactionRecovery } : control))
export type ConversationControl = z.infer<typeof ConversationControlSchema>

/** The answer a fork goes on from: a live turn's, the prompt before one, or a saved answer by its place and identity. */
export const ForkPointSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run"), requestId: z.string().uuid() }),
  z.object({ kind: z.literal("before-run"), requestId: z.string().uuid() }),
  z.object({
    kind: z.literal("native"),
    index: z.number().int().nonnegative(),
    revision: z.string(),
    /**
     * The chosen answer's own identity. When the store moved since
     * `revision` was read, the host finds the answer by it instead of
     * refusing; absent, a moved store is refused as before.
     */
    anchor: MessageAnchorSchema.optional(),
  }),
]))

export const ForkInputSchema = z.lazy(() => z.object({
  id: z.string().uuid(),
  provider: z.string().min(1),
  point: ForkPointSchema,
  /** Where the fork's Session goes. Absent means its parent's Thread, the default since track A3. */
  thread: z.enum(["parent", "new"]).optional(),
  /** The fork runs in a new worktree of its parent's checkout, and the checkout's uncommitted changes move there. */
  worktree: z.boolean().optional(),
  /** The Session moves rather than branches off, so the fork keeps its parent's title. */
  move: z.boolean().optional(),
  /**
   * The Thread-store Session the fork goes into, minted by whoever asked: a device forking its Thread on a cloud
   * machine names it, so both stores file the fork alike and no machine's own randomness decides it.
   */
  session: z.string().uuid().optional(),
}))
export type ForkInput = z.infer<typeof ForkInputSchema>

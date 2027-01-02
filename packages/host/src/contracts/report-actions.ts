import { z } from "zod"
import { MERGE_METHODS } from "./git-actions.js"
import { ThreadIdSchema } from "./thread-identity.js"

/** An explicit immutable target, never inferred from report prose or delivery. */
export const ReportActionTargetSchema = z.lazy(() => z.object({ ref: z.string().trim().min(1).max(600), version: z.string().trim().min(1).max(200) }).strict())
export type ReportActionTarget = z.infer<typeof ReportActionTargetSchema>

/** Read existing delivery observations without granting any write by route. */
const DeliveryRoute = z.enum(["ready-merge", "direct-main"])
export const DeliverySchema = z.lazy(() => z.object({
  route: DeliveryRoute,
  state: z.enum(["sending", "blocked", "uncertain", "ready", "delivered"]),
  detail: z.string().max(600).optional(),
}))
export type Delivery = z.infer<typeof DeliverySchema>

export const ReportDispositionSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resolve"), evidence: z.string().trim().min(1).max(600) }).strict(),
  z.object({ kind: z.literal("reclaim"), reason: z.string().trim().min(1).max(600) }).strict(),
  z.object({ kind: z.literal("dismiss"), reason: z.string().trim().min(1).max(600) }).strict(),
  z.object({ kind: z.literal("defer"), reason: z.string().trim().min(1).max(600), resume: z.string().trim().min(1).max(600) }).strict(),
  z.object({ kind: z.literal("supersede"), report: z.string().min(1).max(600), reason: z.string().trim().min(1).max(600) }).strict(),
  /** Mako merges the target's pull request at exactly its version once its checks pass (`LandingSchema`), then resolves it. */
  z.object({ kind: z.literal("land"), method: z.enum(MERGE_METHODS).optional() }).strict(),
  z.object({ kind: z.literal("dispatch"), to: z.string().min(1).max(200), request: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("handoff"), to: z.string().min(1).max(200), request: z.string().min(1).max(200) }).strict(),
]))
export type ReportDisposition = z.infer<typeof ReportDispositionSchema>

/**
 * A pending action Mako is landing for its lead. It stays in the action's own record, beside a disposition older builds
 * read as pending, so a restart, another build or a second host finds it there. `merging` is written before GitHub is
 * asked, and nothing is ever asked twice.
 */
export const LandingSchema = z.lazy(() => z.object({
  phase: z.enum([
    /** Its checks haven't passed yet, or another lander has its base. */
    "waiting",
    /** GitHub was asked to merge it. */
    "merging",
    /** In its base's merge queue. */
    "queued",
    /** It didn't land: `why` is on its way to the lead, whose action it is again. */
    "returned",
  ]),
  method: z.enum(MERGE_METHODS).optional(),
  /** When the lead asked for it. */
  since: z.number(),
  /** When it came to this phase. */
  at: z.number(),
  /**
   * The head it lands at once that isn't the one its lead named: that one with nothing but clean merges of `base` since,
   * the last seen at `at` (`merges` of them made for this landing). A build before this hands such a head back instead.
   */
  taken: z.object({ head: z.string(), base: z.string(), at: z.number(), merges: z.number() }).optional(),
  why: z.string().max(1_000).optional(),
}))
export type Landing = z.infer<typeof LandingSchema>

/** Follow-through belongs to this report and target, independently of the report outbox. */
export const ReportActionSchema = z.lazy(() => z.object({
  report: z.string().min(1).max(600),
  child: ThreadIdSchema,
  parent: ThreadIdSchema,
  /** Current custodian; parent retains final disposition authority. No native outcome resolves work. */
  owner: ThreadIdSchema,
  custody: z.object({ kind: z.enum(["dispatch", "handoff"]), to: ThreadIdSchema, request: z.string().min(1).max(200) }).optional(),
  target: ReportActionTargetSchema,
  action: z.string().trim().min(1).max(400),
  version: z.number().int().positive(),
  at: z.number(),
  updatedAt: z.number(),
  disposition: z.union([z.object({ kind: z.literal("pending") }), ReportDispositionSchema]),
  landing: LandingSchema.optional(),
  /** Still pending after its landing was handed back and the notice delivered. */
  returned: z.literal(true).optional(),
  delivery: DeliverySchema.optional(),
}))
export type ReportAction = z.infer<typeof ReportActionSchema>
export interface ReportActionsPage { items: ReportAction[]; total: number; next?: string }

export function pendingReportAction(action: ReportAction): boolean {
  return ["pending", "defer", "reclaim", "dispatch", "handoff"].includes(action.disposition.kind)
}

/**
 * The whole `agents_settle` call for an action, as a wake offers it. The disposition is written out because a model told
 * only to add one sends a bare word, which is refused and costs another call. Finished work is the usual answer; the
 * words beside it leave the other kinds open.
 */
export function settleCall(action: { to: string; report: string; version: number; target: ReportActionTarget }, disposition: ReportDisposition = { kind: "resolve", evidence: "<what shows it's done>" }): string {
  const { to, report, version, target } = action
  return `agents_settle ${JSON.stringify({ to, report, version, target, disposition, clientKey: "<a new key>" })}, or another disposition kind`
}

/** When a report leaves its lead something to do: in every Fin's brief and `agents_report`'s description. */
export const REPORT_FOLLOW_UP_INSTRUCTIONS = "Local done/failed work left: give one short action and followUp {ref,version}. Use discussion:<slug> and a stable revision for a commitment, PR URL and full pull_request_status headCommit for a PR. Say draft, ready or queued, checks, next step and when to resume. Only real choices use question, options and decides. No followUp for advice, news or progress."
export const PR_REPORT_FOLLOW_UP = "For done or failed work needing review or action, give action and, for a local parent, followUp {ref,version}. For a PR use its URL and full pull_request_status headCommit. Say draft, ready or queued, checks and next step. If paused, say why and when to resume. Only real choices use done with question, options and decides instead. No followUp for news or progress."

/** Only an explicit discussion target opts into showing the next step in the roster. */
export function discussionTarget(target: ReportActionTarget): boolean {
  return /^discussion:[a-z0-9][a-z0-9._-]*$/i.test(target.ref)
}
export const PREVIOUS_REPORT_FOLLOW_UP = "When finished or failed work leaves something to do, add action and followUp {ref, version}: the thing itself and its exact version, such as a pull request and its commit SHA. It stays open until your lead settles that action. News and progress have no followUp, and a decision goes in question."
/** The line as briefs written before late December 2026 hold it. */
export const EARLIER_REPORT_FOLLOW_UP = "Local done/failed result leaving a next action: include action plus followUp:{ref,version} naming its stable target/version, such as a PR and exact SHA. Informational completion and progress omit followUp; questions/person decisions use their retained ask. Dispatch/handoff retains pending custody; source Apex explicitly resolves, dismisses or supersedes the exact action."

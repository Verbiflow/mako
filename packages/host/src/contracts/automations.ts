import { OutputSelectionSchema, OutputSeriesSchema, OUTPUT_MAX_BYTES } from "@mako/protocol/run-artifacts"
import { z } from "zod"
import { ACCESS_TIER_NAMES } from "./access.js"
import { sha256Hex } from "./sha256.js"
import { PROPOSAL_FIELDS } from "./config-proposals.js"
import { BRIEF_OBJECTIVE_LIMIT, BriefSchema, PlaceSchema, ReportStatusSchema, type Brief } from "./agents.js"
import { knownTimezone, parseCron } from "./automation-cron.js"
import { ExternalAddressSchema, ExternalRequestSchema, externalTrigger, AwayOrderSchema, WhenAwayWordSchema, automationClientKey, automationGraceMs, awayOrder, DEFAULT_AWAY_ORDER, PLACEMENT_REASONS, PLACEMENT_STEPS, scheduleOccurrence, type AwayStep } from "@mako/protocol/automations-cloud"
import type { JsonValue } from "./json.js"
import { localWords } from "@mako/protocol/computer-words"
import { ROUTE_LEVELS } from "./routing.js"

/**
 * Automations: a stored `agents_start` and what starts it.
 *
 * An automation is the brief, harness, model, access, place and worktree an
 * Apex would pass `agents_start`, kept in the project's
 * `.mako/automations.json` (committed, reviewed like code), with triggers that
 * start it, an optional gate that decides cheaply whether there's anything to
 * do, and limits on what it may spend. Each run is a top-level Thread, started
 * under the client key `automation:<id>:<occurrence>`, so a repeat of one
 * occurrence (a retry, a restart, a second press) reaches the same Thread.
 *
 * What is the person's alone stays on this Mac, in the host's data root and
 * keyed by project and automation: whether it's on, when it runs next, and its
 * run records. Cloning a repository never switches an automation on, and a
 * definition that changes after the person turned it on (a pull, an edit
 * outside Mako) pauses until they turn it on again.
 *
 * An agent reads automations and runs them through the `automation` tool; what
 * it creates, changes, deletes or turns on is a proposal the person approves
 * (`AutomationProposal`), from the ask in its Thread, the Inbox, or the
 * Automations view.
 *
 * Shapes here are stable: later slices add to them (a trigger a cloud receiver
 * delivers, a run's place), never reshape them.
 */

/* ------------------------------------------------------------------ */
/* the definition, as the project's file keeps it                       */
/* ------------------------------------------------------------------ */

/** Where the definitions live, relative to the project folder. */
export const AUTOMATIONS_FILE = ".mako/automations.json"
/** The file's shape; a file without `version` is the first one (`LegacyAutomationSchema`). */
export const AUTOMATIONS_FILE_VERSION = 2

/** Lowercase words and dashes: it names the automation in its file, its client keys and its branch templates. */
const AutomationIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/, "An automation's id is lowercase letters, digits, dots, dashes or underscores, at most 80.")

/** One sentence a fast model holds an incoming event to before a run starts ("only when the release is a major version"). */
export const RunWhenSchema = z.string().trim().min(1).max(500)

/** On a cron schedule, read in an IANA timezone (`UTC` when absent). */
const ScheduleTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("schedule"),
  cron: z.string().trim().min(1).max(120).refine((cron) => parseCron(cron).ok, { message: "Not a five-field cron schedule." }),
  timezone: z.string().min(1).max(64).default("UTC").refine(knownTimezone, { message: localWords("Not an IANA timezone this Mac knows.") }),
  runWhen: RunWhenSchema.optional(),
}))

/** When the project's HEAD moves to another commit; `branch` only while that branch is checked out. */
const CommitTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("commit"),
  branch: z.string().min(1).max(200).optional(),
  runWhen: RunWhenSchema.optional(),
}))

/** Run now only: the person's button or an agent's `run_now`. */
const ManualTriggerSchema = z.lazy(() => z.object({ kind: z.literal("manual") }))

/**
 * When a pull request one of the person's Threads opened, wherever it ran, has its head's checks settle with a failure,
 * and that Thread is gone (`PullChecks`, `workspaces/pull-checks.ts`): a Thread that still exists is told instead, and
 * no run starts. Only the person's own automations hear it; linked to their account, each head is claimed there so one
 * place handles it.
 */
const PullChecksTriggerSchema = z.lazy(() => z.object({ kind: z.literal("pull-checks") }))

/** Filters on an external event's fields, each a value or any of several. */
const EventFiltersSchema = z.lazy(() => z.record(z.string().min(1).max(80), z.union([z.string().max(400), z.array(z.string().max(400)).max(40)])))

/** A GitHub repository's event, delivered by the cloud account's receiver (a later slice). */
const GithubTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("github"),
  event: z.enum(["release", "push", "pull_request", "check_failed", "issue_comment", "issues", "workflow_run"]),
  /** `owner/name`. */
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  filters: EventFiltersSchema.optional(),
  runWhen: RunWhenSchema.optional(),
}))

/** A Slack event, delivered by the cloud account's receiver (a later slice). */
const SlackTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("slack"),
  event: z.enum(["message", "mention", "reaction"]),
  channels: z.array(z.string().min(1).max(120)).max(40).default([]),
  filters: EventFiltersSchema.optional(),
  runWhen: RunWhenSchema.optional(),
}))

/** A Linear event, delivered by the cloud account's receiver (a later slice). */
const LinearTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("linear"),
  event: z.enum(["issue_created", "issue_updated", "comment"]),
  team: z.string().min(1).max(120).optional(),
  filters: EventFiltersSchema.optional(),
  runWhen: RunWhenSchema.optional(),
}))

/** A Sentry event, delivered by the cloud account's receiver (a later slice). */
const SentryTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("sentry"),
  event: z.enum(["issue_created", "issue_regressed", "alert"]),
  project: z.string().min(1).max(120).optional(),
  filters: EventFiltersSchema.optional(),
  runWhen: RunWhenSchema.optional(),
}))

/** A signed HTTP call to the account's endpoint (a later slice). `secret` names a secret the account keeps, never its value: the file is committed. */
const WebhookTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("webhook"),
  secret: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/, "A webhook names its secret, never its value."),
  /** Deliveries within this window start one run, whose cause counts them (`batch`). */
  coalesce: z.object({ windowS: z.number().int().min(1).max(3600) }).optional(),
  filters: EventFiltersSchema.optional(),
  runWhen: RunWhenSchema.optional(),
}))

/**
 * A trigger this build can't read (a kind from a newer Mako, or a shape it doesn't know), kept word for word so a save
 * never loses it. It never fires; `why` says what was wrong with it.
 */
const UnsupportedTriggerSchema = z.lazy(() => z.object({
  kind: z.literal("unsupported"),
  raw: z.json(),
  why: z.string().max(400),
}))

export const AutomationTriggerSchema = z.lazy(() => z.discriminatedUnion("kind", [
  ScheduleTriggerSchema,
  CommitTriggerSchema,
  ManualTriggerSchema,
  PullChecksTriggerSchema,
  GithubTriggerSchema,
  SlackTriggerSchema,
  LinearTriggerSchema,
  SentryTriggerSchema,
  WebhookTriggerSchema,
  UnsupportedTriggerSchema,
]))
export type AutomationTrigger = z.infer<typeof AutomationTriggerSchema>
export type ScheduleTrigger = z.infer<typeof ScheduleTriggerSchema>
export type AutomationTriggerKind = AutomationTrigger["kind"]

/** The triggers this host fires. */
export const LIVE_TRIGGER_KINDS = ["schedule", "commit", "manual", "pull-checks"] as const satisfies readonly AutomationTriggerKind[]
/** The triggers the cloud account's receivers fire, once the automation is registered there (`AutomationLocal.cloudRegistered`). */
export const CLOUD_TRIGGER_KINDS = ["github", "slack", "linear", "sentry", "webhook"] as const satisfies readonly AutomationTriggerKind[]

/** Whether this host fires `trigger`. */
export function triggerFiresHere(trigger: AutomationTrigger): boolean {
  return LIVE_TRIGGER_KINDS.some((kind) => kind === trigger.kind)
}

/** Whether the cloud fires `trigger`, never this host. */
export function triggerFiresInCloud(trigger: AutomationTrigger): boolean {
  return CLOUD_TRIGGER_KINDS.some((kind) => kind === trigger.kind)
}

/** Whether `trigger` is live: this host's, or the cloud's once the automation is registered there. */
export function triggerLive(trigger: AutomationTrigger, cloudRegistered: boolean | undefined): boolean {
  return triggerFiresHere(trigger) || (cloudRegistered === true && triggerFiresInCloud(trigger))
}

/**
 * Where a run starts and what it runs on: `agents_start`'s own fields. `workspace.branch` is a template: `{date}`
 * (the occurrence's day, `YYYY-MM-DD`), `{time}` (`HHMM`), `{automation}` (its id) and `{run}` (the occurrence)
 * are filled in per run (`branchFor`).
 */
export const AutomationStartSchema = z.lazy(() => z.object({
  /** A harness id; absent: the person's first harness with room. */
  harness: z.string().min(1).max(40).optional(),
  /** A model the harness lists, by id or name; absent: what the person uses there. */
  model: z.string().min(1).max(200).optional(),
  reasoning: z.string().min(1).max(40).optional(),
  /** The number of the person's rule for Fins it follows (Settings › Models). */
  rule: z.number().int().positive().max(64).optional(),
  access: z.enum(ACCESS_TIER_NAMES).default("edits"),
  /**
   * The preferred place: `here` (the device that turned it on), `device:<name>` (a device of the person's by its
   * name), or `cloud`. Every place is equal: the account offers each occurrence there first.
   */
  place: PlaceSchema.default("here"),
  /**
   * Where an occurrence goes when its preferred place can't take it, in order (`@mako/protocol/automations-cloud`'s
   * `AwayStep`): another online device of the person's (`devices`), the cloud (`cloud`), then waiting for the preferred
   * device within a grace that scales with its cadence (`wait`, `automationGrace`); past it, missed. Or its first word:
   * `queue` (`["wait"]`), `cloud` (`["cloud"]`), `skip` (`[]`). Absent from a file, `queue`, as before the list, so an
   * older definition keeps its fingerprint; a new one writes `DEFAULT_AWAY_ORDER` (`newAwayOrder`).
   */
  whenAway: z.union([WhenAwayWordSchema, AwayOrderSchema]).default("queue"),
  /** Its own worktree: on `branch` if it exists, else a new branch from `base`. Absent: the project folder. */
  workspace: z.object({ base: z.string().min(1).max(200).optional(), branch: z.string().min(1).max(200).optional() }).optional(),
}))
export type AutomationStart = z.infer<typeof AutomationStartSchema>

/** A start's away order, from either way its file writes it. */
export function awayOrderOf(start: Pick<AutomationStart, "whenAway">): AwayStep[] {
  return awayOrder(start.whenAway)
}

/**
 * A new automation's away order, written out so the account tries another device and the cloud before it waits. A
 * definition read from a file without one keeps `queue`, as before the order.
 */
export function newAwayOrder(): AwayStep[] {
  return [...DEFAULT_AWAY_ORDER]
}

/** The device a place names (`device:<name>`), or undefined for `here` and `cloud`. */
export function placeDevice(place: string): string | undefined {
  return place.startsWith("device:") ? place.slice("device:".length) : undefined
}

/** Whether `place` names this device, called `self`: `here`, or `device:<its name>` (case aside). */
export function placeIsSelf(place: string, self: string | undefined): boolean {
  const device = placeDevice(place)
  return place === "here" || (device !== undefined && self !== undefined && device.trim().toLowerCase() === self.trim().toLowerCase())
}

/**
 * How late a missed occurrence may still start, by how often it runs (`automationGraceMs`): 30 minutes hourly or more
 * often, 12 hours up to daily, 24 hours weekly or rarer. A Mac's catch-up after sleep and the account's wait both use it.
 */
export function automationGrace(definition: Pick<AutomationDefinition, "triggers">, at: number): number {
  return automationGraceMs(definition.triggers, at)
}

/** A cheap deterministic check before a run: exit 0 runs, exit 1 skips, anything else fails. */
export const AutomationGateSchema = z.lazy(() => z.object({
  /** Run with the login shell in the project folder. Its stdout, when a JSON object, is the run's context; its `key`, the dedupe key. */
  command: z.string().trim().min(1).max(2000),
  timeoutS: z.number().int().min(1).max(900).default(60),
}))

export const AutomationLimitsSchema = z.lazy(() => z.object({
  /** What a trigger does while a run is still going: `skip` records it skipped, `queue` starts it when that run ends. */
  overlap: z.enum(["skip", "queue"]).default("skip"),
  /** Runs started in any 24 hours, at most. */
  maxRunsPerDay: z.number().int().min(1).max(96).optional(),
  /** A run still at work after this long is stopped and counts as failed. */
  timeoutMin: z.number().int().min(1).max(1440).default(60),
  /** Tokens one run may spend: its Thread runs as a goal with this budget, which stops it when spent. */
  tokenBudget: z.number().int().min(10_000).max(100_000_000).optional(),
}))
export type AutomationLimits = z.infer<typeof AutomationLimitsSchema>

/** What a run leaves: a pull request, a report in its Thread, or changes it made (`act`). */
export const AutomationResultSchema = z.enum(["pull-request", "report", "act"])
export type AutomationResult = z.infer<typeof AutomationResultSchema>

/** `new`: a Thread a run. `standing`: one Thread every run writes to, each run its next message. */
export const AutomationThreadSchema = z.enum(["new", "standing"])

/**
 * Where its work goes, decided once when the person approves it (design §25). `new`: a Thread of its own each run, as
 * before. `apex:<handle>`: that Apex owns it: with `thread: standing` each run is a task in the Apex's own Thread, with
 * `thread: new` a Fin Mako starts for it, whose report the Apex hears as any Fin's. `route`: each run goes to the Apex
 * the router says handles it (`clear` or `likely`), else a Thread of its own; for triggers whose events vary (an issue
 * anywhere in a repository, a Sentry project), never for a schedule that does the same work each run.
 */
export const AutomationToSchema = z.string().regex(/^(new|route|apex:[A-Za-z0-9][A-Za-z0-9._-]{0,119})$/, "to is new, route, or apex:<handle>.")

/** The Apex an automation names as its owner (`to: apex:<handle>`): its handle, or undefined. */
export function automationOwner(definition: Pick<AutomationDefinition, "to">): string | undefined {
  return definition.to.startsWith("apex:") ? definition.to.slice(5) : undefined
}

/** Absent keeps the original Thread notices and failure handling. */
export const AutomationDeliverySchema = z.enum(["silent", "inbox", "desktop"])
export type AutomationDelivery = z.infer<typeof AutomationDeliverySchema>

/** One automation as the project's file keeps it. */
export const AutomationDefinitionSchema = z.object({
  /** Each device owns its slots. Only the on/off switch travels. */
  execution: z.literal("per-device").optional(),
  id: AutomationIdSchema,
  name: z.string().trim().min(1).max(120),
  /**
   * `agents_start`'s brief: objective, doneWhen, boundaries, output. A run sends it as one message (`automationBriefText`),
   * so all of it together fits what a Fin's objective holds, and a run never cuts it.
   */
  prompt: BriefSchema.refine((brief) => automationBriefText(brief).length <= BRIEF_OBJECTIVE_LIMIT, { message: `An automation's prompt holds at most ${BRIEF_OBJECTIVE_LIMIT.toLocaleString("en-US")} characters in all.` }),
  start: AutomationStartSchema.default({ access: "edits", place: "here", whenAway: "queue" as const }),
  thread: AutomationThreadSchema.default("new"),
  to: AutomationToSchema.default("new"),
  address: ExternalAddressSchema.optional(),
  triggers: z.array(AutomationTriggerSchema).max(8).default([{ kind: "manual" }]),
  gate: AutomationGateSchema.optional(),
  limits: AutomationLimitsSchema.default({ overlap: "skip", timeoutMin: 60 }),
  notificationDelivery: AutomationDeliverySchema.optional(),
  outputs: z.array(OutputSelectionSchema).min(1).max(4).refine(rows => new Set(rows.map(row => row.name)).size === rows.length, "Each output needs its own name.").optional(),
  result: AutomationResultSchema.default("report"),
}).refine(({ outputs, start, thread, to, execution }) => !outputs || (
  !execution && start.place === "here" && thread === "new" && to === "new" && awayOrderOf(start).every(step => step === "wait")
), "Private outputs need a new local Thread with no fallback.").refine(({ execution, start, triggers, thread, to }) => !execution || (
  start.place === "here" && awayOrderOf(start).every(step => step === "wait") && thread === "new" && to === "new" &&
  triggers.every(trigger => trigger.kind === "schedule" || trigger.kind === "manual")
), "Per-device schedules run here with no fallback, in a new Thread or by hand.").refine(({ address, to, start, thread, triggers, limits, gate }) => !address || (
  to === `apex:${address.apex}` && thread === "new" && start.place === "here" && awayOrderOf(start).every(step => step === "wait") &&
  ["ask", "plan", "chat", "deny"].includes(start.access) && !gate && limits.overlap === "skip" &&
  triggers.length > 0 && triggers.every(trigger => externalTrigger(address, trigger))
), "An external address takes comments or messages for its named Apex in a new local Fin. Use restricted access, no gate, no fallback and skip overlap.")
export type AutomationDefinition = z.infer<typeof AutomationDefinitionSchema>

/** The scheduler supplies the installation’s minute. The mock desk supplies a fixed one. */
export function tidyDefinition(timezone: string, minute: number): AutomationDefinition {
  return AutomationDefinitionSchema.parse({
    id: "tidy-finished-work",
    name: "Tidy finished work",
    execution: "per-device",
    notificationDelivery: "inbox",
    prompt: {
      objective: "Review quiet Threads on this device. Suggest Done only when the answer, verification or your confirmation covers the whole request.",
      boundaries: ["Read only. Never archive, delete or mark anything Done.", "Use a low-cost utility model for uncertain cases only."],
    },
    start: { access: "chat", place: "here", whenAway: "queue" },
    triggers: [{ kind: "schedule", cron: `${minute} */6 * * *`, timezone }],
    limits: { overlap: "skip", maxRunsPerDay: 4, timeoutMin: 1, tokenBudget: 10_000 },
  })
}

/**
 * What a definition holds, as the `automation` tool's list says it to an agent writing a create: the schema above in
 * a line each, `?` optional, `=` its default. The host checks a proposal against the schema and says what's wrong.
 */
export const AUTOMATION_DEFINITION_GUIDE = [
  "id: lowercase letters, digits, . _ -, at most 80; name: up to 120 characters; prompt: {objective, doneWhen?: [..], boundaries?: [..], output?: what its report carries}",
  "start?: {harness?: claude|codex|cursor|grok|opencode|devin, model?, reasoning?, rule?: n, access = edits (plan|chat|ask|edits|auto|full|deny), place = here (here|cloud|device:<name>), whenAway = [devices, cloud, wait] for a create (an ordered list of devices|cloud|wait: where a run goes when its place is away; [wait] for one that reads this device's own history), workspace?: {base?, branch?, may hold {date} {time} {automation} {run}}}",
  "execution? Set per-device to run a schedule on each device independently. Use here, queue, new and only manual or schedule triggers.",
  "thread = new (new|standing)",
  "to = new (new: a Thread of its own each run | apex:<handle>: that Apex owns it; standing, each run is a task in its Thread; new, a Fin of it | route: each run goes to the Apex that handles it, for events that vary)",
  "triggers = [{kind: manual}], up to 8: {kind: schedule, cron: five fields, timezone = UTC} | {kind: commit, branch?} | {kind: manual} | {kind: pull-checks} (checks failed on a pull request one of the person's Threads opened and that Thread is gone; theirs only, no runWhen) | {kind: github, event: release|push|pull_request|check_failed|issue_comment|issues|workflow_run, repo: owner/name} | {kind: slack, event: message|mention|reaction, channels?} | {kind: linear, event: issue_created|issue_updated|comment, team?} | {kind: sentry, event: issue_created|issue_regressed|alert, project?} | {kind: webhook, secret: its name, coalesce?: {windowS}}; all but manual and pull-checks take runWhen?: one sentence an event must meet, and the cloud's (github on) filters?: {field: value or [values]}",
  "gate?: {command: exit 0 runs, 1 skips; timeoutS = 60}",
  "limits?: {overlap = skip (skip|queue), maxRunsPerDay?, timeoutMin = 60, tokenBudget?}",
  "notificationDelivery?: silent|inbox|desktop for findings and failures. Omit for the usual Thread notices.",
  'outputs?: [{name: "Daily report", file: "daily.html"}] for private account storage. Propose 1–4 unique names (1–80 characters) for the person to approve. Requires sign-in and shared project identity. Set thread = new, to = new (even from an Apex), start.place = here, start.whenAway = [wait] (no fallback). Omit execution. Write nonempty, self-contained files up to 4 MiB each directly in MAKO_THREAD_DATA_DIR. Use simple filenames up to 120 characters (ASCII letters, digits, dots, underscores, hyphens). Start with a letter or digit. Avoid trailing dots and reserved device names.',
  "result = report (report|pull-request|act)",
  "address?: {service: github|linear|slack, installation, scope: repository, team or channel ID, actors: [sender IDs], apex: its Thread ID, delegates?: [Apex Thread IDs]}: takes a github issue_comment, linear comment or slack message|mention for that Apex; with it, to = apex:<apex>, thread = new, place = here, whenAway = [wait], access plan|chat|ask|deny, no gate, overlap = skip. Stable IDs only, never a credential",
  "A create turns on when the person approves it: don't propose an enable after it. startOff: true leaves it off once approved (a template, or one they turn on later).",
].join("\n")
/** What a writer may leave out: every default filled on reading. */
export type AutomationDefinitionInput = z.input<typeof AutomationDefinitionSchema>

/** The file: `{ version: 2, automations: [...] }`. */
export const AutomationsFileSchema = z.lazy(() => z.object({
  version: z.literal(AUTOMATIONS_FILE_VERSION),
  automations: z.array(z.json()).max(100),
}))

/**
 * The first shape, read and never written: a plain `prompt`, and `trigger` as `"files" | "commit" | "manual"` or
 * `{ kind, … }`. Read as `triggers[0]` with default start settings; `files` and the Slack, Gmail and Calendar stubs
 * become `unsupported`, since they can't fire.
 */
export const LegacyAutomationSchema = z.lazy(() => z.object({
  id: z.string().max(200).optional(),
  name: z.string().max(400).optional(),
  prompt: z.string().max(200_000).optional(),
  trigger: z.json().optional(),
  paths: z.json().optional(),
}))

/* ------------------------------------------------------------------ */
/* what this Mac keeps of each                                          */
/* ------------------------------------------------------------------ */

/** Why an automation that's on doesn't run, and what turns it back on. */
const AutomationPauseSchema = z.lazy(() => z.object({
  kind: z.enum(["failures", "changed", "invalid"]),
  /** In words, for its row: "Paused after 3 failed runs in a row: …". Turning it on again clears it. */
  reason: z.string().max(1000),
  at: z.number(),
}))

/**
 * An automation's one switch, as this device last knew it (`@mako/protocol/automations-cloud`, `SWITCHES_PATH`): the
 * account holds it for every device, and `AutomationLocal.enabled` mirrors it here.
 */
const AutomationSwitchedSchema = z.lazy(() => z.object({
  at: z.number(),
  by: z.enum(["decision", "kept", "default"]),
  /** Decided here, and not yet the account's. */
  pending: z.literal(true).optional(),
  /** The account couldn't be reached with it: its other devices haven't heard, and its row says so. */
  waiting: z.literal(true).optional(),
  /** Deleted here: the account is told, then nothing of it is kept. */
  gone: z.object({ name: z.string() }).optional(),
  /** The one device that runs it while it can. `self`: this one. */
  home: z.object({ self: z.boolean(), name: z.string().optional() }).optional(),
  /** Another checkout of the same project on this device runs it; this one only shows it. */
  copyOf: z.string().optional(),
}))
export type AutomationSwitched = z.infer<typeof AutomationSwitchedSchema>

/** What this Mac keeps of one automation: never in the shared file. */
export const AutomationLocalSchema = z.lazy(() => z.object({
  /** On or off: signed in, the account's one switch for every device (`switched`); signed out, this device's. */
  enabled: z.boolean(),
  switched: AutomationSwitchedSchema.optional(),
  /**
   * The fingerprint (`automationFingerprint`) of the definition the person approved: turning it on, saving it in Mako,
   * approving an agent's proposal, or reviewing a change before Run now. Nothing runs any other definition: one whose
   * file says something else is paused until the person approves what it says now, seeing the change first.
   */
  approved: z.string().max(80).optional(),
  /** The definition itself as they approved it, so every card shows what changed since: the approved, then the current. */
  approvedDefinition: z.json().optional(),
  paused: AutomationPauseSchema.optional(),
  /** Failed runs in a row; a completed run sets it back to 0. */
  failures: z.number().int().min(0).default(0),
  /** When its schedule fires next. */
  nextRunAt: z.number().optional(),
  /** The last occurrence its schedule fired for, or passed over. */
  scheduledThrough: z.number().optional(),
  /** The commit its commit trigger last saw. */
  head: z.string().max(80).optional(),
  /** When it was turned on, which no catch-up reaches behind. */
  enabledAt: z.number().optional(),
  /**
   * The cloud account registered its GitHub, Slack, Linear, Sentry or webhook triggers: they fire there. Unset, those
   * triggers wait for the cloud, and its row says so.
   */
  cloudRegistered: z.boolean().optional(),
  /** Why the cloud account wouldn't register it (a repository Mako's GitHub App can't read), in its words; its row says so. */
  cloudIssue: z.string().max(1000).optional(),
  /** Older builds kept notes inline. Preserve even overlong notes until copied to Markdown. */
  memory: z.object({ text: z.string(), at: z.number() }).optional(),
}))
export type AutomationLocal = z.infer<typeof AutomationLocalSchema>

/** Turns on after three failed runs in a row. */
export const AUTOMATION_PAUSE_AFTER_FAILURES = 3
/** Queued runs past this many are recorded skipped. */
export const AUTOMATION_QUEUE_LIMIT = 3
/** Run records kept for each automation. */
export const AUTOMATION_RUNS_KEPT = 100

/* ------------------------------------------------------------------ */
/* runs                                                                 */
/* ------------------------------------------------------------------ */

/**
 * How a run stands. `fired` while its Thread works; `completed` or `failed` once that Thread's turn ends, with its
 * result; `queued` until the run before it ends (`overlap: queue`), or, the account's, while it waits for its preferred
 * device. `skipped` (another run was going, the daily cap, `runWhen`), `gate-skipped` (the gate's exit 1 or its key
 * already ran) and `failed-to-start` never had a Thread. `elsewhere`: another of the person's devices took it (its
 * `placed` says which and why). `missed`: it waited for its preferred device past its grace.
 */
const AutomationRunStatusSchema = z.enum(["queued", "fired", "skipped", "gate-skipped", "failed-to-start", "completed", "failed", "elsewhere", "missed"])
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>

/** What started a run. */
const AutomationCauseSchema = z.lazy(() => z.discriminatedUnion("kind", [
  /** Its schedule, for the occurrence at `at`; `catchUp` when it was missed while the Mac slept or Mako was closed. */
  z.object({ kind: z.literal("schedule"), at: z.number(), catchUp: z.literal(true).optional() }),
  z.object({ kind: z.literal("commit"), head: z.string().max(80), subject: z.string().max(400).optional() }),
  /** Run now, by the person. */
  z.object({ kind: z.literal("person") }),
  /** `run_now` by an agent: its conversation, and the ask its person allowed when it was below full access. */
  z.object({ kind: z.literal("agent"), conversation: z.string().max(200), ask: z.string().max(200).optional() }),
  /**
   * An external event the cloud's receiver took: `id` the provider's stable delivery, release or comment id; `batch` the
   * webhook deliveries one run coalesced. Its occurrence is named by the cloud only (`github-release-<id>`, …).
   */
  z.object({
    kind: z.literal("event"),
    source: z.enum(["github", "slack", "linear", "sentry", "webhook"]),
    event: z.string().max(80),
    id: z.string().max(200),
    summary: z.string().max(400),
    url: z.string().max(400).optional(),
    batch: z.number().int().min(1).max(500).optional(),
  }),
]))
export type AutomationCause = z.infer<typeof AutomationCauseSchema>

/**
 * How a run's agent ends it, through the `automation` tool's `result`: whether the person hears of it (`silent` when
 * nothing needs them), what it came to, and its line in a few words. `title` is what the run is now (state and object,
 * four to eight words); `summary` the next step (six to fourteen).
 */
export const AutomationRunReportSchema = z.lazy(() => z.object({
  decision: z.enum(["notify", "silent"]),
  outcome: z.enum(["findings", "no-findings", "changed", "needs-you"]),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(400),
  /** Plain text only. Navigation belongs to the desk, never the reporting agent. */
  items: z.array(z.string().trim().min(1).max(240)).min(1).max(10).optional(),
  at: z.number(),
}))
export type AutomationRunReport = z.infer<typeof AutomationRunReportSchema>

/** What a run's Thread spent, from the usage its turns recorded (`LiveRequest.spend`). */
const AutomationRunUsageSchema = z.lazy(() => z.object({
  /** Every token its turns read and wrote, cache reads included. */
  tokens: z.number().int().nonnegative(),
  /** At API prices, when the harness or Mako's table priced it; never a bill. */
  usd: z.number().nonnegative().optional(),
}))
export type AutomationRunUsage = z.infer<typeof AutomationRunUsageSchema>

const AutomationOutputSchema = OutputSelectionSchema.extend({
  series: OutputSeriesSchema,
  occurrence: z.string().min(1).max(200),
  at: z.number(),
  state: z.enum(["pending", "kept", "error"]),
  sha256: OutputSeriesSchema.optional(),
  bytes: z.number().int().positive().max(OUTPUT_MAX_BYTES).optional(),
  revision: z.number().int().positive().optional(),
  why: z.string().max(200).optional(),
})
export type AutomationOutput = z.infer<typeof AutomationOutputSchema>

/** One run, from its trigger to its Thread's result. */
export const AutomationRunSchema = z.lazy(() => z.object({
  outputs: z.array(AutomationOutputSchema).max(4).optional(),
  notificationDelivery: AutomationDeliverySchema.optional(),
  /** The first occurrence of an unchanged finding or failure, even after a restart. */
  noticeAt: z.number().optional(),
  /** Last account revision observed here, separate from the local turn and its private result. */
  external: z.object({ request: ExternalRequestSchema, seq: z.number().int().positive(), stopSent: z.boolean().optional() }).optional(),
  /** Names the run within its automation: a schedule's slot (`2026-11-19T06:17Z`), `commit-<sha>`, `now-<key>`. */
  occurrence: z.string().min(1).max(200),
  automation: AutomationIdSchema,
  project: z.string().min(1).max(4096),
  /** `automation:<id>:<occurrence>`: the Thread a repeat of this run reaches. */
  clientKey: z.string().max(400),
  cause: AutomationCauseSchema,
  status: AutomationRunStatusSchema,
  /** When it was recorded. */
  at: z.number(),
  /** When its Thread started working. */
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  /** Why it was skipped, didn't start or failed, in words. */
  why: z.string().max(2000).optional(),
  /** A skipped run merged into the one that was going. */
  mergedInto: z.string().max(200).optional(),
  /**
   * The fingerprint of the approved definition it runs, fixed when it was recorded: a queued or recovered run starts only
   * while that is still the approved one, from the approved definition, never from what the file says by then.
   */
  approved: z.string().max(80).optional(),
  /** Its trigger's `runWhen`, checked: a skip keeps status `skipped` with `why` its reason; a pass says it was checked. */
  runWhen: z.object({ verdict: z.enum(["run", "skip"]), reason: z.string().max(400), model: z.string().max(80).optional() }).optional(),
  /** What its gate said: its dedupe key and the JSON object it printed. */
  gate: z.object({ key: z.string().max(400).optional(), context: z.json().optional() }).optional(),
  /**
   * Where `to` sent it: the Apex that took it and how (`named` by its definition, or `routed`, with the router's level
   * and why), `fin` when it runs as a Fin of that Apex; or `missed`, why it ran as a Thread of its own instead.
   */
  to: z.object({
    apex: z.string().max(200).optional(),
    name: z.string().max(120).optional(),
    via: z.enum(["named", "routed"]),
    level: z.enum(ROUTE_LEVELS).optional(),
    why: z.string().max(200).optional(),
    fin: z.literal(true).optional(),
    missed: z.string().max(400).optional(),
  }).optional(),
  /**
   * The checkout it works in, when that's a pull request's and not its project's (`pull-checks`): `folder` as it is, or
   * with `worktree`, a new worktree of the repository at `folder` on `branch`; with `pull`, that pull request's head
   * branch, fetched and tracking the remote's when only the remote has it.
   */
  checkout: z.object({ folder: z.string().min(1).max(4096), branch: z.string().min(1).max(200), worktree: z.literal(true).optional(), pull: z.number().int().positive().optional() }).optional(),
  /** Its Thread: the conversation on this host, its Thread id once known, and the message this run sent. */
  thread: z.object({ conversation: z.string().max(200), thread: z.string().max(200).optional(), request: z.string().max(200), place: z.string().max(200).optional(), branch: z.string().max(200).optional() }).optional(),
  /** How its Thread's turn ended, in a Fin report's words: done, failed, blocked or needs-input, and its last reply. */
  result: z.object({ status: ReportStatusSchema, summary: z.string().max(4000), pullRequest: z.string().max(400).optional() }).optional(),
  /**
   * The cloud account holds this occurrence (`@mako/protocol/automations-cloud`): `seq` is its record's there, `thread`
   * its cloud Thread once made. Its record follows the account's (`AutomationCloud`'s runs feed), not this Mac's clock.
   */
  cloud: z.object({ seq: z.number().int().nonnegative(), thread: z.string().max(200).optional() }).optional(),
  /** Its agent's result (`AutomationRunReport`); a `silent` one is a quiet run: no notice, no Inbox, its Thread archived. */
  report: AutomationRunReportSchema.optional(),
  /** What it spent, once its Thread's turn ended. */
  usage: AutomationRunUsageSchema.optional(),
  /** Its Thread was archived: quiet, or read after it ended (`archiveOnceRead`). */
  archived: z.literal(true).optional(),
  /** Quiet in a Thread that isn't its own (a standing Thread's, an Apex's): its exchange is folded out of that Thread's transcript (`LiveRequest.quiet`). */
  folded: z.literal(true).optional(),
  /**
   * Where the account placed it and why (`@mako/protocol/automations-cloud`'s `Placement`): `where` the place that took
   * it by name (a device's, or `cloud`), absent while it waits.
   */
  placed: z.object({
    step: z.enum(PLACEMENT_STEPS),
    preferred: z.string().max(120),
    reason: z.enum(PLACEMENT_REASONS).optional().catch(undefined),
    until: z.number().optional(),
    graceMs: z.number().int().nonnegative().optional(),
    where: z.string().max(120).optional(),
  }).optional(),
}))
export type AutomationRun = z.infer<typeof AutomationRunSchema>

type NoticeRun = Pick<AutomationRun, "status" | "report" | "notificationDelivery" | "at" | "endedAt" | "noticeAt">

/** Only an explicit finding or request needs a review. A failure takes precedence over a partial report. */
export function automationNotice(run: NoticeRun): "failed" | "finished" | undefined {
  if (run.notificationDelivery === "silent") return undefined
  if (run.status === "failed" || run.status === "failed-to-start") return "failed"
  if (run.notificationDelivery && run.status === "completed" && run.report?.decision === "notify" &&
    (run.report.outcome === "findings" || run.report.outcome === "needs-you")) return "finished"
  return undefined
}

/** Whether a run ended quiet: its agent said nothing needs the person. */
export function runQuiet(run: Pick<AutomationRun, "status" | "report">): boolean {
  return run.status === "completed" && run.report?.decision === "silent"
}

/** One day's runs on an automation's strip: done, quiet, failed and missed. */
const AutomationDaySchema = z.lazy(() => z.object({
  /** The day's start, in the host's timezone. */
  day: z.number(),
  done: z.number().int().nonnegative(),
  quiet: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  missed: z.number().int().nonnegative(),
}))
export type AutomationDay = z.infer<typeof AutomationDaySchema>

/** An automation's last seven days: a day each, oldest first, how many runs started, and what one spends. */
const AutomationWeekSchema = z.lazy(() => z.object({
  days: z.array(AutomationDaySchema).max(7),
  /** Runs whose Thread started in the seven days. */
  runs: z.number().int().nonnegative(),
  /** The mean tokens of the runs that recorded usage (up to the last ten); absent before one has. */
  tokensPerRun: z.number().int().nonnegative().optional(),
}))
export type AutomationWeek = z.infer<typeof AutomationWeekSchema>

/**
 * The seven days up to `now` (the host's local days) of `runs`: each run counted once, on the day it was recorded.
 * Quiet is a completed run whose agent said silent; failed takes those that didn't start; missed, the occurrences
 * this Mac was away for.
 */
export function automationWeek(runs: readonly AutomationRun[], now: number): AutomationWeek {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const days: AutomationDay[] = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today)
    day.setDate(day.getDate() - (6 - index))
    return { day: day.getTime(), done: 0, quiet: 0, failed: 0, missed: 0 }
  })
  const from = days[0]!.day
  let started = 0
  for (const run of runs) {
    if (run.at < from || run.at > now) continue
    const day = [...days].reverse().find((each) => each.day <= run.at)
    if (!day) continue
    if (run.thread || run.status === "fired" || run.status === "completed" || run.status === "failed") started += 1
    if (run.status === "missed") day.missed += 1
    else if (runQuiet(run)) day.quiet += 1
    else if (run.status === "completed") day.done += 1
    else if (run.status === "failed" || run.status === "failed-to-start") day.failed += 1
  }
  const spent = runs.filter((run) => run.usage !== undefined).slice(0, 10)
  const tokensPerRun = spent.length ? Math.round(spent.reduce((sum, run) => sum + run.usage!.tokens, 0) / spent.length) : undefined
  return { days, runs: started, ...(tokensPerRun !== undefined && { tokensPerRun }) }
}

/**
 * A schedule occurrence's name (`2026-11-19T06:17Z`) and the client key every repeat of one occurrence starts under,
 * the same on this Mac and in the cloud: the open protocol's.
 */
export { automationClientKey, scheduleOccurrence }

/** A run's branch: the template with `{date}`, `{time}`, `{automation}` and `{run}` filled in; `at` read in `timezone`. */
export function branchFor(template: string, input: { id: string; occurrence: string; at: number; timezone?: string }): string {
  const zone = input.timezone ?? "UTC"
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(input.at)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((each) => each.type === type)?.value ?? "00"
  const filled = template
    .replaceAll("{date}", `${part("year")}-${part("month")}-${part("day")}`)
    .replaceAll("{time}", `${part("hour")}${part("minute")}`)
    .replaceAll("{automation}", input.id)
    .replaceAll("{run}", input.occurrence)
  // A ref Git takes: no spaces, colons or doubled dots.
  return filled.replace(/[\s:~^?*[\\]+/g, "-").replace(/\.\.+/g, ".").replace(/\/+$/, "").slice(0, 200)
}

/* ------------------------------------------------------------------ */
/* proposals                                                            */
/* ------------------------------------------------------------------ */

/**
 * An agent's create, update, delete or enable of an automation: the first kind of config proposal
 * (`contracts/config-proposals.ts`), and its lifecycle's. Its `base` is the file's definition's fingerprint when
 * proposed.
 */
export const AutomationProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  project: z.string().min(1).max(4096),
  automation: AutomationIdSchema,
  /**
   * What its card shows the change from (absent for create): the definition the person approved, when there is one, so
   * an edit to the file before the proposal shows in its diff too; else the file's as it stood when proposed.
   */
  before: z.json().optional(),
  /** The definition it would write (absent for delete); for enable, the file's, which turning it on approves. */
  after: z.json().optional(),
  /**
   * A create its agent asked to leave off (a template, or one the person turns on later): approving writes it and
   * approves it, off. Absent, approving a create turns it on, as its card says.
   */
  startOff: z.literal(true).optional(),
}))
export type AutomationProposal = z.infer<typeof AutomationProposalSchema>

/**
 * The fingerprint of a proposal's `before`, when it reads as a definition: the `base` of a proposal kept before `base`
 * was, or forwarded from a cloud Thread's older build.
 */
export function beforeFingerprint(before: JsonValue | undefined): string | undefined {
  const definition = AutomationDefinitionSchema.safeParse(before).data
  return definition && automationFingerprint(definition)
}


/** The parts of a definition a proposal's diff names, in the order a card shows them. */
const AUTOMATION_DIFF_FIELDS = ["name", "prompt", "triggers", "start", "limits", "gate", "thread", "to", "address", "execution", "notificationDelivery", "result", "outputs"] as const
type AutomationDiffField = (typeof AUTOMATION_DIFF_FIELDS)[number]

/** One part that changes, before and after; absent on a side that doesn't have it. */
export type AutomationDiffEntry = {
  field: AutomationDiffField
  before?: JsonValue
  after?: JsonValue
}

/** A JSON object, as a definition or a gate's output is one. */
const JsonRecordSchema = z.lazy(() => z.record(z.string(), z.json()))

/** What changes between two definitions, part by part; every part for a create or a delete. */
export function automationDiff(before: JsonValue | undefined, after: JsonValue | undefined): AutomationDiffEntry[] {
  const record = (value: JsonValue | undefined): Record<string, JsonValue> => JsonRecordSchema.safeParse(value).data ?? {}
  const was = record(before)
  const now = record(after)
  // `to` at its default says nothing: a definition from before it reads the same as one that writes it out.
  const side = (record: Record<string, JsonValue>, field: AutomationDiffField) => (field === "to" && record.to === "new" ? undefined : record[field])
  return AUTOMATION_DIFF_FIELDS.flatMap((field) => {
    const a = side(was, field)
    const b = side(now, field)
    if (JSON.stringify(a) === JSON.stringify(b)) return []
    return [{ field, ...(a !== undefined && { before: a }), ...(b !== undefined && { after: b }) }]
  })
}

/* ------------------------------------------------------------------ */
/* what windows read                                                    */
/* ------------------------------------------------------------------ */

/**
 * How an automation stands: `off`; `on`; `paused` (on, but stopped by failures or a changed definition: `local.paused`
 * says why); `running` (a run's Thread works); `unsupported` (on, and none of its triggers fires here: its row says
 * which slice brings them).
 */
const AutomationStandingSchema = z.enum(["off", "on", "paused", "running", "unsupported"])

/** One automation as a window shows it. */
const AutomationViewSchema = z.lazy(() => z.object({
  project: z.string(),
  definition: AutomationDefinitionSchema,
  local: AutomationLocalSchema,
  standing: AutomationStandingSchema,
  /** The newest run, and the one at work. */
  lastRun: AutomationRunSchema.optional(),
  activeRun: AutomationRunSchema.optional(),
  /** Its definition's fingerprint now. */
  fingerprint: z.string(),
  /** What can't be read or won't fire, in words. */
  issues: z.array(z.string()).default([]),
  /** Its last seven days of runs and what they spent (`automationWeek`): the strip and the spend line on its row. */
  week: z.lazy(() => AutomationWeekSchema).optional(),
  /** A default Mako ships (`workspaces/automation-defaults.ts`): approved by the release, the person's to turn off. */
  shipped: z.literal(true).optional(),
}))
export type AutomationView = z.infer<typeof AutomationViewSchema>

/**
 * The automations that are the person's, not a project's (`<dataRoot>/automations/user.json` and the defaults Mako
 * ships): served under this key in place of a project folder. Their runs work in a Chats folder of their own.
 */
export const USER_AUTOMATIONS = "user:"

/** Whether `project` names the person's own automations rather than a project folder. */
export function isUserAutomations(project: string): boolean {
  return project === USER_AUTOMATIONS
}

/** A project's automations, its proposals, and its file as read. */
const AutomationProjectReadingSchema = z.lazy(() => z.object({
  /** A project folder, or `USER_AUTOMATIONS` for the person's own. */
  project: z.string(),
  automations: z.array(AutomationViewSchema),
  /** Pending first, then the newest decided. */
  proposals: z.array(AutomationProposalSchema),
  file: z.object({
    exists: z.boolean(),
    /** The first shape, read as the new one: the next save writes the new shape. */
    legacy: z.boolean().optional(),
    /** Why the file couldn't be read: its automations don't run until it's fixed. */
    error: z.string().optional(),
    /** Entries that couldn't be read, kept in the file as they are. */
    skipped: z.array(z.string()).optional(),
  }),
}))
export type AutomationProjectReading = z.infer<typeof AutomationProjectReadingSchema>

/** One of the account's automations whose definition isn't on this device: shown by name, with its one switch. */
const AutomationElsewhereSchema = z.lazy(() => z.object({
  /** Its project's key in the account. */
  key: z.string(),
  id: z.string(),
  name: z.string(),
  on: z.boolean(),
  /** Why it stopped after failures, while it's on. */
  paused: z.string().optional(),
  /** The device that runs it, by name. */
  home: z.string().optional(),
}))
export type AutomationElsewhere = z.infer<typeof AutomationElsewhereSchema>

/** Every project this host keeps automations for: the open ones, and those with one the person ever turned on. */
export const AutomationsReadingSchema = z.lazy(() => z.object({
  projects: z.array(AutomationProjectReadingSchema),
  /** The account's automations that live only on other devices. */
  elsewhere: z.array(AutomationElsewhereSchema).optional(),
}))
export type AutomationsReading = z.infer<typeof AutomationsReadingSchema>

/** How Run now went: its run record, or why there's none. */
export type AutomationRunNowResult = { run: AutomationRun } | { refused: string }

/** A starting point the editor offers; `definition` has no id until the person names it. */
export interface AutomationTemplate {
  key: string
  name: string
  /** What it does, in a line. */
  summary: string
  definition: AutomationDefinitionInput
}

/** `mako:automations-run-of`: the run a Thread is, by its conversation; null for a Thread no automation started. */
export interface AutomationRunOf {
  project: string
  id: string
  occurrence: string
  /** The automation's name now, or its id once it left the project's file. */
  name: string
}

/** `mako:automations-hook`: a webhook the account takes deliveries at, its secret shown this once. */
export interface AutomationHook {
  name: string
  provider: "webhook" | "linear" | "sentry"
  /** The address to give the sender. */
  url: string
  /** Shown once, when it's made or rotated; the account keeps it sealed and never shows it again. */
  secret?: string
}

/** `mako:automations-draft`: an automation made from a Thread's first prompt and how it started, for the editor. */
export interface AutomationDraft {
  project: string
  definition: AutomationDefinitionInput
}

/* ------------------------------------------------------------------ */
/* helpers both sides share                                             */
/* ------------------------------------------------------------------ */

/**
 * A definition's fingerprint: SHA-256 of its JSON with keys in order, 64 hex characters. Unchanged definition,
 * unchanged fingerprint, and no edit to the file can keep it: the person's approval rests on it.
 */
export function automationFingerprint(definition: AutomationDefinition): string {
  const kept = fingerprints.get(definition)
  if (kept !== undefined) return kept
  // `to` came later: at its default it isn't part of what was approved, so a definition from before it keeps its print.
  const { to, ...rest } = definition
  const print = sha256Hex(stableJson(JsonSchema.parse(JSON.parse(JSON.stringify(to === "new" ? rest : definition)))))
  fingerprints.set(definition, print)
  return print
}

/**
 * Each definition's fingerprint, by the object read: a host checks every automation's approval each tick, and a
 * definition is never changed in place (a change is a new object), so its print is worked out once.
 */
const fingerprints = new WeakMap<AutomationDefinition, string>()
/** Each kept approved definition, read and printed once, by the JSON object the store holds. */
const approvedReadings = new WeakMap<object, { definition: AutomationDefinition; print: string } | undefined>()

/** The kept approved definition read as a definition, with its fingerprint; undefined when it doesn't read as one. */
function approvedReading(kept: JsonValue | undefined): { definition: AutomationDefinition; print: string } | undefined {
  // Only an object or array can key the memo: the stored JSON as read, the same object until it's set again.
  const keyed = kept instanceof Object ? kept : undefined
  if (keyed && approvedReadings.has(keyed)) return approvedReadings.get(keyed)
  const definition = AutomationDefinitionSchema.safeParse(kept).data
  const reading = definition && { definition, print: automationFingerprint(definition) }
  if (keyed) approvedReadings.set(keyed, reading)
  return reading
}

/**
 * The definition the person approved, as they approved it: the kept definition, while its fingerprint is the approved
 * one. Undefined when none is kept: such an automation was never approved, whatever else is stored.
 */
export function approvedDefinitionOf(local: Pick<AutomationLocal, "approved" | "approvedDefinition">): AutomationDefinition | undefined {
  const reading = approvedReading(local.approvedDefinition)
  return reading && local.approved === reading.print ? reading.definition : undefined
}

/**
 * The one rule of approval, the same for the host and every window: the person approved the definition whose
 * fingerprint is `fingerprint` (the file's now) when the definition they approved is kept and is that one. Nothing
 * else counts: a fingerprint kept without its definition, or an older one, is never approved.
 */
export function isApproved(local: Pick<AutomationLocal, "approved" | "approvedDefinition">, fingerprint: string): boolean {
  // The kept definition's own print is `local.approved` once it reads as approved, so that's what's compared.
  return approvedDefinitionOf(local) !== undefined && local.approved === fingerprint
}


const JsonSchema = z.json()

/**
 * `value` written as JSON with every object's keys in order, so the same content always writes the same text: what a
 * fingerprint of a definition the person approves rests on (an automation's, a committed recipe's).
 */
export function stableJsonText<Value>(value: Value): string {
  return stableJson(JsonSchema.parse(JSON.parse(JSON.stringify(value))))
}

function stableJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  const object = JsonRecordSchema.safeParse(value).data
  if (object) {
    const entries = Object.entries(object).filter(([, each]) => each !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, each]) => `${JSON.stringify(key)}:${stableJson(each)}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

/** The brief as one message, as `agents_start` writes a Fin's. */
export function automationBriefText(brief: Brief): string {
  return [
    brief.objective.trim(),
    ...(brief.doneWhen?.length ? ["", "Done when:", ...brief.doneWhen.map((line) => `- ${line}`)] : []),
    ...(brief.boundaries?.length ? ["", "Boundaries:", ...brief.boundaries.map((line) => `- ${line}`)] : []),
    ...(brief.output ? ["", `Output: ${brief.output}`] : []),
  ].join("\n")
}

/** A trigger in a few words, for a row. */
export function triggerWords(trigger: AutomationTrigger): string {
  switch (trigger.kind) {
    case "schedule":
      return `On schedule ${trigger.cron}${trigger.timezone === "UTC" ? " UTC" : ` (${trigger.timezone})`}`
    case "commit":
      return trigger.branch ? `On each commit to ${trigger.branch}` : "On each commit"
    case "manual":
      return "Run now only"
    case "pull-checks":
      return "When checks fail on a pull request a Thread opened"
    case "github":
      return `GitHub ${trigger.event.replaceAll("_", " ")} on ${trigger.repo}`
    case "slack":
      return `Slack ${trigger.event}${trigger.channels.length ? ` in ${trigger.channels.join(", ")}` : ""}`
    case "linear":
      return `Linear ${trigger.event.replaceAll("_", " ")}`
    case "sentry":
      return `Sentry ${trigger.event.replaceAll("_", " ")}`
    case "webhook":
      return "Webhook"
    case "unsupported":
      return `Not readable here: ${trigger.why}`
  }
}

/** Why a cloud trigger doesn't fire yet, for its row; undefined once it does. */
export function cloudTriggerWaiting(trigger: AutomationTrigger, cloudRegistered: boolean | undefined): string | undefined {
  // Never registered: the account refuses a Slack trigger, in these words, until Mako's cloud has a Slack app.
  if (trigger.kind === "slack") return `${SLACK_UNCONNECTED}.`
  return triggerFiresInCloud(trigger) && cloudRegistered !== true ? `Its ${trigger.kind} trigger waits for the cloud account to register it.` : undefined
}

/** Why a Slack trigger never fires: Mako's cloud has no Slack app yet, and the account refuses to register one, saying this. */
export const SLACK_UNCONNECTED = "Slack isn't connected to Mako's cloud yet"

/** Desktop-only review. No notebook content travels on an automation event or a registration. */
export type NotebookAction = "review" | "empty" | "import" | "join" | "forget" | "local" | "accept" | "publish"
export interface NotebookReview {
  status: "local" | "synced" | "conflict" | "detached"
  token: string
  revision: number
  local?: string
  oversized?: boolean
  localBytes?: number
  remote?: string
  draft?: string
  canPublish?: boolean
}

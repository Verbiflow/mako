import type { DeviceCallAuth } from "@mako/protocol/device-trust"
import type { JsonValue } from "./json.js"
import { ReportActionTargetSchema } from "./report-actions.js"
import { z } from "zod"
import { NativeAgentOriginSchema } from "@mako/sessions/native-agent-origin"
import type { SessionSettings } from "@mako/sessions/settings"
import { ACCESS_TIER_NAMES, accessModeId, type AccessTier } from "./access.js"
import { ASK_OPTIONS, AskOptionSchema, CHILDREN_BINDING, FinAskSchema, WAITING_ON_LIMIT, WaitingOnSchema, type ChildStateReading, SET_ASIDE_LIMIT, type FinAnswered, type FinAsk, type FinDecision, type NativeAgent, type SetAsideAsk, type WaitingOn } from "./native-agents.js"
import type { LiveSessionMode, PromptAttachment } from "./providers-acp.js"
import { ActorSchema, SessionIdSchema, ThreadIdSchema, type SessionId, type ThreadId } from "./thread-identity.js"
import { FIN_RULE_ROLES, FinRuleSchema, FinTuningSourceSchema, ROLE_RULES_CHARS, type FinRule, type FinTuningWords } from "./fin-tuning.js"
import type { FallbackStep } from "./fin-fallback.js"
import { CommittedFinSourceSchema, type CommittedFinSource } from "./fin-source.js"
import type { PlaceProject } from "./place-checkout.js"

export { CHILDREN_BINDING, WAITING_ON_LIMIT, WaitingOnSchema, type WaitingOn }

/**
 * The words for the tree (docs/providers.md, Glossary): a Thread another started or took is a Fin, a Thread and its Fins
 * together a Shiver, as sharks are. An Apex is only one the person made to own an area (`ApexProfile`); any Thread
 * leads its Fins, which agents' words call their lead (`LEAD_WORD`), never a person-facing noun. Identifiers say
 * `apex` and `shiver`; the edge's data keeps the `lead` every build reads (`ChildRole`, a question's `on`), and the
 * tree's records keep `parent` and `child`.
 */
export const APEX_WORD = "Apex"
export const FIN_WORD = "Fin"
export const SHIVER_WORD = "Shiver"

/** A Fin's lead as the person reads it, an Apex or not. */
export const STARTED_IT = "the Thread that started it"

/** A Fin asking its lead, as every pane says it: its row, its mark and its tab alike (`finLine`). */
export const ASKS_STARTED_IT = `Asks ${STARTED_IT}`

/** "1 Fin", "3 Fins". */
export function finsWord(count: number): string {
  return `${count} ${FIN_WORD}${count === 1 ? "" : "s"}`
}

/** What agents' words call the Thread that started a Fin (`from your lead`), whatever it is to the person. */
export const LEAD_WORD = "lead"

/**
 * How a child came to be one: `started` through a door (`agents_start`),
 * `discovered` as a harness CLI run from a Mako Session's shell (found by
 * `MAKO_SESSION_ID`), `linked` named afterwards (`agents_link`), or
 * `attached` by the person.
 */
const ChildOriginSchema = z.enum(["started", "discovered", "linked", "attached"])
export type ChildOrigin = z.infer<typeof ChildOriginSchema>

/** What a Fin is to the Thread that started it; `lead` starts and coordinates Fins of its own, and hears their digests. */
const ChildRoleSchema = z.enum(["worker", "reviewer", "verifier", "researcher", "lead"])
export type ChildRole = z.infer<typeof ChildRoleSchema>
/** The role of a Fin that leads Fins of its own, as stored edges, rosters and the tools' `role` keep the word. */
export const LEAD_ROLE = "lead" satisfies ChildRole

/**
 * An explicit Fin destination pins the start. Without one, Mako can choose a host with room.
 */
export const PlaceSchema = z.union([z.literal("here"), z.literal("cloud"), z.templateLiteral(["device:", z.string().min(1).max(120)])])
export type Place = z.infer<typeof PlaceSchema>
const PLACE_TEXT = /^(here|cloud|device:.{1,120})$/s

/** The device a `device:<name>` place names; undefined for any other place. */
export function placeDevice(place: string | undefined): string | undefined {
  return place?.startsWith("device:") ? place.slice("device:".length) : undefined
}

export const START_PLACE_WORDS = 'Use place: "here", place: "device:<name>" or place: "cloud". Omit place for automatic placement.'

export function isStartPlace(place: string): place is Place {
  return PlaceSchema.safeParse(place).success && placeDevice(place)?.trim() !== ""
}

/**
 * The version of placement a host speaks (`AgentsCapabilities`): Fins started from another device, their notices
 * back, and their Apex's operations on them. A host without it is never a place.
 */
export const ORCHESTRATION_VERSION = 1
/** Older hosts must refuse a placement if they would discard its account. */
export const ACCOUNT_PLACEMENT_VERSION = 2

/**
 * The rules a Fin placed on another device or a cloud machine reads there, as its Apex's device read them when it
 * placed it (`AgentsPlaceInput.rules`): the person's rules for every Fin (Settings › Models) and its Apex's FIN-RULES.md.
 * Where it runs, the place's own copy of either wins when it has one; these stand in where it has none (a cloud
 * machine keeps neither). They're as they stood at the placement: the Apex's later edits reach the next Fin it places.
 */
export const PlacedRulesSchema = z.lazy(() => z.object({
  forFins: z.string().max(ROLE_RULES_CHARS).optional(),
  /** Its Apex's FIN-RULES.md, at most a rule layer's length (`RULE_LAYER_CHARS`, 8,000) and a little over. */
  apexFins: z.string().max(8_192).optional(),
  /** The person's rules for roles (`roleRule`), so a lead Fin there starts its own Fins by them. */
  roleRules: z.array(FinRuleSchema).max(FIN_RULE_ROLES.length).optional(),
}))
export type PlacedRules = z.infer<typeof PlacedRulesSchema>

/**
 * A Fin's Apex on another device, on the Fin's own edge: the device whose runtime its notices go to, the Apex's
 * conversation there, and the Apex's access as it started the Fin, which bounds what it answers for it. An Apex in the
 * cloud that started it there is its cloud Thread (`t-…`), as the account said, and its notices go through the account.
 */
export const RemoteParentSchema = z.lazy(() => z.object({
  device: z.union([z.string().uuid(), z.string().regex(/^t-[0-9a-f]{16}$/)]),
  conversation: z.string().min(1).max(512).optional(),
  access: z.enum(ACCESS_TIER_NAMES),
  /** The newest of its Apex's messages that reached it, by the count its Apex's device keeps of them (`Placed.epoch`). */
  heard: z.number().int().positive().optional(),
  /**
   * Its Apex's device keeps a record of each Fin it places with the account, as its start said
   * (`AgentsPlaceInput.parent.records`): this Fin's notices are posted to the account, which holds them while that
   * device is off, and go to the device itself only when the account says it has no record of the Fin.
   */
  account: z.literal(true).optional(),
  /** A local Fin whose parent departed. Only the original account may take its reports. */
  source: z.object({ account: z.string().min(1), device: z.uuid(), name: z.string().min(1).max(200) }).optional(),
  /** The rules its Apex's device sent with the start (`PlacedRules`), read where this device has none of its own. */
  rules: PlacedRulesSchema.optional(),
}))
export type RemoteParent = z.infer<typeof RemoteParentSchema>

/** Checked again inside the release transaction, after the last provider closed. */
export type FinDeparture = () => ReadonlyArray<{ child: string; op: string; remote: RemoteParent }>

/** Where a placed Fin runs, as a call is addressed to it: a device's runtime, or a cloud Thread's machine. */
export const PlaceTargetSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("device"), device: z.string().uuid(), name: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("cloud"), thread: z.string().min(1).max(160) }),
]))
export type PlaceTarget = z.infer<typeof PlaceTargetSchema>

/**
 * The account a placement is for, as the Apex's device names it (`AgentsPlaceInput.owner`) and its edge keeps it
 * (`Placed.owner`): an account key, bounded on the wire as the edge bounds it.
 * @wire z.string().min(1).max(512)
 */
export type PlacementAccount = string

/**
 * A Fin placed elsewhere, on its Apex's device: the Apex's own record of where it put it. The Fin's edge is its
 * owner's, there; this one only routes the Apex's operations and takes the Fin's notices.
 */
export const PlacedSchema = z.lazy(() => z.object({
  target: PlaceTargetSchema,
  /** Still on the source until the account confirms this particular handoff. */
  moving: z.object({ thread: z.string().regex(/^t-[0-9a-f]{16}$/), move: z.uuid() }).optional(),
  /** Its Session and conversation where it runs, as its start answered them. */
  session: z.string().min(1).max(160).optional(),
  conversation: z.string().min(1).max(512).optional(),
  /**
   * Whether it's at work: set when this device sets it to work, and by its own device's word after. Kept on the edge,
   * so a host that restarts still counts it against its tree's budget.
   */
  working: z.boolean().optional(),
  /**
   * How many times this device set it to work: its start, then each message and answer that reached it. Its device
   * says the newest it heard with every notice (`RemoteParent.heard`), so a report made before a message reached it
   * can't end the turn that message started.
   */
  epoch: z.number().int().positive().optional(),
  /** The owner couldn't confirm this placement at this epoch. Keep that uncertainty across parent restarts. */
  unconfirmedAt: z.number().int().positive().optional(),
  /** The account's last machine stamp, independent of the host clock in said. */
  machine: z.object({ name: z.string(), generation: z.number().int().nonnegative() }).optional(),
  /**
   * Its Apex stopped it while its device couldn't be reached: kept until that device says it stopped, or its Apex sends
   * it on. `unanswered`: since when Mako no longer sends it to a cloud machine that never answered, so whether the Fin
   * stopped isn't known; `told` once its Apex heard that. A build from before them sends the stop on, as it always did.
   */
  stop: z.object({ at: z.number(), why: z.string().max(2_000), unanswered: z.number().optional(), told: z.literal(true).optional() }).optional(),
  /**
   * The newest word of its device on how it stands that this device took (`AgentsNoticeInput.standing`, a list's
   * strips): the host that said it, by its generation, and that host's count of sayings. Kept with `working`, written
   * together, so an older word, a notice replayed or one that was on its way, changes nothing, after a restart too.
   */
  said: z.object({ owner: z.number(), seq: z.number() }).optional(),
  /**
   * The account has this device's record of it (`TreeEdgeSchema`), under which it takes the Fin's notices from its
   * place: set once the account answered, and dropped once it answered the record's end.
   */
  recorded: z.literal(true).optional(),
  /** This Fin stayed behind during a move. Its source supports selecting a report question by ID. */
  routed: z.literal(true).optional(),
  /**
   * The account it was placed for: its Apex's, as this device held its Apex as it placed it (`AgentsPlaceInput.owner`),
   * or, for a Fin that stayed where it went as its Apex came back, the account it was launched for here. Its Apex's row
   * names it only for that account, while the account still owns its Apex (`SessionPublication.placed`); it travels
   * with the edge when its Apex moves. Absent from a placement an older build made, or from an Apex no account held:
   * named for none.
   * @wire z.string().min(1).max(512)
   */
  owner: z.string().min(1).max(512).optional(),
  /**
   * When this device last took a report of it, by this device's own clock: what its closing and its record's idle
   * time count from (`PlacedFins.placedIdle`), never the report's own time, which is its device's clock.
   */
  heardAt: z.number().int().nonnegative().optional(),
  /** The model it runs on there and its words, as its start answered them (`AgentsPlaced.model`, `words`). */
  model: z.string().min(1).max(400).optional(),
  runsOn: z.object({ model: z.string().min(1).max(400), reasoning: z.string().max(200).optional(), fast: z.literal(true).optional() }).optional(),
}))
export type Placed = z.infer<typeof PlacedSchema>

/** A brief's limits, where it's checked (`fitBrief`) and kept. */
export const BRIEF_OBJECTIVE_LIMIT = 200_000
export const BRIEF_ITEM_LIMIT = 20_000
export const BRIEF_LIST_LIMIT = 32
const briefList = () => z.array(z.string().min(1).max(BRIEF_ITEM_LIMIT)).max(BRIEF_LIST_LIMIT)

/**
 * Compact, structured Decision Packet compiled from the parent conversation and inherited verbatim by sub-Fins so
 * workers never lose product intent or re-introduce explicitly rejected alternatives.
 */
const DecisionPacketSchema = z.lazy(() => z.object({
  /** What we are trying to achieve and the user's framing. */
  goal: z.string().min(1).max(BRIEF_ITEM_LIMIT).optional(),
  /** Key architectural, UX, or product decisions made in the parent conversation and why. */
  decisions: briefList().optional(),
  /** Alternatives explicitly rejected and why — prevents workers from reinventing ruled-out paths. */
  rejected: briefList().optional(),
  /** Exact reference files/components to imitate or non-goals not to touch. */
  patterns: briefList().optional(),
  /** Parent Thread/turn pointer for pull-on-demand `thread_history` lookups (never pushed in bulk). */
  sourceRef: z.string().min(1).max(512).optional(),
}))
export type DecisionPacket = z.infer<typeof DecisionPacketSchema>

/** What a child is asked to do, readable two levels down: the parent's intent, and how it knows it's done. */
export const BriefSchema = z.lazy(() => z.object({
  objective: z.string().min(1).max(BRIEF_OBJECTIVE_LIMIT),
  doneWhen: briefList().optional(),
  boundaries: briefList().optional(),
  /** What its report must carry. */
  output: z.string().max(BRIEF_ITEM_LIMIT).optional(),
  /** Structured Decision Packet from the parent conversation; inherited verbatim by sub-Fins unless replaced. */
  packet: DecisionPacketSchema.optional(),
}))
export type Brief = z.infer<typeof BriefSchema>

/** How a spawn's caller hears back: at once and woken by reports (`background`), or holding for its result (`wait`). */
export const StartModeSchema = z.enum(["background", "wait"])
export type StartMode = z.infer<typeof StartModeSchema>

/** Which reports wake the parent (`reportRoute`). */
export const WakeOnSchema = z.enum(["decisions", "finish", "never"])
export type WakeOn = z.infer<typeof WakeOnSchema>

/**
 * What a spawn asked for, kept as asked. What the child runs as now (its
 * harness, model, access, folder and branch) is its Thread's and Session's,
 * read there: a child continued on another harness is that Thread's fact.
 */
export const ChildSpecSchema = z.lazy(() => z.object({
  brief: BriefSchema,
  harness: z.string().min(1).max(64).optional(),
  model: z.string().min(1).max(256).optional(),
  reasoning: z.string().min(1).max(64).optional(),
  fast: z.boolean().optional(),
  rule: z.number().int().positive().optional(),
  /** At most the parent's tier (`childAccess`); absent means the parent's. */
  access: z.enum(ACCESS_TIER_NAMES).optional(),
  /** A `Place`, kept as the text it was asked as: a start's options carry it through the host call's generated schema. */
  place: z.string().regex(PLACE_TEXT).optional(),
  workspace: z.object({ branch: z.string().min(1).max(256).optional(), base: z.string().min(1).max(256).optional() }).optional(),
  /** Absent: `background`. */
  mode: StartModeSchema.optional(),
  /** Absent: `decisions`. */
  wake: WakeOnSchema.optional(),
  /** The repo-relative files or directories it said it would edit (`AgentsStartInput.touches`). */
  touches: z.array(z.string().min(1).max(300)).max(50).optional(),
  /** Why it started though it overlapped another Fin's files, as its Apex said (`AgentsStartInput.proceed`). */
  proceed: z.string().min(1).max(300).optional(),
  /** Why Mako put it where it runs when its Apex named no place (`AgentsStarted.placedBecause`): its row's tip says it. */
  placedBecause: z.string().min(1).max(300).optional(),
}))
export type ChildSpec = z.infer<typeof ChildSpecSchema>

/**
 * Where a Fin's report goes (6.6): a notice that wakes its Apex (`apex`), a
 * question the person answers in the Fin's Thread (`person`), or nowhere but
 * the Fin's strip and `agents_read` (`none`). Progress never wakes, but for a
 * handoff to another Fin (`Report.handoff`) or a wait newly on someone else
 * (`Report.awaits`), which reach the Apex as a result does (`handoff`). A
 * `wait` spawn's result always reaches its Apex, settled-only: as the Apex's
 * next turn, never steered into the turn that's running.
 */
export function reportRoute(asked: Pick<ChildSpec, "mode" | "wake">, status: ReportStatus, handoff = false): "apex" | "person" | "none" {
  if (status === "progress" && !handoff) return "none"
  const wake = asked.wake ?? "decisions"
  if (status === "blocked" || status === "needs-input") return wake === "decisions" ? "apex" : "person"
  return wake !== "never" || asked.mode === "wait" ? "apex" : "none"
}

/**
 * Who decides what a done report asks, its result going where `reportRoute`
 * sends it: the person when the Fin said so (`decides`), when its Apex left it
 * to them (`for`), or when its spawn hears only its result or nothing, as
 * questions go there; else its Apex.
 */
export function decisionOn(asked: Pick<ChildSpec, "mode" | "wake">, report: Pick<Report, "decides" | "for">): "lead" | "person" {
  if (report.for === "person" || report.decides === "person") return "person"
  return reportRoute(asked, "needs-input") === "apex" ? "lead" : "person"
}

/**
 * A done Fin's open decision in one line, as its Apex's wake, its front-door
 * note and another Apex's digest all say it: "done; decide: Merge #371?
 * (Merge · Leave open, recommends Merge)", or "the person decides" for theirs.
 */
export function decisionWords(decision: Pick<FinDecision, "question" | "on" | "ask">): string {
  const options = decision.ask?.options ?? []
  const recommended = decision.ask?.recommended === undefined ? undefined : options[decision.ask.recommended]?.label
  const offered = options.length ? ` (${options.map((option) => option.label).join(" · ")}${recommended ? `, recommends ${recommended}` : ""})` : ""
  return `done; ${decision.on === "lead" ? "decide" : "the person decides"}: ${decision.question}${offered}`
}

/**
 * A pull request as a report or GitHub names it: its repository (`owner/name`) and number from its URL, which is kept,
 * or from `owner/name#12`; `#12` alone names no repository. Undefined for words that name no pull request.
 */
interface PullRef {
  repository?: string
  number: number
  url?: string
}

export function pullRef(text: string): PullRef | undefined {
  const trimmed = text.trim()
  const url = /^https?:\/\/[^/\s]+\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#]\S*)?$/.exec(trimmed)
  const named = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(trimmed)
  const bare = /^#?(\d+)$/.exec(trimmed)
  const [repository, digits] = url ? [`${url[1]}/${url[2]}`, url[3]] : named ? [named[1], named[2]] : [undefined, bare?.[1]]
  const number = Number(digits)
  if (!Number.isSafeInteger(number) || number <= 0) return undefined
  return { ...(repository && { repository: repository.toLowerCase() }), number, ...(url && { url: trimmed }) }
}

/** The key two names of a pull request share only when they're the same one: its repository and number, or the number alone for a bare `#12`. */
export function pullKey(ref: Pick<PullRef, "repository" | "number">): string {
  return `${ref.repository ?? ""}#${ref.number}`
}

/** Progress its Apex isn't woken for: neither a handoff to another Fin nor a wait newly on someone else. */
export function quietProgress(report: Pick<Report, "status" | "handoff" | "awaits" | "answers">): boolean {
  return report.status === "progress" && !report.handoff && !report.awaits && !report.answers?.length
}

/** The waits only someone else ends, each by what makes two the same: a pull request's review, or the person for one thing. */
function othersWaits(items: readonly WaitingOn[] | undefined): Map<string, WaitingOn> {
  const keyed = new Map<string, WaitingOn>()
  for (const item of items ?? []) {
    if (item.kind === "person") keyed.set(`person:${item.what.trim().toLowerCase()}`, item)
    if (item.kind !== "pull-request" || item.until !== "review") continue
    const pull = pullRef(item.ref)
    const number = item.number ?? pull?.number
    keyed.set(`review:${number === undefined ? item.ref.trim().toLowerCase() : pullKey({ repository: (item.repository ?? pull?.repository)?.toLowerCase(), number })}`, item)
  }
  return keyed
}

/**
 * What a report newly waits on that only someone else brings about (a pull request's review, the person), against
 * the report before it: empty when the earlier report named the same. On 2026-11-15 a Fin reported "ready for your
 * review" as progress waiting on #810's review, and its Apex, who routes reviews, never heard.
 */
export function awaitedAnew(before: readonly WaitingOn[] | undefined, now: readonly WaitingOn[] | undefined): WaitingOn[] {
  const earlier = othersWaits(before)
  return [...othersWaits(now)].filter(([key]) => !earlier.has(key)).map(([, item]) => item)
}

/**
 * Whether `now` names only waits on someone else that `before` named already: at least one, every one a pull
 * request's review or the person (`othersWaits`), none new. Progress that only says such a wait again tells its Apex
 * nothing new; one naming no wait, a wait in other words, or a pull request's checks does.
 */
export function othersOnly(before: readonly WaitingOn[] | undefined, now: readonly WaitingOn[] | undefined): boolean {
  return Boolean(now?.length) && othersWaits(now).size > 0 && now!.every((item) => othersWaits([item]).size > 0) && !awaitedAnew(before, now).length
}

/**
 * What a Fin waits on outside its tree, in a line: "waiting on #412 checks, the person to merge". A pull request is
 * its number alone, and `owner/name#412` only where the line names pull requests of more than one repository.
 */
export function waitingWords(items: readonly WaitingOn[] | undefined): string | undefined {
  if (!items?.length) return undefined
  const repositories = new Set(items.flatMap((item) => {
    const repository = item.kind === "pull-request" ? item.repository ?? pullRef(item.ref)?.repository : undefined
    return repository ? [repository] : []
  }))
  const words = items.map((item) => {
    if (item.kind === "other") return `${item.text.trim()} (no automatic wake)`
    if (item.kind === "person") return `the person to ${item.what.trim()}`
    const pull = pullRef(item.ref)
    const repository = item.repository ?? pull?.repository
    const number = item.number ?? pull?.number
    const ref = number === undefined ? item.ref.trim() : repositories.size > 1 && repository ? `${repository}#${number}` : `#${number}`
    return item.until ? `${ref} ${item.until}` : ref
  })
  return `waiting on ${words.join(", ")}`
}

/**
 * A waiting Fin's state words, where its row and strip say how it stands: "Waiting on acme/app#371 checks · 12m". A
 * pull request is named by its repository whenever its report gave one, since the row stands apart from its siblings.
 */
export function waitingStateWords(items: readonly WaitingOn[], since: number | undefined, now: number | undefined): string {
  const words = items.map((item) => {
    if (item.kind === "other") return `${item.text.trim()} (no automatic wake)`
    if (item.kind === "person") return `the person to ${item.what.trim()}`
    const pull = pullRef(item.ref)
    const repository = item.repository ?? pull?.repository
    const number = item.number ?? pull?.number
    const ref = number === undefined ? item.ref.trim() : `${repository ?? ""}#${number}`
    return item.until ? `${ref} ${item.until}` : ref
  })
  const line = `Waiting on ${words.join(", ")}`
  return since !== undefined && now !== undefined ? `${line} · ${waitedWords(now - since)}` : line
}

/** How long a Fin has waited, as its row says it: "<1m", "12m", "2h 5m", "3d". */
function waitedWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 1) return "<1m"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/**
 * One of a Fin's open pull requests, from what its host already holds: its branch's, as the worktree summaries last
 * read them from GitHub (`open` or `draft`), and any its reports name (`reported` where no reading holds it). Nothing polls.
 * `repository` is `owner/name`, absent only for a bare `#12` a report named in a Thread of no one known repository.
 */
export interface FinPullRequest {
  repository?: string
  number: number
  url?: string
  state: "open" | "draft" | "reported"
}

/** A pull request as the host last read it. */
export interface HeldPull {
  number: number
  url: string
  state: "open" | "draft" | "merged" | "closed"
}

/**
 * A Fin's open pull requests (`FinPullRequest`): its branches' that GitHub last said are open or drafts, then those its
 * reports' artifacts name that those don't, newest report first, each pull request once by repository and number
 * (`pullKey`). A bare `#12` is its one repository's when its branches' pull requests name exactly one, and otherwise
 * stays unqualified: it never stands for, or hides, a pull request of a repository it doesn't name. One a report names
 * stands as `stateOf` last read it, so one merged or closed since isn't listed: a Fin that opened four from four
 * branches read as having four open for hours after all had landed.
 */
export function finPullRequests(held: readonly HeldPull[], reports: readonly Pick<Report, "artifacts">[], stateOf?: (key: string) => HeldPull["state"] | undefined): FinPullRequest[] {
  const heldRefs = held.map((pull) => ({ pull, ref: pullRef(pull.url) }))
  const repositories = new Set(heldRefs.flatMap(({ ref }) => (ref?.repository ? [ref.repository] : [])))
  const only = repositories.size === 1 ? [...repositories][0] : undefined
  const known = new Set(heldRefs.map(({ pull, ref }) => pullKey({ number: pull.number, ...(ref?.repository && { repository: ref.repository }) })))
  const open: FinPullRequest[] = heldRefs.flatMap(({ pull, ref }) => (pull.state === "open" || pull.state === "draft" ? [{ ...(ref?.repository && { repository: ref.repository }), number: pull.number, url: pull.url, state: pull.state }] : []))
  for (const report of [...reports].reverse())
    for (const artifact of report.artifacts ?? []) {
      if (artifact.kind !== "pull-request") continue
      const ref = pullRef(artifact.ref)
      if (!ref) continue
      const repository = ref.repository ?? only
      const key = pullKey({ number: ref.number, ...(repository && { repository }) })
      if (known.has(key)) continue
      known.add(key)
      const state = stateOf?.(key) ?? "reported"
      if (state === "merged" || state === "closed") continue
      open.push({ ...(repository && { repository }), number: ref.number, ...(ref.url && { url: ref.url }), state })
    }
  return open
}

/** Whole seconds since a Fin's last activity at `at`, while it isn't at work or waiting its turn to start; undefined while it is. */
export function idleFor(state: ChildState, at: number, now: number): number | undefined {
  if (state.kind === "working" || state.kind === "starting" || state.kind === "queued") return undefined
  return Math.max(0, Math.floor((now - at) / 1000))
}

/**
 * A run Mako didn't start (`discovered`, `linked`): its harness's own process,
 * followed through its Session and its pid. A pid alone is reused, so its
 * start time says it's the same process. `runDir` names where a run #286's
 * builds started keeps its exit status. Its end is written once and never
 * reopened.
 */
const FollowedRunSchema = z.lazy(() => z.object({
  harness: z.string().min(1).max(64),
  /** Native origin retained on historical discoveries, even once they leave the managed Fin lifecycle. */
  nativeAgent: NativeAgentOriginSchema.optional(),
  /** Its harness's ID for its Session, once known. */
  nativeId: z.string().min(1).max(512).optional(),
  /** The device it runs on: only that device's hosts can see its process. */
  device: z.string().uuid(),
  process: z.object({ pid: z.number().int().positive(), startedAt: z.number().optional() }).optional(),
  runDir: z.string().max(4096).optional(),
  startedAt: z.number(),
  ended: z.object({
    at: z.number(),
    kind: z.enum(["done", "failed", "stopped", "unknown"]),
    detail: z.string().max(2000).optional(),
    toolUses: z.number().int().nonnegative().optional(),
  }).optional(),
  /**
   * Mako stopped it at `at` and its process hasn't been seen to exit: it holds its place until it has, on this host or
   * the next (`AgentRuns.untilGone`). `stuck` once it outlived its kill: the person is told Mako couldn't stop it.
   */
  stopping: z.object({ at: z.number(), stuck: z.literal(true).optional(), unconfirmed: z.literal(true).optional() }).optional(),
}))
export type FollowedRun = z.infer<typeof FollowedRunSchema>

const HarnessName = z.string().min(1).max(64)
/** A step of a Fin's fallback order it took (`fallbackOrder`): another account of its harness, a connection's model on it, or the next harness. */
const FinStepSchema = z.discriminatedUnion("why", [
  z.object({ why: z.literal("account"), harness: HarnessName, account: z.string().min(1).max(320), label: z.string().max(320) }),
  z.object({ why: z.literal("connection"), harness: HarnessName, connection: z.string().min(1).max(64), connectionName: z.string().max(120), model: z.string().min(1).max(300) }),
  z.object({ why: z.literal("harness"), harness: HarnessName }),
]) satisfies z.ZodType<FallbackStep>

/**
 * It was meant for a harness whose account was at its limit, and started or went on elsewhere: the harness it left
 * (`from`), until when, another account the person could switch to (`instead`), and from this build the account at
 * its limit, the step it took (`to`), when it moved mid-run (`at`, absent at its start) and its row's words (`line`).
 */
export const FinReroutedSchema = z.lazy(() => z.object({
  from: HarnessName,
  until: z.number().optional(),
  instead: z.string().max(320).optional(),
  account: z.string().max(320).optional(),
  /** The limit `account` hit ("5-hour limit"), where its reading or cooldown named it; absent in a build before it. */
  window: z.string().max(80).optional(),
  to: FinStepSchema.optional(),
  at: z.number().optional(),
  line: z.string().max(512).optional(),
}))
export type FinRerouted = z.infer<typeof FinReroutedSchema>

/**
 * A Fin's logical turn as its fallback reads it (`fin_moves`, beside its edge), so it never loops across a restart:
 * the places it ran on (`placeKey`), the waits for a limit it already moved for, and the host generation taking a
 * move now and for which wait. It's cleared once a turn of the Fin ends without a limit.
 */
export const FinTurnSchema = z.lazy(() => z.object({
  visited: z.array(z.string().min(1).max(400)).max(64),
  handled: z.array(z.string().min(1).max(600)).max(64),
  moving: z.object({ owner: z.number(), wait: z.string().min(1).max(600), at: z.number() }).optional(),
  /** Where it goes back to at the reset (`FinBack`): kept across its turns until it's back or has no reason to go. */
  back: FinBackSchema.optional(),
}))
export type FinTurn = z.infer<typeof FinTurnSchema>

/**
 * A Thread a limit moved, and where it came from: at `until` its plan has reset, and at its next turn boundary it goes
 * back there (when the person chose continue) or is offered to (wait or ask). `to` is where the limit sent it
 * (`placeKey`): a Thread on any other place was moved since by the person, and stays.
 */
const FinBackSchema = z.lazy(() => z.object({
  harness: z.string().min(1).max(100),
  account: z.string().min(1).max(200).optional(),
  model: z.string().min(1).max(200).optional(),
  /** As the person reads it: "Claude", or "Claude (personal)" for another account of the same harness. */
  words: z.string().min(1).max(300),
  to: z.string().min(1).max(400),
  until: z.number(),
}))
export type FinBack = z.infer<typeof FinBackSchema>

/** A limit's one notice for a tree (`limit_notices`, by its root Thread): said once, kept until seen or its reset passes. */
export const LimitNoticeSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(600),
  fin: z.string().min(1).max(200),
  /** The harness that ran out, which the Fin that carries it has left. */
  harness: z.string().min(1).max(100),
  line: z.string().max(512),
  at: z.number(),
  until: z.number().optional(),
  seen: z.literal(true).optional(),
  /** What the limit did to its tree so far, kept as it happens so a restart loses none of it: nobody reads it until it's said. */
  gathering: z.object({ account: z.string().optional(), window: z.string().max(100).optional(), apex: z.string().optional(), moved: z.array(z.string()), stopped: z.number(), paused: z.number().optional() }).optional(),
}))
export type LimitNotice = z.infer<typeof LimitNoticeSchema>

/** The exact held work and fallback place shown by a Shiver notice; a press cannot take newer work with it. */
export const LimitNoticeChoiceSchema = z.lazy(() => z.object({
  notice: z.string().min(1).max(600),
  place: z.string().min(1).max(1200),
  waits: z.array(z.object({ thread: z.string().uuid(), request: z.string().uuid() })).min(1).max(64),
}))
/** @wire z.object({ notice: z.string().min(1).max(600), place: z.string().min(1).max(1200), waits: z.array(z.object({ thread: z.string().uuid(), request: z.string().uuid() })).min(1).max(64) }) */
export type LimitNoticeChoice = z.infer<typeof LimitNoticeChoiceSchema>

/**
 * When the person wants work a limit holds tried again, from the limit card's Wait menu: at the limit's reset (Mako's
 * own time, as before any choice), or not before `at` ("in 1 hour", "tomorrow morning", a time they pick).
 */
export const LimitWaitUntilSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reset") }),
  z.object({ kind: z.literal("at"), at: z.number().int().positive() }),
]))
/** @wire z.discriminatedUnion("kind", [z.object({ kind: z.literal("reset") }), z.object({ kind: z.literal("at"), at: z.number().int().positive() })]) */
export type LimitWaitUntil = z.infer<typeof LimitWaitUntilSchema>

/** A tree's waiting Fins the person retimes from its notice: one of them, or all it showed, by the exact waits. */
export const LimitWaitChoiceSchema = z.lazy(() => z.object({
  notice: z.string().min(1).max(600),
  waits: z.array(z.object({ thread: z.string().uuid(), request: z.string().uuid() })).min(1).max(64),
}))
/** @wire z.object({ notice: z.string().min(1).max(600), waits: z.array(z.object({ thread: z.string().uuid(), request: z.string().uuid() })).min(1).max(64) }) */
export type LimitWaitChoice = z.infer<typeof LimitWaitChoiceSchema>

/**
 * A place the person can click to from a limit (`Agents.limitPlaces`): another account of the harness ("work"), a model
 * connection's model on it, or their next harness. `place` is what a click names (`stepKey`): `LimitNoticeChoice.place`
 * for a tree's notice, `agentsContinueAt`'s for a Thread.
 */
export interface LimitPlace {
  place: string
  /** As a button says it after "Continue on": "work", "Claude Code (work)", "Router on Claude Code", "Codex". */
  label: string
  why: "account" | "connection" | "harness"
  harness: string
  /** For `why: "account"`: the account's name in Settings. */
  account?: string
}

/** What a limit holds and where the person can click to from it, best first (`fallbackOrder`); Mako moves nothing by itself. */
export interface LimitPlaces {
  harness: string
  /** The account that's out, as the person reads it; absent where the harness lists none. */
  from?: string
  /** When it resets, where that's known. */
  until?: number
  /** The limit `from` hit, as every line names it ("5-hour limit", "Opus limit"), where its reading or cooldown says. */
  window?: string
  places: LimitPlace[]
  /** A tree's notice: each Fin waiting on it, for "Continue on work" one at a time (one `waits` entry) or "Switch all" (every one). */
  waits?: { thread: string; request: string; name: string }[]
}

/** Before a message goes: `account` of a harness is out of usage, until when (`null`: no reset known), and one with room. */
export interface AccountRoom {
  account: string
  label: string
  until: number | null
  instead?: { name: string; label: string }
}


/**
 * The edge: one row of `thread_parents`, keyed by the child Thread, written
 * by the child's owner. It holds only what nothing else does; the child's
 * state is computed (`childState`), never stored beside it.
 */
export const ThreadParentSchema = z.object({
  /** The key: one parent per child. */
  child: ThreadIdSchema,
  parent: ThreadIdSchema,
  /** The Session notices go to; if it's gone, the parent's current Session. */
  parentSession: SessionIdSchema,
  /** Unique among the parent's children; addressable as `child:<name>`. */
  name: z.string().min(1).max(80),
  role: ChildRoleSchema,
  origin: ChildOriginSchema,
  /** What the spawn asked for, immutable. A discovered or linked child was asked nothing; its brief is what its Session first said. */
  asked: ChildSpecSchema,
  /** The spawn's operation (`start:{caller}:{clientKey}`); a repeated spawn answers this edge. */
  op: z.string().min(1).max(512),
  startedBy: ActorSchema,
  createdAt: z.number(),
  /**
   * The delegation is closed until a message to the child opens it again (`resumed`): stopped by its Apex or the
   * person, or closed by Mako once it had finished with nothing left open (`closedFinished`).
   */
  closedAt: z.number().optional(),
  /** Why it was closed, as whoever stopped it said, or `FINISHED_CLOSE`: said once, with `closedAt`. */
  closedReason: z.string().max(2000).optional(),
  /** The last time a message opened it again after a close: when, and the close it ended. */
  resumed: z.object({ at: z.number(), closedAt: z.number(), reason: z.string().max(2000).optional() }).optional(),
  /** Present while a process Mako didn't start runs the child's turns (`FollowedRun`). */
  run: FollowedRunSchema.optional(),
  /** Where its model came from as it started (`resolveFinTuning`), and the choice passed over for one it no longer lists. */
  tuned: z
    .object({
      source: FinTuningSourceSchema,
      /** The model it started on and its words, from the catalog of the folder its model was decided in (`FinModels.tuningOf`). */
      model: z.string().min(1).max(400).optional(),
      words: z.object({ model: z.string().min(1).max(400), reasoning: z.string().max(200).optional(), fast: z.literal(true).optional() }).optional(),
      note: z.string().max(2_000).optional(),
      /** Its harness's account was at its limit, so it started or went on on the next step of its order (`FinRerouted`). */
      rerouted: FinReroutedSchema.optional(),
      /** The person's rule it was started by, as it read then (`n` absent: their choice for work no rule fits). */
      rule: z.object({ n: z.number().int().positive().optional(), when: z.string().max(400) }).optional(),
    })
    .optional(),
  /** Its Apex runs on another device (`RemoteParent`): `parent` and `parentSession` name a Thread and a Session there. */
  remote: RemoteParentSchema.optional(),
  /** The committed input verified before this Fin's first request; retained for idempotent placement. */
  source: CommittedFinSourceSchema.optional(),
  /** It runs elsewhere (`Placed`): this row is its Apex's record of it, and `child` names a Thread there. */
  placed: PlacedSchema.optional(),
})
export type ThreadParent = z.infer<typeof ThreadParentSchema>

/**
 * Why Mako closed the edge of a Fin that had finished with nothing left open (`Agents.closeFinished`). It is a stop's
 * reason on the wire, in words a row can show, so a build from before it reads the edge as any closed one ("Stopped:
 * It finished…") and opens it again with a message as it opens a stopped Fin. This build knows it by these exact
 * words: such a Fin still reads as done or failed, and nothing it could still hear is held back.
 */
export const FINISHED_CLOSE = "It finished with nothing left open; a message opens it again."

/** Whether Mako closed this edge because its Fin had finished (`FINISHED_CLOSE`): closed, never stopped. */
export function closedFinished(edge: Pick<ThreadParent, "closedAt" | "closedReason"> | undefined): boolean {
  return edge?.closedAt !== undefined && edge.closedReason === FINISHED_CLOSE
}

/** Whether its Apex, the person or an archive stopped this edge: closed for any reason but having finished. */
export function edgeStopped(edge: Pick<ThreadParent, "closedAt" | "closedReason"> | undefined): boolean {
  return edge?.closedAt !== undefined && edge.closedReason !== FINISHED_CLOSE
}

/** Why the edge of a harness's own reviewer run is closed as soon as it's known for one: nobody delegated it, and nothing reaches it. */
export const INTERNAL_RUN_CLOSE = "It was its harness's own reviewer run, not a Fin."

/** An old discovery of a provider's internal reviewer is history, never a managed delegation. */
export function internalDiscoveredRun(edge: ThreadParent): boolean {
  return edge.origin === "discovered" && edge.run?.nativeAgent?.kind === "internal-review"
}

/**
 * Whether a Fin is listed inside its Apex's Thread on this device. One whose Apex runs on another device
 * (`ThreadParent.remote`) has no such Thread here to be listed in, so on this device it's a Thread of its own, in the
 * rail and in the account's list, and this device is the one that writes its row there: what it's doing and what it
 * asks come from here, whether or not its Apex's device is up. Every other device shows that row under its Apex
 * (`listedApexOf`) and opens it from there, so the person reaches it, and answers what it asks, on the web or from
 * any device of theirs.
 */
export function listedUnderApex(edge: ThreadParent | undefined): edge is ThreadParent {
  return edge !== undefined && edge.remote === undefined
}

/** Where a Thread shows now (`thread-parents`): inside its Apex, or on its own (null). */
export interface ThreadParentChange {
  thread: string
  parent: { thread: string; session: string } | null
}

export function parentChange(thread: string, edge: ThreadParent | undefined): ThreadParentChange {
  return { thread, parent: listedUnderApex(edge) ? { thread: edge.parent, session: edge.parentSession } : null }
}

/**
 * What a start that makes a child says of its edge (`LiveStartOptions.parent`): all of it but the Thread the start makes.
 * It crosses the host call unbranded; the start parses it.
 */
export const ChildStartSchema = ThreadParentSchema.omit({ child: true, createdAt: true, closedAt: true, closedReason: true, resumed: true, run: true })
export type ChildStart = z.input<typeof ChildStartSchema>

/** A typed report from a child: explicit (`agents_report`), or implicit when its turn or run ended without one. */
export const ReportStatusSchema = z.enum(["progress", "done", "blocked", "needs-input", "failed"])
export type ReportStatus = z.infer<typeof ReportStatusSchema>
export const ArtifactSchema = z.lazy(() => z.object({
  kind: z.enum(["branch", "commit", "pull-request", "file", "screenshot", "test-run", "link"]),
  ref: z.string().min(1).max(4096),
  label: z.string().max(200).optional(),
  /** Digest supplied on this file by the producing Fin. It never authorizes a file read. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}))
export type Artifact = z.infer<typeof ArtifactSchema>
export const ReportSchema = z.lazy(() => z.object({
  /** Explicit: `report:{child}:{clientKey}` or `discussion:{id}` for a versioned commitment. Implicit: `report:{child}:{turn}`, the request or run whose end it is. */
  id: z.string().min(1).max(600),
  child: ThreadIdSchema,
  status: ReportStatusSchema,
  /** Its first sentence is the digest's line. */
  summary: z.string().max(16_000),
  artifacts: z.array(ArtifactSchema).max(64).optional(),
  /** What it waits on, for `blocked` and `needs-input`; on `done`, the decision its finished work leaves. */
  question: z.string().max(4_000).optional(),
  /** New explicit report questions persist independently of later narration. Absent in legacy reports. Host-owned. */
  retainsQuestion: z.literal(true).optional(),
  /** This Fin explicitly withdraws/replaces these report questions; an unrelated report settles nothing. */
  supersedes: z.array(z.string().min(1).max(600)).max(8).optional(),
  /** One line it learned that other Fins of its lead need, kept in the lead's shared notes (`contracts/shared-notes.ts`). */
  note: z.string().max(400).optional(),
  /** Its Apex's messages this report answers, by request ID: each reply owed for them is settled (`FinOwed.owedOf`). */
  answers: z.array(z.string().min(1).max(200)).max(8).optional(),
  /** Who decides a done report's question (`decisionOn`): its Apex when absent, or the person. */
  decides: z.enum(["apex", "person"]).optional(),
  /**
   * What it waits on outside its tree: "#412 checks", the person's merge. With a question, on the state that asks it;
   * on a progress report, its idle state's words. A pull request's outcome wakes it (`PullWatch`).
   */
  waitingOn: z.array(WaitingOnSchema).max(WAITING_ON_LIMIT).optional(),
  /** The answers its question offers, each a tap on the person's phone. */
  options: z.array(AskOptionSchema).max(ASK_OPTIONS).optional(),
  /** The option it recommends, by its place in `options`. */
  recommended: z.number().int().nonnegative().optional(),
  /** What whoever answers does, in one sentence: "Pick the branch the release goes from." */
  action: z.string().max(400).optional(),
  /** Explicit action-only follow-through. Questions retain their existing ask identity instead. */
  followUp: ReportActionTargetSchema.optional(),
  /** Its Apex left its question to the person (`agents_answer` with `person`), or it was the person's from the start. */
  for: z.literal("person").optional(),
  /** The person's ask its Apex is told of though it can't answer it: an approval under an Apex below full access. */
  told: z.literal(true).optional(),
  /** Recorded by the owner because the turn ended without one. */
  implicit: z.literal(true).optional(),
  /**
   * Its turn ended without a result while its word was progress nothing will wake it on: never done, since it never
   * said so, and never a question, which would reach the person. Kept as `failed`, so a build before this reads it as
   * that and never as done; this one says "ended without a result" wherever it says how a Fin ended. Host-owned.
   */
  unfinished: z.literal(true).optional(),
  /**
   * Work it hands to another Fin of its Apex: a progress report that names one ("hand the slot to fin:x"), with what
   * to pass on (`text`) when it's the stopped or another device's sibling's. It wakes the Apex, who passes it on.
   * Host-owned.
   */
  handoff: z.object({
    to: z.string().max(200),
    child: ThreadIdSchema.optional(),
    text: z.string().max(16_000).optional(),
    deliver: z.literal("steer").optional(),
    reply: z.literal("none").optional(),
  }).optional(),
  /**
   * Progress that first names a wait only someone else ends: a pull request's review, or the person (`awaitedAnew`).
   * It wakes the Apex once, so a Fin saying "ready for your review" isn't left waiting on a review nobody was asked
   * for; the same wait narrated again stays quiet. Host-owned.
   */
  awaits: z.literal(true).optional(),
  /** Host-owned audit: repo-relative files edited outside declared `touches` when reporting `done`. */
  outsideTouches: z.array(z.string().max(1_024)).max(64).optional(),
  /** The child owner's generation when it was written: a report from a stale owner is refused. */
  ownerGeneration: z.number().int().positive(),
  at: z.number(),
}))
export type Report = z.infer<typeof ReportSchema>

/** `notice:{child}:{reportId}`: a report its Apex's owner hears, under an ID a resend repeats; a digest in the Apex's queue carries its notices (`LiveRequest.digest`). */
export const NoticeSchema = z.lazy(() => z.object({
  id: z.string(),
  report: ReportSchema,
  /** The Fin as the digest names it: `"name" (Harness)`. */
  label: z.string(),
  /** Who wrote it as the person's card of it names them (`FinReportCard`): its name and its harness's ID, when known. */
  fin: z.object({ name: z.string(), harness: z.string().optional() }),
  /** The Fin's own Session, which the wake's request names as its actor: an agent's words, never the person's. */
  from: z.string(),
  /** The request already named to carry it, by a host that stopped before it was sent (`ThreadStore.assignWake`). */
  wake: z.string().optional(),
  /** The result of a `wait` start whose window ended first: it starts the Apex's next turn, in full, and is never steered into a running one. */
  settledOnly: z.literal(true).optional(),
  /** Another of the person's Apexes' reply to this one's message, in full: the turn the message started, as it ended. */
  reply: z.literal(true).optional(),
  /** A done report's question: who decides it (`decisionOn`). */
  decision: z.enum(["lead", "person"]).optional(),
  /** An unfinished end's (`Report.unfinished`): the Fins queued to start after it, which go on waiting for it. */
  holds: z.array(z.string().max(200)).max(32).optional(),
  /**
   * Not a report: a Fin that reads as working went quiet (`QuietWatch`), since `since`, for `forMs`, its last step and
   * whether that step still runs. Its report is the digest's words alone, kept nowhere, and changes how the Fin reads in nothing.
   */
  quiet: z.object({ since: z.number(), forMs: z.number(), step: z.string().max(400).optional(), running: z.literal(true).optional() }).optional(),
  /**
   * Not a report: a message its Apex sent, which the Fin's harness took at `at`, still unanswered after `turns` of its
   * turns ended, a reminder among them (`FinOwed.owedOf`). Its report is the digest's words alone, kept nowhere.
   */
  unanswered: z.object({ request: z.string(), at: z.number(), turns: z.number(), line: z.string().max(400) }).optional(),
  /**
   * Not a report: this Fin and another Thread of its Shiver (`mate`: a Fin of the same Apex, named as `with`, or with
   * none its Apex) each changed `files` in one folder while both were open (`FinCollisions`), `more` files besides.
   * Said once a pair. Its report is the digest's words alone, kept nowhere, and changes how the Fin reads in nothing.
   */
  collision: z.object({ mate: z.string(), with: z.string().max(400).optional(), files: z.array(z.string().max(4096)).max(8), more: z.number().int().nonnegative() }).optional(),
  /**
   * Not a report: this Fin edited files outside its own declared `touches` that belong to another active Fin's
   * declared `touches` (even across separate worktrees). Soft warning to the lead, never hard-blocking edits.
   */
  scopeDrift: z.object({ with: z.string().max(400), files: z.array(z.string().max(4096)).max(8), more: z.number().int().nonnegative() }).optional(),
}))
export type Notice = z.infer<typeof NoticeSchema>

/** Whether a digest of these notices asks its Apex something: it goes as soon as it can, whatever the minute's budget. */
export function digestAsks(notices: readonly Notice[]): boolean {
  return notices.some(({ report, decision }) => report.status === "blocked" || report.status === "needs-input" || decision !== undefined)
}

/** Why a spawn waits: the tree's running budget, the person's limit of Fins at once (`place-full`), or (from 8.4) another place. */
export type QueueReason = "tree-running" | "place-full" | "device-offline"

/**
 * A child's state, computed by `childState` and never stored. `agents_list`,
 * the roster entry (`NativeAgent.child.state`) and the window's `rollup` all
 * read it.
 */
export type ChildState = ChildStateReading

/**
 * What the child's Thread shows now, from whatever runs its current turn: the
 * live snapshot for a turn Mako drives, or the follower for a run Mako didn't
 * start (`childReading` in the engine). One source at a time.
 */
export interface ChildThread {
  /** `placed`: it runs elsewhere, and this is read from the notices its device sent (`ThreadParent.placed`). */
  source: "live" | "followed" | "placed"
  /** Its Session, its harness's ID for it, and where this device's catalog reads its transcript. */
  session?: SessionId
  nativeId?: string
  path?: string
  /** Its live conversation on this device, while it has one. */
  conversation?: string
  title?: string
  harness?: string
  model?: string
  /** Its model, reasoning and fast lane in words, from its harness's catalog. */
  runsOn?: FinTuningWords
  /** The admission queue holds it: for a place, and for the Fins it starts after (`after`, `held`). */
  queued?: { reason: QueueReason; ahead: number; after?: string[]; evidence?: string; held?: string; refused?: string; apexStopped?: true }
  starting?: "placing" | "preparing" | "booting" | "launching"
  /** A turn or its process is at work. */
  working?: boolean
  /** The last thing its transcript shows it doing (`lastStep`). */
  step?: string
  /** It reads as working and nothing came of it past `QUIET_MS` (`QuietWatch`): since when, its last step, whether it ran. */
  quiet?: { since: number; step?: string; running?: true }
  /** Another open Thread of its Shiver changed a file it changed, in one folder (`FinCollisions`), as its row says it (`sharingWords`). */
  sharing?: string
  /** Its work waits for its own Fins, a move or provider recovery: pending, but holding no execution room. */
  awaiting?: string
  /** When its work now began: its turn's start, or with `awaiting`, when that turn ended. Absent when nothing says. */
  workSince?: number
  /** The requests its turn took: the one that began it and any steered into it. A process Mako follows has none. */
  workInputs?: readonly string[]
  /** An approval or question in it waits, on whom, and what answers it. */
  waiting?: { question: string; on: "lead" | "person" | "approval"; ask?: FinAsk }
  /** When it last took up work, or was sent some that waits: a result from before that isn't how it stands. */
  tookWorkAt?: number
  /** How its last turn or run ended; absent while one runs or before any ended. */
  ended?: { outcome: "done" | "failed" | "stopped" | "unknown"; reason?: string; at: number }
  toolUses?: number
  startedAt?: number
  updatedAt?: number
}

/** The child's reports, as its owner keeps them: the newest decides what its parent last heard. */
export interface ChildJournal {
  latest?: Report
  /** The last answer to a question in its report: who gave it, when, and the ask it answers, which it settles alone. */
  answered?: FinAnswered & {
    ask: string
    /** The request that carried it to the Fin. */
    request?: string
    at: number
    /** It reached the Fin, so the question no longer holds it. */
    delivered?: true
    /** It came as a message, not through a door that answers: from an Apex, that's its next job more than an answer. */
    routine?: true
  }
  /** Its latest report's question was set aside unanswered (`AskAside`): the Fin went on, so nothing waits on it. */
  aside?: AskAside
  /** The person's questions it went on from unanswered, newest last: its entry's quiet lines (`SetAsideAsk`). */
  asides?: readonly SetAsideAsk[]
}

/**
 * Why a Fin's question stopped waiting without an answer. `message`: its Apex or the person sent it something else,
 * which its harness took. `reported`: it reported a newer result or question from a later turn. `stopped`,
 * `archived`, `moved`: its work there ended or went elsewhere. `repaired`: a host found it already passed at its start.
 */
const ASIDE_REASONS = ["message", "reported", "stopped", "archived", "moved", "repaired"] as const
export type AsideReason = (typeof ASIDE_REASONS)[number]

/**
 * A question in a Fin's report that stopped waiting without an answer: it leaves Needs you, the counts, the Inbox and
 * notifications, and stays in its Fin's history, where an answer still goes to the Fin as a message. Kept by the ask's
 * report ID beside the answers (`ThreadStore.setAsksAside`). One answered first is never set aside; one answered later from its history keeps both.
 */
export const AskAsideSchema = z.lazy(() => z.object({
  ask: z.string().min(1).max(600),
  child: ThreadIdSchema,
  why: z.enum(ASIDE_REASONS),
  /** Whose message took its place, for `message`. */
  by: z.enum(["lead", "person"]).optional(),
  /** The request or report that went on past it. */
  after: z.string().max(600).optional(),
  /** Its question and answers as the report asked them, so its history line reads without the report. */
  question: z.string().max(4_000),
  asked: FinAskSchema,
  /** It was the person's to answer: its history keeps it as a line they can still answer. */
  person: z.literal(true).optional(),
  at: z.number(),
}))
export type AskAside = z.infer<typeof AskAsideSchema>

/** How a set-aside question reads in its Fin's history: "went on without an answer", "stopped before an answer". */
export function asideWords(why: AsideReason): string {
  switch (why) {
    case "stopped":
      return "stopped before an answer"
    case "archived":
      return "archived before an answer"
    case "moved":
      return "moved before an answer"
    default:
      return "went on without an answer"
  }
}

/**
 * Whether a row says who answered: an answer to this turn, by the request that carried it, however long that waited
 * and however soon the next turn began. A process has no requests to tell by, so only an answer since its turn began
 * counts. A plain message from its Apex may close a question (`inputDelivered`), and it's still the next job and not an answer.
 */
function answerShown(journal: ChildJournal, thread: ChildThread): boolean {
  const answer = journal.answered
  if (!answer || (answer.routine && answer.by !== "person")) return false
  if (thread.workInputs) return answer.request !== undefined && thread.workInputs.includes(answer.request)
  return thread.workSince === undefined || answer.at >= thread.workSince
}

/**
 * When a turn failed: the last anything was heard of it, its provider's activity or else its sending. A request keeps
 * no time of its own for this, and its admission is only when it was asked for, an hour ago for a Fin's long turn.
 */
export function turnFailedAt(request: { createdAt?: number; dispatchedAt?: number }, activityAt: number | undefined, start: number): number {
  return Math.max(request.dispatchedAt ?? request.createdAt ?? start, activityAt ?? 0)
}

/** How a report says it went, in the words a digest and a line use: "done", "failed", "ended without a result". */
export function reportWord(report: Pick<Report, "status" | "unfinished">): string {
  return report.unfinished ? UNFINISHED_WORDS : report.status
}

/** A Fin whose turn ended without a result (`Report.unfinished`), as every surface says it. */
export const UNFINISHED_WORDS = "ended without a result"

/** An unfinished end's line on a row: its summary's first line, whose quoted last words a sentence split would cut. */
function unfinishedReason(summary: string): string {
  const line = summary.trim().split("\n", 1)[0] ?? ""
  return line ? (line.length > 160 ? `${line.slice(0, 159)}…` : line) : "Its turn ended without a result."
}

/** Its last report's first sentence: what a strip and the digest show it at. */
export function reportPhase(report: Report | undefined): string | undefined {
  const text = report?.summary.trim()
  if (!text) return undefined
  const sentence = /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text.split("\n", 1)[0]!
  return sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence
}

/**
 * The one way anything learns a child's state. A closed delegation, or a turn
 * that ended with nothing after it, reads as ended with how it went; a child
 * whose last word is a question reads as blocked on it, and one that finished
 * asking one as done with that decision open until it's answered.
 */
export function childState(edge: ThreadParent, thread: ChildThread, journal: ChildJournal): ChildState {
  if (thread.queued) {
    const { reason, ahead, after, evidence, held, refused, apexStopped } = thread.queued
    return { kind: "queued", reason, ahead, ...(after?.length && { after }), ...(evidence && { evidence }), ...(held && { held }), ...(refused && { refused }), ...(apexStopped && { apexStopped }) }
  }
  const latest = journal.latest
  // One Mako closed for having finished reads as it finished: done or failed, by its last report, never as stopped.
  const stopped = edgeStopped(edge)
  // A stop after its last report is how it ended, in the words of whoever stopped it, whatever its harness still winds down.
  if (stopped && edge.closedAt !== undefined && (!latest || latest.at <= edge.closedAt)) {
    const reason = stuckWords(edge.run, edge.name) ?? edge.closedReason ?? (thread.ended?.outcome === "stopped" ? thread.ended.reason : undefined)
    // Stopped for want of an account, not by anyone's choice: its work isn't finished, and it never reads as done.
    const unfinished = reason !== undefined && reason === edge.tuned?.rerouted?.line
    return { kind: "ended", outcome: "stopped", ...(reason && { reason }), ...(unfinished && { unfinished: true as const }) }
  }
  if (thread.starting) return { kind: "starting", step: thread.starting }
  if (thread.waiting) return { kind: "blocked", question: thread.waiting.question, on: thread.waiting.on, ...(thread.waiting.ask && { ask: thread.waiting.ask }) }
  // A current host-owned wait takes precedence over a progress report from the previous turn.
  const phase = latest?.status === "progress" && !thread.awaiting ? reportPhase(latest) : undefined
  // By identity, never by time: an answer settles the ask it names, and a newer ask is open whatever the clocks say.
  const answered = journal.answered && latest && journal.answered.ask === latest.id ? { by: journal.answered.by, answer: journal.answered.answer } : undefined
  // Set aside unanswered (`AskAside`): the Fin went on past it, so it neither blocks it nor leaves a decision open.
  const aside = journal.aside !== undefined && latest !== undefined && journal.aside.ask === latest.id
  if (thread.working && !stopped) return { kind: "working", ...(thread.step && { step: thread.step }), ...(phase && { phase }), ...(answered && answerShown(journal, thread) && { answered }), ...(thread.quiet && { quiet: thread.quiet }) }
  // A question it waits on blocks it until the answer has reached it: that answer is what it goes on with.
  if (latest && (latest.status === "blocked" || latest.status === "needs-input") && !(answered && journal.answered?.delivered) && !aside && !stopped)
    return {
      kind: "blocked",
      question: latest.question ?? reportPhase(latest) ?? "It asks for a decision.",
      on: latest.for !== "person" && reportRoute(edge.asked, latest.status) === "apex" ? "lead" : "person",
      ask: reportAsk(latest),
      ...(latest.waitingOn?.length && { waitingOn: latest.waitingOn }),
    }
  const ended = thread.ended
  if (ended?.outcome === "stopped") return { kind: "ended", outcome: "stopped", ...(ended.reason && { reason: ended.reason }) }
  if (latest?.status === "done") {
    const open = latest.question !== undefined && latest.question.trim() !== "" && !answered && !aside && !stopped
    // Sent back to work since and not yet heard of: a turn that said nothing of how it went leaves it standing, not done.
    if (!open && edge.closedAt === undefined && thread.tookWorkAt !== undefined && thread.tookWorkAt > latest.at) return { kind: "idle" }
    return {
      kind: "ended",
      outcome: "done",
      ...(open && { decision: { question: latest.question!, on: decisionOn(edge.asked, latest), ask: reportAsk(latest) } }),
      ...(open && latest.waitingOn?.length && { waitingOn: latest.waitingOn }),
    }
  }
  if (latest?.status === "failed" && latest.unfinished) return { kind: "ended", outcome: "failed", unfinished: true, reason: unfinishedReason(latest.summary) }
  if (latest?.status === "failed") return { kind: "ended", outcome: "failed", reason: reportPhase(latest) ?? "It failed." }
  if (ended) return ended.outcome === "done"
    ? { kind: "ended", outcome: "done" }
    : { kind: "ended", outcome: ended.outcome === "unknown" ? "failed" : ended.outcome, ...(ended.reason && { reason: ended.reason }) }
  if (stopped) return { kind: "ended", outcome: "stopped" }
  if (latest?.status === "progress" && latest.waitingOn?.length) return { kind: "idle", waitingOn: latest.waitingOn, since: latest.at }
  return { kind: "idle" }
}

/**
 * When a Fin came to stand as it does, the one rule every row's time reads. A working Fin's is its turn, however long
 * ago it was spawned, and one waiting on its own Fins counts from when that turn ended; each other state, from when it
 * got there. A working Fin with no known turn says none, since its age would read as a turn it isn't on.
 */
export function childSince(edge: ThreadParent, thread: ChildThread, journal: ChildJournal, state: ChildState): number | undefined {
  const latest = journal.latest?.at
  switch (state.kind) {
    case "queued":
    case "starting":
      // A Fin held or starting again counts from what it last did, and only one that never has from when it was asked.
      return thread.updatedAt ?? thread.startedAt ?? edge.createdAt
    case "working":
      return thread.workSince ?? (thread.source === "followed" ? thread.startedAt : undefined)
    case "blocked":
      return (thread.waiting ? thread.updatedAt : latest) ?? latest ?? thread.updatedAt
    case "idle":
      return state.since ?? thread.updatedAt ?? latest ?? thread.ended?.at ?? edge.closedAt ?? edge.createdAt
    case "ended":
      return thread.ended?.at ?? latest ?? edge.closedAt ?? edge.createdAt
  }
}

/** What a Fin whose stop outlived its kill says, in place of its stop's reason, while its process still runs (`FollowedRun.stopping`). */
export function stuckWords(run: FollowedRun | undefined, name: string): string | undefined {
  if (!run?.process) return undefined
  if (run.stopping?.unconfirmed) return `Mako couldn't confirm ${name} stopped; it may still be running (process ${run.process.pid}), so it keeps its place until Mako can tell.`
  return run.stopping?.stuck ? `Mako couldn't stop it: its process (${run.process.pid}) is still running, so it keeps its place until it exits.` : undefined
}

/** Never insert file names, labels, links or arbitrary artifact text into a person's answer. */
export function reportSubject(report: Report): string | undefined {
  const targets = report.artifacts?.filter(({ kind }) => kind === "commit" || kind === "pull-request")
  if (targets?.length !== 1) return undefined
  const target = targets[0]!
  if (target.kind === "commit" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(target.ref)) return target.ref
  if (target.kind === "pull-request" && /^(?:[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100})?#[1-9]\d{0,12}$/i.test(target.ref)) return target.ref
  return undefined
}

/** A report's question as an ask: what it offers, keyed by the report. */
export function reportAsk(report: Report): FinAsk {
  const subject = reportSubject(report)
  const recommended = report.recommended !== undefined && report.recommended < (report.options?.length ?? 0) ? report.recommended : undefined
  return {
    kind: "report",
    id: report.id,
    ...(subject && { subject }),
    ...(report.options?.length && { options: report.options }),
    ...(recommended !== undefined && { recommended }),
    ...(report.action && { action: report.action }),
  }
}

/** A roster entry's id for a child: stable for its whole life, whatever runs its turns. */
function childEntryId(child: ThreadId): string {
  return `mako-child:${child}`
}

/**
 * Whether a Fin's entry says what `before` says. Its time alone doesn't count: that's its conversation's last activity,
 * which moves with every token, and each move resends its Apex's whole roster to every conversation of the Thread. On
 * 2026-11-07 one Fin did that about twice a second to 14 of them, 2 to 10 MB/s to every window, past what a stream may
 * hold. What it reads moves the time along with it.
 */
export function sameChildEntry(before: NativeAgent, entry: NativeAgent): boolean {
  return before === entry || childEntryKey(before) === childEntryKey(entry)
}

/** Each entry's words for `sameChildEntry`, made once: an entry is made whole and never changed after (`childEntry`). */
const childEntryKeys = new WeakMap<NativeAgent, string>()
function childEntryKey(entry: NativeAgent): string {
  let key = childEntryKeys.get(entry)
  if (key === undefined) {
    key = JSON.stringify({ ...entry, observedAt: 0 })
    childEntryKeys.set(entry, key)
  }
  return key
}

/**
 * The roster entry a child is (`CHILDREN_BINDING`), from its edge and what its
 * Thread shows. Every surface draws this one entry (the Agents panel, the
 * transcript's line, the composer's toggle, the phone), and it's never saved in
 * the parent's journal.
 */
export function childEntry(edge: ThreadParent, thread: ChildThread, journal: ChildJournal): NativeAgent {
  const state = childState(edge, thread, journal)
  const entry: NativeAgent = {
    nativeId: childEntryId(edge.child),
    title: thread.title ?? edge.name,
    work: "agent",
    background: true,
    stoppable: state.kind === "working" || state.kind === "starting" || state.kind === "queued" || state.kind === "blocked",
    state: entryState(state),
    bindingId: CHILDREN_BINDING,
    provider: thread.harness ?? edge.asked.harness ?? edge.run?.harness ?? "unknown",
    observedAt: thread.updatedAt ?? edge.createdAt,
    startedAt: thread.startedAt ?? edge.createdAt,
    child: { thread: edge.child, name: edge.name, origin: edge.origin, ...(edge.placed && edge.asked.place && { place: edge.asked.place }), ...(thread.session && { session: thread.session }), ...(thread.nativeId && { nativeId: thread.nativeId }), ...(thread.path && { path: thread.path }), ...(thread.conversation && { conversation: thread.conversation }), state: carried(state), ...(edge.tuned?.rerouted?.line && { moved: edge.tuned.rerouted.line }), ...(thread.sharing && { sharing: thread.sharing }), ...(edge.asked.proceed && { proceed: edge.asked.proceed }), ...(edge.asked.placedBecause && { placedBecause: edge.asked.placedBecause }), ...(journal.asides?.length && { asides: journal.asides.slice(-SET_ASIDE_LIMIT) }) },
  }
  entry.detail = edge.asked.brief.objective.slice(0, 8192)
  const model = thread.model ?? edge.asked.model
  if (model) entry.model = model
  const rule = edge.tuned?.rule && ruleWords(edge.tuned.rule)
  if (thread.runsOn) entry.runsOn = { ...thread.runsOn, ...(edge.tuned?.note && { note: edge.tuned.note }), ...(rule && { rule }) }
  if (edge.role !== "worker") entry.role = edge.role
  if (thread.toolUses) entry.usage = { toolUses: thread.toolUses }
  if (state.kind === "ended") entry.settledAt = thread.ended?.at ?? journal.latest?.at ?? edge.closedAt ?? edge.createdAt
  const since = childSince(edge, thread, journal, state)
  if (since !== undefined) entry.since = since
  return entry
}

/** A Fin's rule as its row and strip say it: "Rule 2 · Anything that isn't frontend", or "No rule fit". */
export function ruleWords(rule: { n?: number; when: string }): string {
  return rule.n === undefined ? "No rule fit" : `Rule ${rule.n} · ${rule.when.replace(/\s+/g, " ").trim()}`
}

/** `state` within the entry's limits: its words are a roster note's at most. */
function carried(state: ChildState): ChildState {
  const cut = (text: string) => (text.length > NOTE_LIMIT ? `${text.slice(0, NOTE_LIMIT - 1)}…` : text)
  switch (state.kind) {
    case "working":
      return { kind: "working", ...(state.step && { step: cut(state.step) }), ...(state.phase && { phase: cut(state.phase) }), ...(state.answered && { answered: state.answered }), ...(state.quiet && { quiet: { ...state.quiet, ...(state.quiet.step && { step: cut(state.quiet.step) }) } }) }
    case "blocked":
      return { ...state, question: cut(state.question) }
    case "ended":
      return { ...state, ...(state.reason && { reason: cut(state.reason) }), ...(state.decision && { decision: { ...state.decision, question: cut(state.decision.question) } }) }
    default:
      return state
  }
}
const NOTE_LIMIT = 8192

/** A queued Fin's row: what it starts after, else the place it waits for. */
export function queuedWords(state: Extract<ChildState, { kind: "queued" }>): string {
  if (state.refused) return `Not started: ${state.refused.replace(/^It didn't start: /, "")}`
  if (state.held) return `Not started: ${state.held} didn't finish, so ${STARTED_IT} decides`
  if (state.apexStopped) return `Waiting: ${STARTED_IT} was stopped`
  if (state.evidence) return state.evidence
  if (state.after?.length) return `Starts after ${state.after.join(", ")} ${state.after.length === 1 ? "finishes" : "finish"}`
  // `tree-running`: what a Mako before 2026-12-21 on another device may still say.
  if (state.reason === "tree-running" || state.reason === "place-full") return `Queued: ${state.ahead} ahead, waiting for room`
  if (state.reason === "device-offline") return "Waiting for its device to answer"
  return `Queued: ${state.ahead} ahead`
}

export function entryState(state: ChildState): NativeAgent["state"] {
  switch (state.kind) {
    case "queued":
      return { kind: "waiting", reason: queuedWords(state) }
    case "starting":
      return { kind: "working", activity: "Starting" }
    case "working":
      return { kind: "working", ...((state.phase ?? state.step) && { activity: state.phase ?? state.step }) }
    case "idle":
      return { kind: "waiting", reason: state.waitingOn?.length ? waitingStateWords(state.waitingOn, undefined, undefined) : "Idle: a message gives it its next turn" }
    case "blocked":
      return { kind: "waiting", reason: state.question }
    case "ended":
      if (state.outcome === "done") return { kind: "completed" }
      if (state.outcome === "stopped") return { kind: "canceled" }
      return { kind: "failed", error: state.reason ?? "It failed." }
  }
}

/** Mako's access ladder, least to most permissive; `deny` is beside it (`childAccess`). */
export const ACCESS_LADDER: readonly AccessTier[] = ["plan", "chat", "ask", "edits", "auto", "full"]

/**
 * The tier a child may run on under a parent on `parent`, given what it asked:
 * at most the parent's. A parent on `deny` starts children on `deny`, `plan`
 * or `chat`. Undefined: refused.
 */
export function childAccess(parent: AccessTier, asked: AccessTier | undefined): AccessTier | undefined {
  const wanted = asked ?? parent
  if (parent === "deny") return wanted === "deny" || wanted === "plan" || wanted === "chat" ? wanted : undefined
  if (wanted === "deny") return wanted
  return ACCESS_LADDER.indexOf(wanted) <= ACCESS_LADDER.indexOf(parent) ? wanted : undefined
}

/**
 * The mode a child starts in on a harness whose live driver declares `ladder`, for `tier`: the harness's own mode at
 * that tier (Claude's `bypassPermissions` for `full`, Cursor's `full-access`), else its most permissive one below
 * it, and `deny` only as `deny`. Undefined when every mode it offers is above `tier`, as Cursor's one mode is above
 * anything but `full`. A harness that declares no ladder takes Mako's own id for the tier.
 */
export function childMode(ladder: readonly LiveSessionMode[] | undefined, tier: AccessTier): { id: string; tier: AccessTier } | undefined {
  if (!ladder) return { id: accessModeId(tier), tier }
  const exact = ladder.find((mode) => mode.access === tier)
  if (exact) return { id: exact.id, tier }
  if (tier === "deny") return undefined
  let best: { id: string; tier: AccessTier } | undefined
  for (const mode of ladder) {
    const at = mode.access ? ACCESS_LADDER.indexOf(mode.access) : -1
    if (at >= 0 && at < ACCESS_LADDER.indexOf(tier) && (!best || at > ACCESS_LADDER.indexOf(best.tier))) best = { id: mode.id, tier: mode.access! }
  }
  return best
}

/**
 * For a harness with no mode at or below `tier` (`childMode` undefined): its least mode above `tier` that is still
 * within `ceiling`, its Apex's own access, as Cursor's one mode is for a Fin asked on edits under an Apex on full.
 * Undefined when none is, and always for `deny`, which only `deny` serves.
 */
export function modeWithin(ladder: readonly LiveSessionMode[] | undefined, tier: AccessTier, ceiling: AccessTier): { id: string; tier: AccessTier } | undefined {
  if (!ladder || tier === "deny" || ceiling === "deny") return undefined
  const from = ACCESS_LADDER.indexOf(tier)
  const to = ACCESS_LADDER.indexOf(ceiling)
  let best: { id: string; tier: AccessTier } | undefined
  for (const mode of ladder) {
    const at = mode.access ? ACCESS_LADDER.indexOf(mode.access) : -1
    if (at > from && at <= to && (!best || at < ACCESS_LADDER.indexOf(best.tier))) best = { id: mode.id, tier: mode.access! }
  }
  return best
}

/**
 * The tree's start rate, held by its authority: the top Apex's host in 8.1. No depth: cycles are refused instead. It
 * only guards against an agent spawning in a loop; how many run at once is each place's own to decide
 * (`fin-capacity.ts`), whichever trees they're of. Finished Fins cost nothing, so no limit counts them over the tree's life: a tree that had started 100 over two
 * weeks once refused every new Fin (2026-11-15).
 */
export interface TreeBudget {
  /** Threads started (or waiting to start) within any `windowMs`. */
  started: number
  windowMs: number
  /** And within any hour (`HOUR_MS`): a loop of quick Fins kept just under the short window still stops. */
  hourly: number
}
export const HOUR_MS = 60 * 60_000
/**
 * 48 starts in any 10 minutes and 120 in any hour: four times the busiest 10 minutes this Mac's trees had over two
 * weeks (11), nearly four times the busiest hour (31), and room for a whole fan-out. A loop
 * starting one every few seconds meets the first in minutes, and one paced under it meets the second within the hour,
 * rather than going on at 288 an hour.
 */
export const TREE_BUDGET: TreeBudget = { started: 48, windowMs: 10 * 60_000, hourly: 120 }

/** Why a start was refused for one of its tree's start windows, and when enough of its starts leave it for one more. */
export function startRateWords(window: { windowMs: number }, started: number, frees: number | undefined, now: number): string {
  const minutes = Math.round(window.windowMs / 60_000)
  const span = window.windowMs === HOUR_MS ? "hour" : `${minutes} minutes`
  const wait = frees === undefined ? undefined : Math.max(1, Math.ceil((frees - now) / 60_000))
  return `This tree started ${started} ${FIN_WORD}s in the last ${span}, its limit on starts (a guard against starting ${FIN_WORD}s in a loop; finished ones don't count against it). ${wait === undefined ? "It frees as the ones waiting start and age out." : `The next start frees in ${wait} minute${wait === 1 ? "" : "s"}, at ${new Date(frees!).toISOString().slice(11, 16)} UTC.`} Reuse an existing ${FIN_WORD} with agents_send meanwhile.`
}

/** The host's Fins for Diagnostics: how many, how many run (and of those, how many a process Mako didn't start runs), and each tree against its budgets. */
export interface AgentsDiagnostics {
  fins: number
  running: number
  followed: number
  queued: number
  /** Reports an Apex hasn't been woken with yet. */
  notices: number
  budget: TreeBudget
  trees: { apex: string; running: number; started: number }[]
  /**
   * The person's messages and the Apexes' since this host started: the person's an Apex passed on, an Apex's own,
   * the person's moved to another Fin, and the person's sent straight to a Fin with no Apex turn.
   */
  routes: { forwarded: number; sent: number; redirected: number; direct: number }
  /**
   * Fins' asks answered since this host started: by their Apex, left by it to the person, refused to an Apex whose
   * access doesn't cover them, and answered by the person from the Apex's Thread on any device.
   */
  answers: { apex: number; passed: number; refused: number; person: number }
}

/** How a message reached a Fin: as its next turn, a step of its running one, queued behind it, or after Mako stopped that turn. */
export type FinDelivery = "turn" | "steer" | "queued" | "interrupt"

/**
 * How a message is to reach a working Fin: after its turn as its next message
 * (`queue`), into the turn it's running at its harness's next step (`steer`),
 * or by stopping that turn and starting the next with it (`interrupt`). An idle
 * Fin takes any as its next turn.
 */
export type FinDeliver = "queue" | "steer" | "interrupt"

/** The person moving a message their Apex passed on (`agents_send`) from the Fin it reached to the one it was for. */
export interface AgentsRedirectInput {
  /** The Fin it reached, by name or Thread. */
  from: string
  /** Its request in that Fin's conversation. */
  request: string
  /** The Fin it was for. */
  to: string
}

/** The person sent a handed task back to the Apex it came from (`mako:apex-send-back`): to whom, and when. */
export interface ApexSentBack {
  to: string
  at: number
  /** It had gone back already: this is that send. */
  deduped?: true
}

export interface AgentsRedirected {
  to: string
  /** Whether it left the first Fin before that Fin began on it. */
  withdrawn: boolean
  delivery: FinDelivery
}

/**
 * The person writing to one of an Apex's Fins from the Apex's own composer
 * (`@` a Fin, or Reply on a routing line): the message goes to the Fin as
 * the person's own, through the host, and the Apex takes no turn. It's
 * settled by `request`, the composer's id for the message: a repeat answers
 * the first delivery and sends nothing again.
 */
export interface AgentsDirectInput {
  /** Groups separate deliveries in the sending conversation only. A reply links to a message there. */
  exchange?: { group: string; replyTo?: string }
  /** The Fin, by name or Thread. */
  to: string
  request: string
  text: string
  attachments?: PromptAttachment[]
}

export interface AgentsDirected {
  /** The Fin's name and Thread. */
  to: string
  fin: string
  delivery: FinDelivery
}

/**
 * The person answering what one of an Apex's Fins asks them, from the Apex's
 * Thread on any device (`mako:agents-respond`): one of its options by its
 * place, or their own words, or for an approval, allow or refuse. It names the
 * ask it answers, so an answer given after the ask moved on answers nothing,
 * and it's settled by `request`: a repeat answers once.
 */
export interface AgentsRespondInput {
  /** The Fin, by Thread ID: one anywhere under the Apex. */
  fin: string
  /** The ask (`FinAsk.id`). */
  ask: string
  /** A reviewed answer may take only a still-open report question for the person. */
  staged?: true
  option?: number
  answer?: string
  allow?: boolean
  request: string
}

// If an older receiver drops staged or exchange, it must see neither a report key
// (even in history) nor a valid Fin name or Thread ID.
const REVIEWED = "reviewed:v1:"
export function reviewedTarget(id: string): string {
  return REVIEWED + id
}

export function unwrapReviewedNote(input: AgentsDirectInput): AgentsDirectInput {
  return input.exchange && input.to.startsWith(REVIEWED) ? { ...input, to: input.to.slice(REVIEWED.length) } : input
}

export function unwrapReviewed(input: AgentsRespondInput): AgentsRespondInput {
  return input.staged && input.ask.startsWith(REVIEWED) ? { ...input, ask: input.ask.slice(REVIEWED.length) } : input
}

/** Who calls an orchestration operation: the door stamps it, and through the socket it's a label, not a grant. */
export type AgentCaller = { kind: "agent"; session: string } | { kind: "person" } | ApexCaller

/**
 * An Apex on another device calling for the Fins it placed here (`mako:agents-place`): its device, Thread, Session and
 * conversation there, and its access now. `forwards` is the person's message its turn answers, which a `forward` send
 * passes on; only its words cross.
 */
export interface ApexCaller {
  kind: "apex"
  device: string
  thread: string
  session: string
  conversation?: string
  access: AccessTier
  forwards?: string
  /** With a message or an answer for a Fin: the count its Apex's device will keep once it reaches it (`Placed.epoch`). */
  epoch?: number
  /** With a start: its device keeps a record of the Fin with the account (`AgentsPlaceInput.parent.records`). */
  records?: true
  /**
   * From another device: the grant, runner certificate and signed request this device checks it by
   * (`agent-call-trust.ts`): `auth` P-256 alone, `hybrid` with ML-DSA-65 (`CarriedAuth`).
   */
  auth?: DeviceCallAuth
  hybrid?: DeviceCallAuth
}

/**
 * What a host says of itself as a place for Fins (`mako:agents-capabilities`), so a caller checks before it places one.
 * A stand-in: the same room goes out on the runtime link's `advertise` frame (`slots: { used, of }`, the shape here,
 * with no harnesses), which replaces this call once that lands. Then `harnesses` and the version join the probe, room
 * is read from one place, the version refusal stays, and this call goes.
 */
export interface AgentsCapabilities {
  orchestration: { version: number }
  /** This host verifies a committed source on an already prepared private checkout before placement. */
  committedSource?: 1
  /**
   * This host verifies a project folder's committed source too (`CommittedFinSource.project`): every repository of it,
   * each prepared beside the first, which the caller has it clone first (`mako:move-ready`'s `repositories`).
   */
  projectSource?: 1
  /** This host takes a Fin from a project folder of several repositories (`PlaceWorkspace.project`). */
  projectCheckout?: 1
  /** This host reads whose words a message is (`AgentsSendInput.peer`), so a lead's device may pass on one Fin's to another. */
  peers?: 1
  /** This host takes files with a placed start and a message (`CarriedFile`). */
  files?: 1
  /** This host keeps a brief's items up to `BRIEF_ITEM_LIMIT`; to one before it, what's over 2,000 goes in the objective. */
  longBriefs?: 1
  /** How many Fins this device runs at once, and how many are at work or on their way now, as `advertise` says them. */
  slots: { used: number; of: number }
  /** The harnesses a Fin can run on here. */
  harnesses: string[]
  /** Of those, the ones a cloud machine runs and the ones it doesn't (`HarnessDefinition.cloud`); absent from a host before it. */
  cloud?: { runs: string[]; not?: string[] }
  /**
   * The version of moves between devices this host takes (`DEVICE_MOVES_VERSION`, docs/device-network.md): a Thread
   * from another of the account's devices arrives here as this device's own. Absent from a host before it, and from a
   * cloud machine, which takes Threads from its cloud Thread alone.
   */
  moves?: number
}

/**
 * The checkout a placed Fin works in: a Git remote this device has, or clones; `project` for a project folder of several
 * repositories, which the device finds its own folder of or clones whole (`PlaceProject`, sent only to
 * a host that says `projectCheckout`); `folder` instead when it's there already (a cloud Thread's clone).
 */
interface PlaceWorkspace {
  remote?: string
  project?: PlaceProject
  branch?: string
  base?: string
  folder?: string
  /** Requires an already prepared folder; a source-aware host verifies it before the first brief. */
  source?: CommittedFinSource
}

/** A file that goes with a brief or a message to another device: its bytes, in base64, since its path means nothing there. */
export interface CarriedFile {
  name: string
  mimeType: string
  size: number
  data: string
}

/**
 * A Fin started here for an Apex on another device (`mako:agents-place`), settled by `op`
 * (`start:{apexSession}:{clientKey}`): a repeat answers the same Fin. `access` is at most the Apex's own; this device
 * caps it by its own ceiling too. `parent.records`: the Apex's device keeps a record of each Fin it places with the
 * account (`TreeEdgeSchema`), so this Fin's notices go to the account; a device from before that says nothing, and
 * is sent them itself.
 */
export interface AgentsPlaceInput {
  version: number
  op: string
  clientKey: string
  parent: { device: string; thread: string; session: string; conversation?: string; access: AccessTier; records?: true }
  /**
   * The account the Apex's Session is on its device's list for, which is that device's own: the Fin is that account's
   * here only when this device took the call signed in to the same one. A device from before sends none, and a Fin of
   * an Apex no account holds is nobody's (`ThreadStore.startFin`).
   */
  owner?: PlacementAccount
  account?: string
  brief: Brief
  name: string
  title?: string
  role?: ChildRole
  harness: string
  model?: string
  reasoning?: string
  fast?: boolean
  /**
   * Its lead's harness and model now, which a Fin on the same harness that names none runs on (`FinTuningInput.apex`),
   * as one started beside its lead does: the place holds it to its own catalog. Optional: a device from before sends none.
   */
  lead?: { harness: string; settings: SessionSettings }
  /** Repo-relative paths this placed/cloud Fin will edit, for `outsideTouches` audit and scope-drift checks. */
  touches?: string[]
  access: AccessTier
  workspace: PlaceWorkspace
  /** The grant, runner certificate and signed request the target device checks it by (`agent-call-trust.ts`, `CarriedAuth`). */
  auth?: DeviceCallAuth
  hybrid?: DeviceCallAuth
  mode?: StartMode
  wake?: WakeOn
  queue?: boolean
  /**
   * The person's rules for every Fin, the Apex's FIN-RULES.md and their rules for roles, as its device reads them
   * (`PlacedRules`), so the Fin reads them where it runs. Optional: a device from before sends none, and a host from before ignores them.
   */
  rules?: { forFins?: string; apexFins?: string; roleRules?: FinRule[] }
  /**
   * What its lead's shared notes and other Fins say for this one (`sharedBlock`), as its lead's device has them, for
   * its brief. Optional: a device from before sends none, and a host from before starts it on its brief alone.
   */
  shared?: string
  /** The files its brief came with, to a host that says `files`. */
  files?: CarriedFile[]
  /**
   * To a cloud Fin's machine: the person's own instruction files by their path under the home folder, once they said
   * they go (`contracts/cloud-global-instructions.ts`). The machine writes them under its home; any other host ignores them.
   */
  home?: Array<{ path: string; text: string }>
  /** An API run's tree's binding, from its lead's host: kept for the lead before the Fin starts (`Agents.place`). */
  bound?: import("@mako/protocol/device-runs").ApiRunBound
}

export interface AgentsPlaced {
  child: string
  name: string
  session?: string
  conversation?: string
  harness: string
  access: AccessTier
  state: ChildState["kind"]
  runsOn?: string
  /**
   * The model it runs on and its words there (`ChildThread.model`, `runsOn`): its Apex's device keeps them on its
   * record (`Placed.model`), so its roster, its start's answer and an API run's Fin say what it runs on, as one
   * started there does. Optional: a host from before sends only the line.
   */
  model?: string
  words?: FinTuningWords
  note?: string
  deduped?: true
  /** The source kept with the actual Fin edge, never echoed from an unchecked caller. */
  sourceSha256?: string
}

/**
 * A placed Fin's report for its Apex's device (`mako:agents-notice`), under `notice:{child}:{reportId}`: a repeat is
 * the same notice, and one from an owner older than the newest heard is refused (`stale-owner`).
 */
export interface AgentsNoticeInput {
  id: string
  /** The Fin's start (`start:{apexSession}:{clientKey}`): a notice that outruns its start's answer waits for it. */
  op: string
  parent: { thread: string; session: string }
  child: string
  /** It crosses the host call unbranded; the Apex's device parses it. */
  report: z.input<typeof ReportSchema>
  /**
   * How the Fin stands as this is sent: whether it holds a place, and the newest of its Apex's messages it had heard
   * by then (`RemoteParent.heard`). Its Apex's device takes it only when that's no older than what it sent the Fin,
   * and only the newest said: `owner` is the host that says it (its generation) and `seq` its count of sayings. A
   * Fin whose standing changes with nothing new to report says its last report again, with how it stands now.
   */
  standing?: { heard: number; working: boolean; owner: number; seq: number }
}

/**
 * Who sent a notice the account delivers, as the account says it from the sender's credential (`TreeNoticeFromSchema`):
 * the Fin's start where it has one on record, where the Fin runs, and the notice's number and time among its Apex's
 * Session's. Never the sender's own word.
 */
export interface AgentsNoticeFrom {
  op?: string
  place: { kind: "cloud"; thread: string; machine: string; generation: number } | { kind: "device"; device: string }
  seq: number
  at: number
}

/**
 * What `mako:agents-notice` takes: a notice straight from the Fin's device, which names the Fin's start itself (`op`),
 * or one the account held for the Apex's Session and delivers (`TreeNoticeDeliverySchema`), which says who sent it
 * (`from`) and names no `op`. Never both: `from` is taken only from the account (`Agents.notice`).
 */
export interface AgentsNoticeCall extends Omit<AgentsNoticeInput, "op"> {
  op?: string
  from?: AgentsNoticeFrom
}

/**
 * A placed start its Apex stopped before it knew how the start went (`mako:agents-cancel`), by the start's op. The
 * device ends the Fin if that start made one, and answers it; if it made none, it keeps the stop, so the start is
 * refused whenever it arrives. A repeat answers the same.
 */
export interface AgentsCancelInput {
  version: number
  op: string
  parent: { device: string; thread: string; session: string; conversation?: string; access: AccessTier }
  reason?: string
  /** The grant, runner certificate and signed request the target device checks it by (`agent-call-trust.ts`, `CarriedAuth`). */
  auth?: DeviceCallAuth
  hybrid?: DeviceCallAuth
}

/** `fin`: the Fin that start had made here, now stopped. Absent: it made none, and never will. */
export type AgentsCancelled = { cancelled: true; fin?: AgentsPlaced } | AgentRefused

/** Heard, once: a refusal that isn't `stale-owner` leaves it in the Fin's device's outbox, to be sent again. */
export type AgentsNoticed = { heard: true; deduped?: true } | AgentRefused

/**
 * `mako:apex-fin-call`: one of an Apex's operations on a Fin it placed on this device, relayed by the account for an
 * Apex that runs in the cloud now (`@mako/protocol/apex-cloud`'s `ApexFinCallSchema`, read again there): the Fin's
 * device and Thread, the operation, and its caller and input as a device's Apex sends them. Only the account delivers
 * one, and its caller's `device` is the cloud Thread the account says it came from.
 */
export interface ApexFinRelayed {
  device: string
  child: string
  channel: "mako:agents-list" | "mako:agents-read" | "mako:agents-send" | "mako:agents-answer" | "mako:agents-stop"
  /** `auth`: the grant, runner certificate and signed request this device checks it by (`@mako/protocol/device-trust`). */
  caller: ApexCaller
  input: Record<string, JsonValue>
}

/**
 * `mako:apex-cloud-fin-call`: a cloud Apex's call on a Fin it placed on this cloud machine, or the start or cancel of
 * one, relayed by the account (`@mako/protocol/apex-cloud`'s `ApexCloudFinCallSchema`, read again there): the Fin's
 * cloud Thread, the operation, the Apex as its caller (its `device` the cloud Thread it runs in, as the account says),
 * and the call's input. `child` names the Fin of a list, a read, a message, an answer or a stop.
 */
export interface ApexCloudFinRelayed {
  cloud: string
  child?: string
  channel: "mako:agents-capabilities" | "mako:agents-place" | "mako:agents-cancel" | ApexFinRelayed["channel"]
  caller?: ApexCaller
  input: Record<string, JsonValue>
}

/**
 * `mako:apex-mail`: a message from another host's Apex, held by the account for a Session this host owns and delivered
 * by the account alone (`@mako/protocol/apex-mail`'s `ApexMailDeliverySchema`, read again there before anything is
 * kept). `returned`: one of this host's own, given back because its recipient never took it.
 */
export interface ApexMailCall {
  mail: {
    id: string
    account?: string
    team?: string
    from: { session: string; thread: string; name: string; handle?: string }
    to: { session: string; name?: string }
    kind: "ask" | "answer" | "handoff" | "fyi"
    re?: string
    chain: { root: string; hop: number; path: string[] }
    task?: string
    text: string
    by?: number
    deliver?: "queue" | "steer"
    why?: string
  }
  account: string
  seq: number
  at: number
  place: { kind: "device"; device: string } | { kind: "cloud"; thread: string }
  returned?: { why: "undelivered" | "archived"; at: number }
}

/** What this host answers the account's delivery of a message (`ApexMailAckSchema`). */
export type ApexMailAcked = { heard: true; deduped?: true } | { refused: "stale-owner" | "unknown-recipient" | "archived"; why: string }

/** A refusal is an answer, not an error, so every door says it the same way. */
type AgentRefusalReason =
  | "place-unavailable"
  | "access"
  | "budget"
  | "cycle"
  | "unknown-child"
  | "unknown-apex"
  | "unknown-harness"
  | "unknown-thread"
  | "unknown-model"
  | "limited"
  | "unknown-rule"
  | "no-parent"
  | "conflict"
  | "stale-owner"
  | "rate-limited"
  /** A task passed through as many Apexes as one may (`APEX_MAIL_HOPS`): it's the sender's or the person's now. */
  | "loop"
  /** Handing a task back to the Apex it came from: the person's call. */
  | "handback"
  /** Replying to an answer, which is owed nothing. */
  | "answered"
  | "unavailable"
  | "unsupported"
  /** It would edit files another of the caller's Fins at work edits, or the caller changed (`AgentsStartInput.touches`). */
  | "overlap"
export interface AgentRefused {
  refused: AgentRefusalReason
  why: string
}

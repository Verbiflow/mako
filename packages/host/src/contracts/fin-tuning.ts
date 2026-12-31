import type { ChildRole } from "./agents.js"
import { z } from "zod"
import {
  modelByIdentity,
  optionAccepts,
  optionDefault,
  SessionSettingsSchema,
  settingsWithVariant,
  type ModelOption,
  type SessionModel,
  type SessionSettings,
  type SettingValue,
} from "@mako/sessions/settings"

/**
 * What a Fin runs on, decided once as it starts and the same on every harness.
 *
 * Without a model named, a Fin runs on what the person uses: their own choice
 * for Fins on that harness (Settings › Models), else its Apex's model and
 * options when it shares the Apex's harness, else the model they last chose
 * there themselves, else Mako's pick for the harness (`HarnessDefaults.work`),
 * and only then the harness's own default. A layer whose model the harness no
 * longer lists, or can't start, is passed over with a note the Apex and the
 * Fin's row both show.
 *
 * Named by the Apex or an outside caller (`agents_start`, `mako agents start`),
 * the model, reasoning and fast lane are each held to the harness's catalog,
 * leniently read ("opus 5.5", "extra high"), and a choice it doesn't offer is
 * refused with the ones it does. Reasoning and fast named without a model
 * apply to whichever model the layers chose.
 */

export const FIN_LOGIN_PREFIX = "login:"
const PORTABLE_ID = /^[a-f0-9]{64}$/

export function savedFinLogin(choice: string | undefined): string | undefined {
  if (choice === undefined) return undefined
  // Keep a failed choice explicit so it cannot fall through to another login.
  return choice.startsWith(FIN_LOGIN_PREFIX) && PORTABLE_ID.test(choice.slice(FIN_LOGIN_PREFIX.length)) ? choice : FIN_LOGIN_PREFIX
}

/** Saved choices travel between devices. A local slot such as default says nothing about its owner. */
export function finLogin(entry: { portableIdentity?: string }): string | undefined {
  return entry.portableIdentity && PORTABLE_ID.test(entry.portableIdentity) ? FIN_LOGIN_PREFIX + entry.portableIdentity : undefined
}

export function finLoginName(entries: readonly { name: string; portableIdentity?: string }[], choice: string): string | undefined {
  if (!choice.startsWith(FIN_LOGIN_PREFIX)) return undefined
  const matches = entries.filter((entry) => finLogin(entry) === choice)
  return matches.length === 1 ? matches[0]?.name : undefined
}

const FinAccountSchema = z.string().min(1).max(256).optional()
export const FinDefaultSchema = z.lazy(() => SessionSettingsSchema.extend({ account: FinAccountSchema }))
export type FinDefault = z.infer<typeof FinDefaultSchema>
export const FinDefaultsSchema = z.lazy(() => z.record(z.string().min(1).max(64), FinDefaultSchema))
export type FinDefaults = z.infer<typeof FinDefaultsSchema>

/** The most rules a person keeps, and the longest one: what every Apex reads must stay short. */
export const FIN_RULES_LIMIT = 12
export const FIN_RULE_CHARS = 280

/** Where a rule sends a Fin: a harness, and the model and options to run it on there, or what the person uses there. */
export const FinTargetSchema = z.lazy(() => z.object({ harness: z.string().min(1).max(64), account: FinAccountSchema, settings: SessionSettingsSchema.optional() }))
export type FinTarget = z.infer<typeof FinTargetSchema>

/** The roles a rule can be for: every role a Fin starts with (`ChildRole`). */
export const FIN_RULE_ROLES = ["lead", "researcher", "worker", "reviewer", "verifier"] as const satisfies readonly ChildRole[]
export type FinRuleRole = ChildRole

/**
 * What a rule for a role says in words, which a build from before rules for roles reads and shows as any rule's: its
 * Apex follows it by its words there, and it drops `role` on its next save, leaving the words.
 */
const ROLE_RULE_WHEN = {
  lead: "Fins started with role lead, to start Fins of their own",
  researcher: "Fins started with role researcher",
  worker: "Fins started with role worker",
  reviewer: "Fins started with role reviewer",
  verifier: "Fins started with role verifier",
} as const satisfies Record<ChildRole, string>

/** A rule for a role as Settings › Models names it, in place of its words. */
export const ROLE_RULE_LABELS = {
  lead: "Fins that start Fins",
  researcher: "Researchers",
  worker: "Builders",
  reviewer: "Reviewers",
  verifier: "Verifiers",
} as const satisfies Record<ChildRole, string>

/** A new rule for `role`, to `target`. */
export function newRoleRule(id: string, role: ChildRole, target: FinTarget): FinRule {
  return { id, role, when: ROLE_RULE_WHEN[role], target }
}

/**
 * One of the person's rules, in their own words: work like `when` goes to `target`. One with a `role` is for every Fin
 * started with that role (`roleRule`), which follows it by itself unless its start names a harness, model or rule.
 */
export const FinRuleSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(64),
  when: z.string().trim().min(1).max(FIN_RULE_CHARS),
  target: FinTargetSchema,
  role: z.enum(FIN_RULE_ROLES).optional(),
}))
export type FinRule = z.infer<typeof FinRuleSchema>

/** The longest standing rules a person writes for one role: every agent of that role reads them whole. */
export const ROLE_RULES_CHARS = 2000

/**
 * How the person wants an Apex to pick its Fins' harness and model (Settings › Models): rules in their own words, first
 * fit wins, read by every Apex as it starts a Fin and named on the Fin it chose, and where the rest go (`otherwise`;
 * absent, the Apex's own harness). `forFins`, `forLeads` and `forApexes` are their standing rules for every agent of each
 * role (`ROLE_READERS`), in their own words; absent or empty, there are none.
 */
export const FinPolicySchema = z.lazy(() => z.object({
  rules: z.array(FinRuleSchema).max(FIN_RULES_LIMIT),
  otherwise: FinTargetSchema.optional(),
  forFins: z.string().trim().max(ROLE_RULES_CHARS).optional(),
  forApexes: z.string().trim().max(ROLE_RULES_CHARS).optional(),
  forLeads: z.string().trim().max(ROLE_RULES_CHARS).optional(),
}))
export type FinPolicy = z.infer<typeof FinPolicySchema>

/**
 * The rule for `role` a Fin started with that role and nothing else named follows by itself, with its number: one rule
 * per role at most, and a Fin with no role goes on to `otherwise` as before.
 */
export function roleRule(policy: Pick<FinPolicy, "rules"> | undefined, role: FinRuleRole | undefined): { rule: FinRule; n: number } | undefined {
  if (!role || !policy) return undefined
  const index = policy.rules.findIndex((rule) => rule.role === role)
  return index < 0 ? undefined : { rule: policy.rules[index]!, n: index + 1 }
}

/**
 * The person's standing rules for one role, as `FinPolicy` keeps them: `forFins` every Fin reads; `forLeads` every
 * Thread that starts Fins, so every top-level Thread and a Fin started as a lead or leading since; `forApexes` every
 * Apex the person made. `forApexes` was read by every top-level Thread before Apexes were only the made ones: its rules
 * were the person's for Apexes, so they stay theirs, and Threads that only start Fins read `forLeads` instead.
 */
export const ROLE_RULES = ["forFins", "forLeads", "forApexes"] as const
export type RoleRules = (typeof ROLE_RULES)[number]

/**
 * The names of the person's standing rules among the standing lines of Mako's note (`standingLines`): each said whole
 * to a new process, then again only when it changes, and forgotten when the harness compacts or rewinds its history.
 */
export const ROLE_RULE_LINES = { forFins: "fin-rules", forLeads: "lead-rules", forApexes: "apex-rules" } as const satisfies Record<RoleRules, string>

/** Who each role's rules are for, as their line's head and Settings' title say it. */
export const ROLE_READERS = { forFins: "every Fin", forLeads: "every Thread that starts Fins", forApexes: "every Apex" } as const satisfies Record<RoleRules, string>

/** Each role's standing line, by its name (`ROLE_RULE_LINES`); undefined where there's nothing to say. */
export type RoleRuleLines = { [Role in RoleRules as (typeof ROLE_RULE_LINES)[Role]]?: string }

/** Which roles' rules a conversation takes (`ROLE_RULES`), and the rule lines its history ever carried. */
interface RuleReader {
  takes: Readonly<Record<RoleRules, boolean>>
  /** The rule lines (`ROLE_RULE_LINES`) the conversation's history ever carried: a line it read stays, to say the rules went. */
  read: ReadonlySet<string>
}

/**
 * The person's standing rules as standing lines of Mako's note, by name: each under its head, or once the conversation
 * read some and they were cleared or are no longer its role's, the line that says they no longer apply. A line it has
 * nothing to say on is undefined, so a person who never wrote any rules changes no note.
 */
export function roleRuleLines(policy: Pick<FinPolicy, RoleRules> | undefined, reader: RuleReader): RoleRuleLines {
  const line = (role: RoleRules): string | undefined => {
    const text = reader.takes[role] ? policy?.[role]?.trim() : undefined
    if (text) return `The person's rules for ${ROLE_READERS[role]}:\n${text}`
    return reader.read.has(ROLE_RULE_LINES[role]) ? `The person's rules for ${ROLE_READERS[role]} no longer apply to you.` : undefined
  }
  return { [ROLE_RULE_LINES.forFins]: line("forFins"), [ROLE_RULE_LINES.forLeads]: line("forLeads"), [ROLE_RULE_LINES.forApexes]: line("forApexes") }
}

/**
 * What the person's rules add to Mako's note for a new agent of `role`, as Settings previews it on every device: its
 * standing line (`roleRuleLines`), and for a Thread that starts Fins the rules for which work goes where
 * (`finPolicyNote`). Empty when they add nothing.
 */
export function roleRulesPreview(role: RoleRules, policy: FinPolicy, target: (target: FinTarget) => string): string[] {
  const takes = { forFins: false, forLeads: false, forApexes: false, [role]: true }
  const lines = Object.values(roleRuleLines(policy, { takes, read: new Set() })).filter((line) => line !== undefined)
  return role === "forLeads" ? [...lines, ...finPolicyNote(policy, target)] : lines
}

/**
 * The person's ceiling on a day's cloud spend, in cents (`cloud.dailySpendCents`, Settings › Models): the daily spend of
 * the default plan the account holds every cloud Fin, automation and API run to until billing installs another
 * (mako-backend's `identity/default-plan.ts`, which reads the same key with the same bounds). Read by the account at
 * each start, so a change holds the next one. $20 a day for a person who never set one.
 */
export const CLOUD_SPEND_DEFAULT_CENTS = 2_000
export const CLOUD_SPEND_MAX_CENTS = 1_000_000
export const CloudSpendCeilingSchema = z.number().int().min(0).max(CLOUD_SPEND_MAX_CENTS)

/** A device's capacity as Settings › Fins shows it: the number in force, its usual one, and what it's based on. */
export interface FinCapacityReading {
  /** In force now: what the hardware and the cost of a Fin here give, or less while the machine has less left. */
  atOnce: number
  /** While `atOnce` is lower for now: the number this device usually runs. */
  usual?: number
  /** "14 cores, 36 GB · a Fin ≈ 0.35 core, 0.8 GB · room for 1 build". */
  why: string
  /** Why it's under `usual` now: "little memory left". */
  pressure?: string
  /** False while it's still on the measured defaults, before this machine read enough of its own Fins. */
  measured: boolean
  /** What this device runs now for another place's Threads, each in a Fin's place: "an iOS simulator for a cloud Thread". */
  lent?: string[]
}

/**
 * What bounds the cloud's Fins: each runs on a machine of its own, so no device's count does, only the person's plan
 * (how many at once) and the daily spend ceiling they set. Absent, either one holds nothing.
 */
export interface CloudFinLimits {
  unavailable?: "no-cloud" | "policy" | "usage" | "price" | "unresolved" | "unavailable"
  atOnce?: number
  /** The account's machines running now, every Thread's and Fin's, as its last reading said. */
  running?: number
  dailySpendCents?: number
  spentTodayCents?: number
  reservedTodayCents?: number
}

/**
 * What a place's Fins at once are held to: a device's own count, or the cloud's plan and spend. `lowered.lately`: the
 * most a device lowered for now took within the last two minutes.
 */
export type FinPlaceLimit = { place: "device"; atOnce: number; lowered?: { normal: number; why: string; lately?: number } } | ({ place: "cloud" } & CloudFinLimits)

/** The cloud's bounds as Settings › Models says them: "8 at once · $20.00 a day", or "By your plan". */
export function cloudWords(limits: CloudFinLimits): string {
  if (limits.unavailable) return "Cloud limits unavailable"
  const parts = [...limits.atOnce !== undefined ? [`${limits.atOnce} at once`] : [], ...limits.dailySpendCents !== undefined ? [`$${(limits.dailySpendCents / 100).toFixed(2)} a day`] : []]
  return parts.length ? parts.join(" · ") : "By your plan"
}

/**
 * This device's Fins at work against how many it runs at once, as every answer says them: `agents_status` `room.here`,
 * a start's `atOnce`, and a refused or queued start's words, all read from one count (`FinRoom.deviceRoom`).
 *
 * A Fin is at work while a turn of it runs: launching, sent, running, or a retry Mako sends by itself, and it isn't
 * waiting on the person. Only those hold a place, here or in a tree. One that shows as working with no turn running
 * (waiting on its own Fins, on a wait it armed, on a command it left running, on its move or a usage limit's reset)
 * holds none, or a lead's Fins would wait for the lead: it's counted as waiting, apart (`room.tree.waiting`).
 *
 * The number moves while Fins run: what the machine has left lowers it a step at a time.
 * Fins already at work keep going when it drops, and a Fin given new work goes on without waiting for room, so
 * `working` can pass `of`: `why` then says so.
 */
export interface DeviceRoom {
  /** Fins at work on this device, every Thread's, with other places' work it runs in a Fin's place (`lent`). */
  working: number
  /** How many it runs at once now, by its capacity (`fin-capacity.ts`). */
  of: number
  /** Of `working`: Fins outside the asking Thread's tree. */
  others?: number
  /** Of `working`: other places' work this device runs in a Fin's place. */
  lent?: number
  /** While `of` is below its usual number, or `working` is past it: why, in words. */
  why?: string
}

/** What a device's `working` holds besides the asker's own tree's Fins. */
export type DeviceParts = Pick<DeviceRoom, "others" | "lent">

/** `DeviceParts` in words: " (2 of them other Threads', 1 another place's work it runs)". */
function deviceParts(parts: DeviceParts): string {
  const said = [...parts.others ? [`${parts.others} of them other Threads'`] : [], ...parts.lent ? [`${parts.lent} another place's work it runs`] : []]
  return said.length ? ` (${said.join(", ")})` : ""
}

/** Why a device can have more Fins at work than it takes now. */
const FINS_PAST = "Fins already at work keep going when the number drops, and a Fin given new work goes on without waiting for room; a new start waits until fewer are at work"

/**
 * How a device's Fins at work stand against its number, in one sentence: what the count holds, a number lowered for
 * now and why, and Fins past it and why they run. A count lowered for now reads like a bug as "4 of the 1", and one
 * past its number as "8 of the 7".
 */
export function deviceRoomWords(working: number, limit: Extract<FinPlaceLimit, { place: "device" }>, parts: DeviceParts = {}): string {
  const of = limit.atOnce
  const past = working - of
  const pastWords = past > 0 ? `${past} past it: ${FINS_PAST}` : ""
  if (!limit.lowered && past <= 0) return `${working} of the ${of} Fins this device runs at once ${working === 1 ? "is" : "are"} at work${deviceParts(parts)}`
  const counted = `${working} Fin${working === 1 ? " is" : "s are"} at work on this device${deviceParts(parts)}`
  if (!limit.lowered) return `${counted}, ${past} past the ${of} it runs at once now: ${FINS_PAST}`
  return `${counted}, and it takes ${of} at once for now, not its usual ${limit.lowered.normal}: ${limit.lowered.why}${pastWords ? `. ${pastWords}` : ""}`
}

/** `DeviceRoom.why`: said only while the number is lowered or passed, so a plain count carries no words. */
export function deviceRoomWhy(working: number, limit: Extract<FinPlaceLimit, { place: "device" }>, parts: DeviceParts = {}): string | undefined {
  return limit.lowered || working > limit.atOnce ? deviceRoomWords(working, limit, parts) : undefined
}

/** Why a place takes no more Fins now, in the words a refused start or a queued one says; undefined while it has room. */
export function placeFull(limit: FinPlaceLimit, working: number, parts: DeviceParts = {}): string | undefined {
  if (limit.place === "device") return working < limit.atOnce ? undefined : deviceRoomWords(working, limit, parts)
  if (limit.unavailable) return "the account's cloud limits could not be confirmed"
  if (cloudSpent(limit)) return `today's cloud ${limit.reservedTodayCents ? "spend and reservations" : "spend"} reached the person's ceiling of $${((limit.dailySpendCents ?? 0) / 100).toFixed(2)}`
  if (limit.atOnce === 0) return "what's left of the person's cloud ceiling today doesn't pay for another machine"
  if (limit.atOnce !== undefined && working >= limit.atOnce) return `${working} of the ${limit.atOnce} machines the person's cloud plan runs at once are at work`
  return undefined
}

/** Whether today's cloud spend, with what's reserved of it, reached the person's ceiling. */
function cloudSpent(limits: CloudFinLimits): boolean {
  return limits.dailySpendCents !== undefined && (limits.spentTodayCents ?? 0) + (limits.reservedTodayCents ?? 0) >= limits.dailySpendCents
}

/** Whether a full place takes another Fin once one there ends: not a cloud whose limits can't be read, or whose spend for the day is reached. */
export function freesAsOneEnds(limit: FinPlaceLimit): boolean {
  return limit.place === "device" || (!limit.unavailable && limit.atOnce !== 0 && !cloudSpent(limit))
}

/** What the host keeps of the person's model choices for Fins (`mako:fin-defaults`). */
export interface FinChoicesReading {
  /** Settings › Models, by harness. */
  chosen: FinDefaults
  /** The model and options the person last started or sent with on each harness, as "what I use" there. */
  used: Readonly<Record<string, SessionSettings>>
  /** The person's rules for which work goes where. */
  policy: FinPolicy
  /** When each role's standing rules were last written, where the account knows (Settings › Rules & skills says it). */
  roleRulesAt?: Partial<Record<RoleRules, number>>
  /** How many Fins this device runs at once, which it decides itself; absent from a host before it did. */
  capacity?: FinCapacityReading
  /** The cloud's, once Fins start there: by the person's plan and spend ceiling, never this device's count. */
  cloud?: CloudFinLimits
  /** When a plan runs out mid-work (`RunOut`), for every Thread, Apex and Fin alike: `ask` or `wait`, never `continue`. */
  onRunOut: RunOut
  /** The person chose it in Settings › Models (or answered the question an older build asked once). Nothing asks when it's absent: ask applies. */
  onRunOutChosen?: true
}

/**
 * When a harness's plan runs out in the middle of work, for every Thread, Apex and Fin alike (Settings › Models, a
 * setting, never asked). Without a separate local approval, both choices hold the work and offer the
 * person's one click to another account, model or harness; `ask` also raises the notice in Needs you, `wait` holds it
 * quietly until the reset. `continue` stays in the schema only so an older build's value, or the web's, still parses;
 * it reads as `ask` (`runOutOf`).
 */
export const RunOutSchema = z.enum(["continue", "wait", "ask"])
export type RunOut = z.infer<typeof RunOutSchema>
/** What a host acts on: `continue` is no longer one of them. */
export type RunOutChoice = Exclude<RunOut, "continue">

/**
 * The choice in effect from what the account holds (`limits.onRunOut`): wait, or ask for anything else, `continue`
 * included, which builds from before 2026-12-03 acted on by moving work themselves. `fins.moveOnLimit`, the switch
 * builds before the three-way choice read, isn't read: every account that ran a build since holds it as false.
 */
interface RunOutReading {
  choice: RunOutChoice
  chosen: boolean
}

export function runOutOf(onRunOut: RunOut | undefined): RunOutReading {
  return { choice: onRunOut === "wait" ? "wait" : "ask", chosen: onRunOut !== undefined && onRunOut !== "continue" }
}

/** Whether what the account holds is `continue`, which a host writes as `ask` once (`FinDefaultsStore.retireContinue`). */
export function movesOnByItself(onRunOut: RunOut | undefined): boolean {
  return onRunOut === "continue"
}

/**
 * The rules as an Apex reads them, ahead of the person's message when they're new to it: one short line each,
 * numbered as `agents_start`'s `rule` names them. Empty without rules or an `otherwise`.
 */
export function finPolicyNote(policy: FinPolicy, target: (target: FinTarget) => string): string[] {
  if (!policy.rules.length && !policy.otherwise) return []
  const byRole = policy.rules.some((rule) => rule.role) ? " A rule for a role applies by itself to a Fin you start with that role." : ""
  return [
    `The person's rules for picking a Fin's harness and model, first fit wins. Pass its number as agents_start's rule, and leave harness, model, reasoning and fast out unless the person named them:${byRole}`,
    ...policy.rules.map((rule, index) => `${index + 1}. ${oneLine(rule.when)} → ${target(rule.target)}`),
    policy.otherwise ? `None fits: ${target(policy.otherwise)} (leave rule out).` : "None fits: your own harness (leave rule out).",
  ]
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()

/** Where a Fin's model came from, most specific first; `connection` is a connection's model its harness's account ran out for. */
export const FinTuningSourceSchema = z.enum(["asked", "rule", "fins", "apex", "used", "mako", "harness", "connection"])
export type FinTuningSource = z.infer<typeof FinTuningSourceSchema>

/** What a spawn named, as the person said it through its Apex. */
interface FinAsked {
  model?: string
  reasoning?: string
  /** True for the model's fast lane or its fast sibling, false for its standard one. */
  fast?: boolean
}

export interface FinTuningInput {
  /** The harness's name as the person reads it. */
  label: string
  /** Its catalog; empty while it hasn't been read, when nothing can be held to it. */
  models: readonly SessionModel[]
  asked: FinAsked
  /** The person's rule the Apex followed, or their `otherwise`, on this harness: who it is in a note, and its model. */
  rule?: { who: string; settings: SessionSettings }
  /** Settings › Models for this harness. */
  chosen?: SessionSettings
  /** The Apex's model now, when the Fin runs on the Apex's harness. */
  apex?: SessionSettings
  /** The person's last model on this harness. */
  used?: SessionSettings
  /** Mako's pick for the harness. */
  recommended?: SessionSettings
}

export type FinTuning =
  | { settings?: SessionSettings; source: FinTuningSource; notes: string[] }
  | { refused: string }

/** What a Fin runs on in words: its model's label, its reasoning level's and whether it's on the fast lane. */
export interface FinTuningWords {
  model: string
  reasoning?: string
  fast?: true
}

const LIST_LIMIT = 30

export function resolveFinTuning(input: FinTuningInput): FinTuning {
  const { models, asked, label } = input
  const notes: string[] = []
  let base: { model: SessionModel | undefined; settings: SessionSettings; source: FinTuningSource } | undefined
  if (asked.model) {
    const found = findModel(models, asked.model)
    if ("refused" in found) return { refused: `${label} ${found.refused}` }
    if (found.model?.unavailable) return { refused: `${label} lists ${found.model.label} but can't start it: ${found.model.unavailable}` }
    base = { model: found.model, settings: found.model ? { model: found.model.id } : { model: asked.model }, source: "asked" }
  } else {
    const layers: [FinTuningSource, SessionSettings | undefined, string][] = [
      ["rule", input.rule?.settings, input.rule?.who ?? "Your rule"],
      ["fins", input.chosen, `Your Fins default for ${label}`],
      ["apex", input.apex, "The model of the Thread that started it"],
      ["used", input.used, `Your last model on ${label}`],
      ["mako", input.recommended, `Mako's pick for ${label}`],
    ]
    for (const [source, settings, who] of layers) {
      if (!settings?.model) continue
      const expanded = settingsWithVariant(models, settings)
      const model = modelByIdentity(models, expanded.model)
      if (models.length && (!model || model.unavailable)) {
        notes.push(`${who}, ${model?.label ?? settings.model}, ${model ? `can't start (${model.unavailable})` : `isn't listed by ${label} anymore`}`)
        continue
      }
      base = { model, settings: { model: model?.id ?? settings.model, ...carried(model, expanded.options) }, source }
      break
    }
  }
  if (!base) {
    if (asked.reasoning || asked.fast !== undefined)
      return { refused: `${label} names no model to set ${asked.reasoning ? "reasoning" : "speed"} on: name one.${choices(models)}` }
    return { source: "harness", notes: notes.length ? [`${notes.join("; ")}: it runs on ${label}'s own default.`] : [] }
  }
  let { model, settings } = base
  if (asked.fast !== undefined && model) {
    const sped = withSpeed(models, model, settings, asked.fast, label)
    if ("refused" in sped) return sped
    ;({ model, settings } = sped)
  } else if (asked.fast !== undefined && !models.length) {
    return { refused: `${label}'s models haven't been read here yet, so its fast lane can't be told apart: leave fast out, or try again in a moment.` }
  }
  if (asked.reasoning) {
    if (!model) settings = { ...settings, options: { ...settings.options, effort: asked.reasoning } }
    else {
      const option = model.options.find((each) => each.role === "reasoning" && !each.disabledReason)
      if (!option) return { refused: `${model.label} on ${label} has no reasoning levels: leave reasoning out, or name a model that has them.${reasoningChoices(models)}` }
      const value = findValue(option, asked.reasoning)
      if (value === undefined) return { refused: `${model.label} on ${label} takes reasoning ${valueList(option)}, not ${asked.reasoning}.` }
      settings = { ...settings, options: { ...settings.options, [option.id]: value } }
    }
  }
  const words = model ? finTuningWords(models, settings) : undefined
  return {
    settings,
    source: base.source,
    notes: notes.length ? [`${notes.join("; ")}: it runs on ${words?.model ?? settings.model} instead.`] : [],
  }
}

/** A Fin's model and options as the person reads them, from its harness's catalog; undefined for a model it doesn't list. */
export function finTuningWords(models: readonly SessionModel[], settings: SessionSettings | undefined): FinTuningWords | undefined {
  if (!settings?.model) return undefined
  const expanded = settingsWithVariant(models, settings)
  const model = modelByIdentity(models, expanded.model)
  if (!model) return undefined
  const words: FinTuningWords = { model: model.label }
  const value = (option: ModelOption) => expanded.options?.[option.id] ?? optionDefault(option)
  const reasoning = model.options.find((option) => option.role === "reasoning")
  const level = reasoning && value(reasoning)
  if (reasoning && level !== undefined) words.reasoning = choiceLabel(reasoning, level)
  const speed = model.options.find((option) => option.role === "speed")
  if (speed && isOn(speed, value(speed))) words.fast = true
  return words
}

/** "Opus 5.5 · High · Fast": a Fin's words in one line. */
export function finTuningLine(words: FinTuningWords): string {
  return [words.model, words.reasoning, words.fast && "Fast"].filter(Boolean).join(" · ")
}

/** The options a layer carries onto `model`: those it offers and accepts, never a plan mode, which is its Apex's own. */
function carried(model: SessionModel | undefined, options: SessionSettings["options"]): Pick<SessionSettings, "options"> {
  if (!options) return {}
  if (!model) return { options }
  const kept: Record<string, SettingValue> = {}
  for (const [id, value] of Object.entries(options)) {
    const option = model.options.find((each) => each.id === id)
    if (option && option.role !== "plan" && !option.disabledReason && optionAccepts(option, value)) kept[id] = value
  }
  return Object.keys(kept).length ? { options: kept } : {}
}

const squash = (text: string) => text.toLowerCase().replace(/[\s._\-/:()[\]]+/g, "")

/** A model by id, alias or variant, then by its id or label in any case or spacing, then by the one label it ends or holds. */
export function findModel(models: readonly SessionModel[], asked: string): { model: SessionModel | undefined } | { refused: string } {
  if (!models.length) return { model: undefined }
  const exact = models.find(model => model.id === asked) ?? modelByIdentity(models, asked)
  if (exact) return { model: exact }
  const want = squash(asked)
  const same = models.filter((model) => squash(model.id) === want || squash(model.label) === want)
  if (same.length === 1) return { model: same[0] }
  for (const fits of [(text: string) => text.endsWith(want), (text: string) => text.includes(want)]) {
    const found = models.filter((model) => fits(squash(model.label)) || fits(squash(model.id)))
    if (found.length === 1) return { model: found[0] }
    if (found.length > 1) return { refused: `has several models for "${asked}": ${found.slice(0, LIST_LIMIT).map(modelWords).join(", ")}. Name one.` }
  }
  return { refused: `has no model "${asked}".${choices(models)}` }
}

function modelWords(model: SessionModel): string {
  return model.label === model.id ? model.id : `${model.label} (${model.id})`
}

function choices(models: readonly SessionModel[]): string {
  const offered = models.filter((model) => !model.unavailable)
  if (!offered.length) return ""
  const more = offered.length - LIST_LIMIT
  return ` Its models: ${offered.slice(0, LIST_LIMIT).map(modelWords).join(", ")}${more > 0 ? `, and ${more} more` : ""}.`
}

function reasoningChoices(models: readonly SessionModel[]): string {
  const levelled = models.flatMap((model) => {
    const option = !model.unavailable && model.options.find((each) => each.role === "reasoning" && !each.disabledReason)
    return option ? [`${model.label} (${valueList(option)})`] : []
  })
  return levelled.length ? ` Those that do: ${levelled.slice(0, LIST_LIMIT).join("; ")}.` : ""
}

/** Spellings people use for the same level, each to the catalog's own. */
const LEVEL_WORDS = new Map([
  ["extrahigh", "xhigh"], ["xhigh", "extrahigh"], ["veryhigh", "xhigh"], ["maximum", "max"], ["max", "maximum"], ["med", "medium"], ["mid", "medium"], ["min", "minimal"], ["off", "none"], ["lowest", "low"], ["highest", "max"],
])

function findValue(option: ModelOption, asked: string): SettingValue | undefined {
  if (option.kind === "boolean") return /^(on|true|yes)$/i.test(asked) ? true : /^(off|false|no)$/i.test(asked) ? false : undefined
  const wants = [squash(asked), LEVEL_WORDS.get(squash(asked))].filter(Boolean)
  return option.values.find((choice) => [choice.value, choice.label, ...(choice.aliases ?? [])].some((spelled) => wants.includes(squash(spelled))))?.value
}

function valueList(option: ModelOption): string {
  if (option.kind === "boolean") return "on or off"
  const values = option.values.map((choice) => choice.value)
  return values.length > 1 ? `${values.slice(0, -1).join(", ")} or ${values.at(-1)}` : (values[0] ?? "nothing")
}

function choiceLabel(option: ModelOption, value: SettingValue): string {
  if (option.kind === "boolean") return value === true ? "On" : "Off"
  return option.values.find((choice) => choice.value === value)?.label ?? String(value)
}

function isOn(option: ModelOption, value: SettingValue | undefined): boolean {
  if (value === undefined) return false
  if (option.kind === "boolean") return value === true
  if (option.booleanValues) return option.booleanValues.on === value
  return /fast|priority/i.test(String(value))
}

/** The value of a speed option that puts its model on the fast lane, or takes it off. */
function speedValue(option: ModelOption, fast: boolean): SettingValue | undefined {
  if (option.kind === "boolean") return fast
  if (option.booleanValues) return fast ? option.booleanValues.on : option.booleanValues.off
  const on = option.values.find((choice) => /fast|priority/i.test(choice.value))
  if (fast) return on?.value
  return option.values.find((choice) => choice !== on && (choice.default || /default|standard|off|normal/i.test(choice.value)))?.value
    ?? option.values.find((choice) => choice !== on)?.value
}

/** A model the harness lists as another's fast sibling: Grok's `grok-4.7-build-fast`, Devin's `swe-1.6-fast`. */
function fastSibling(models: readonly SessionModel[], model: SessionModel): SessionModel | undefined {
  return models.find((each) => each !== model && !each.unavailable && each.id.startsWith(`${model.id}-`) && /fast/i.test(each.id.slice(model.id.length)))
}

/** The model a fast sibling is the fast one of. */
function standardSibling(models: readonly SessionModel[], model: SessionModel): SessionModel | undefined {
  return models
    .filter((each) => each !== model && !each.unavailable && model.id.startsWith(`${each.id}-`) && /fast/i.test(model.id.slice(each.id.length)))
    .sort((left, right) => right.id.length - left.id.length)[0]
}

function withSpeed(
  models: readonly SessionModel[],
  model: SessionModel,
  settings: SessionSettings,
  fast: boolean,
  label: string
): { model: SessionModel; settings: SessionSettings } | { refused: string } {
  const to = (sibling: SessionModel) => ({ model: sibling, settings: { model: sibling.id, ...carried(sibling, settings.options) } })
  // A fast model of its own is left for its standard one, even where it lists a fast option too (Devin's SWE-1.6 Fast).
  const standard = standardSibling(models, model)
  if (!fast && standard) return to(standard)
  const option = model.options.find((each) => each.role === "speed")
  if (option && !option.disabledReason) {
    const value = speedValue(option, fast)
    if (value !== undefined) return { model, settings: { ...settings, options: { ...settings.options, [option.id]: value } } }
  }
  const sibling = fast ? fastSibling(models, model) : undefined
  if (sibling) return to(sibling)
  if (!fast || standard) return { model, settings }
  const lanes = models.filter((each) => !each.unavailable && (each.options.some((entry) => entry.role === "speed" && !entry.disabledReason) || standardSibling(models, each)))
  return {
    refused: `${model.label} on ${label} has no fast lane: leave fast out, or name a model that has one.${lanes.length ? ` Those that do: ${lanes.slice(0, LIST_LIMIT).map(modelWords).join(", ")}.` : ` No ${label} model has one.`}`,
  }
}

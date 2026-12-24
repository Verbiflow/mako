import { ReadModeFieldsSchema, readsOnly } from "./merged-tools.js"
import { z } from "zod"
import { LISTED_PLAN_CHARS, type ListedApex } from "@mako/protocol/thread-listing"
import { APEX_WORD, FIN_WORD, SHIVER_WORD } from "./agents.js"
import { askWords, childGroup, childStateOf, finLine, personQuestions, type OpenAsk } from "./children.js"
import type { NativeAgent } from "./native-agents.js"
import type { RoleRules } from "./fin-tuning.js"
import { notedMemories, unnotedCount, type Memory, type MemoryKind, type MemoryScope } from "./memory.js"
import type { ProposedLayer } from "./config-kinds.js"

/** Whether `apex` is the one `ref` names, as `apex:<ref>` does: its handle (or the code after its word), name or Thread. */
export function apexNamedBy(apex: { thread: string; handle: string; name: string }, ref: string): boolean {
  const words = ref.trim().replace(/^apex:/, "").toLowerCase()
  const handle = apex.handle.toLowerCase()
  return words.length > 0 && (words === apex.thread || words === handle || handle.endsWith(`-${words}`) || words === apex.name.toLowerCase())
}

/**
 * An Apex (docs/providers.md, "Apexes"): a top-level Thread the person, or an agent for them, made an Apex to own an area, with
 * a name, a description of what it handles, its own rules, its Fins' rules and a plan. No kinds or types: what it's for
 * is its description, which the Apex writes the lasting parts of into its rules and plan at its first task. Its profile
 * is what makes it one (`Agents.isMadeApex`), in the Thread store (`apexes`), with its files in its folder of the
 * person's data (`apexFolder`). Starting Fins never does: any Thread leads its Fins (`Agents.leadsFins`).
 */

export const APEX_NAME_CHARS = 60
/** A description's first line: who it is and what it owns, on its row, the addressee picker and notifications. */
export const APEX_LINE_CHARS = 140
/** What a description says below its first line: what it covers, what it doesn't, and whom to ask instead. */
export const APEX_MORE_CHARS = 600
/** A whole description: its line, the newline after it, and the rest. */
const APEX_DESCRIPTION_CHARS = APEX_LINE_CHARS + 1 + APEX_MORE_CHARS

export const ApexProfileSchema = z.object({
  thread: z.string().uuid(),
  name: z.string().trim().min(1).max(APEX_NAME_CHARS),
  /**
   * What it handles, "What it handles" in the New Apex form: a first line, then what it covers and doesn't
   * (`descriptionParts`). What the router, its peers and its own role line read.
   */
  description: z.string().max(APEX_DESCRIPTION_CHARS).optional(),
  /**
   * The description's first line, kept beside it for builds before descriptions, which read and write only this. One
   * that differs from the description's first line was changed by such a build, and wins (`apexDescription`).
   */
  purpose: z.string().trim().max(APEX_LINE_CHARS).optional(),
  createdAt: z.number(),
  /**
   * Whose Apex it is: the person's own today. A seam for shared accounts, where a team keeps one; nothing reads it yet.
   */
  owner: z.object({ kind: z.enum(["person", "team"]), id: z.string().min(1).max(200) }).optional(),
  /** Made new, or an existing Thread made an Apex (it keeps its history, branch and Fins). */
  from: z.enum(["new", "thread"]),
  /** The person, or the agent of the Thread that made it for them. */
  by: z.enum(["person", "agent"]),
  /** When the person last read its digest: what's new is what came after (`apexDigest`). */
  seenAt: z.number().optional(),
  /** The Needs you the Apex last saw at a turn's start, by item key: its next turn's note says whether it changed. */
  needsSaid: z.array(z.string().max(300)).max(64).optional(),
  /** When its name or description last changed: what its row's `apex.at` counts from (`listedApex`). */
  changedAt: z.number().optional(),
  /**
   * A description the Apex proposed for itself (`apex describe`), waiting for the person: the whole new text, why, when,
   * and the description it was proposed against. It never takes effect by itself, since the description decides what
   * work finds the Apex; the person uses it or dismisses it, and one proposed against a description since changed goes.
   */
  proposed: z.object({ text: z.string().max(APEX_DESCRIPTION_CHARS), why: z.string().max(400), at: z.number(), base: z.string().max(APEX_DESCRIPTION_CHARS).optional() }).optional(),
})
export type ApexProfile = z.infer<typeof ApexProfileSchema>

/** A description in its two parts: the line rows show, and what it covers and doesn't below it. */
interface DescriptionParts {
  line: string
  more?: string
}

/** A description's parts, its whitespace tidied: none when it says nothing. */
export function descriptionParts(text: string | undefined): DescriptionParts | undefined {
  const tidy = text?.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim()
  if (!tidy) return undefined
  const [first = "", ...rest] = tidy.split("\n")
  const more = rest.join("\n").replace(/\n{3,}/g, "\n\n").trim()
  return { line: first.trim(), ...(more && { more }) }
}

/** A description written back from its parts. */
export function descriptionText(parts: DescriptionParts): string {
  return parts.more ? `${parts.line}\n${parts.more}` : parts.line
}

/** Why a description can't be kept as it is, in words that say how to fix it; none when it fits. */
export function descriptionRefusal(text: string | undefined): string | undefined {
  const parts = descriptionParts(text)
  if (!parts) return undefined
  if (parts.line.length > APEX_LINE_CHARS) return `The first line of what it handles is at most ${APEX_LINE_CHARS} characters; this one is ${parts.line.length}. Keep who it is and what it owns there, and move the rest to the lines below.`
  if ((parts.more?.length ?? 0) > APEX_MORE_CHARS) return `Below its first line, what it handles is at most ${APEX_MORE_CHARS} characters; this is ${parts.more!.length}. Say what it covers, what it doesn't and whom to ask; how it works goes in its rules.`
  return undefined
}

/**
 * An Apex's description as it stands. A profile from before descriptions has its line alone (`purpose`); one whose
 * line a build before descriptions changed has that line over the rest it kept.
 */
export function apexDescription(profile: Pick<ApexProfile, "description" | "purpose">): string | undefined {
  const parts = descriptionParts(profile.description)
  const line = profile.purpose?.trim()
  if (!parts) return line || undefined
  if (line && line !== parts.line) return descriptionText({ line, ...(parts.more && { more: parts.more }) })
  return descriptionText(parts)
}

/** An earlier build's Fins' defaults, as its profile kept them: read once, to migrate them into the Apex's rules. */
export const RetiredFinsSchema = z.lazy(() => z.object({ harness: z.string().max(64).optional(), model: z.string().max(200).optional(), run: z.string().max(130).optional() }))
export type RetiredFins = z.infer<typeof RetiredFinsSchema>

/**
 * What an earlier build's Fins' defaults say as lines of the Apex's own rules (it starts its Fins; they don't read its
 * rules): the harness and model they start on, and where they run. None for defaults that said nothing.
 */
export function finDefaultsAsRules(fins: RetiredFins): string[] {
  const { harness, model, run } = fins
  const lines: string[] = []
  if (harness || model) lines.push(`- Start your ${FIN_WORD}s on ${[harness && `harness ${harness}`, model && `model ${model}`].filter(Boolean).join(", ")} (agents_start harness, model) unless a ${FIN_WORD} rule or the person names another.`)
  const device = run?.startsWith("device:") ? run.slice("device:".length).trim() : undefined
  if (device) lines.push(`- Run your ${FIN_WORD}s on ${device} when it's online (agents_start place: device:${device}) unless the work needs another place.`)
  return lines
}

/** A profile's description and the line older builds read, both from one text; none clears both. */
export function describedAs(text: string | undefined): Pick<ApexProfile, "description" | "purpose"> {
  const parts = descriptionParts(text)
  return parts ? { description: descriptionText(parts), purpose: parts.line } : {}
}

/** What a start that makes an Apex says of it (`LiveStartOptions.apex`): its profile less the Thread the start makes. */
export const ApexStartSchema = ApexProfileSchema.omit({ thread: true, createdAt: true, seenAt: true, needsSaid: true, changedAt: true, owner: true })
export type ApexStart = z.input<typeof ApexStartSchema>

// ── Rules, in layers ──

/**
 * The layers of standing rules, most general first. Each is said whole once to a process and again only when it
 * changes, as Mako's standing lines are (`standingLines`), so nothing is repeated turn to turn; the person's rules for
 * every Apex and every Fin (Settings › Models, `roleRuleLines`) stay their own lines between them. Repo rule files
 * (AGENTS.md, CLAUDE.md) load as each harness loads them, outside these, and Mako hands over the ones it doesn't
 * (`instructionReach`).
 */
export const RULE_LAYERS = ["you", "you-folder", "folder", "apex", "apex-fins"] as const
export type RuleLayer = (typeof RULE_LAYERS)[number]
/**
 * Calls of Mako's own tools that are an Apex's bookkeeping, never the person's to approve under any access: reading
 * Apexes, plans and rules, and an Apex writing its own plan, rules and lessons. Making, promoting, demoting an Apex and
 * moving Threads ask as any act for the person does.
 */
const APEX_BOOKKEEPING = new Set(["list", "get", "plan", "plan_write", "plan_edit", "plan_check", "rules", "rules_write", "rules_edit", "describe"])

/**
 * What a tree says inside itself through Mako's tools, which nobody approves either: a Fin's report to its Apex, and
 * reading how the Fins stand. Starting, moving, stopping and answering Fins ask as before.
 */
const WITHIN_THE_TREE = new Set(["agents_report", "agents_list", "agents_read", "agents_wait", "agents_status"])

/** The part of a Mako tool call's input that says whether it asks: an `apex` action, an `agents_send` addressee. */
export const AskedCallSchema = z.lazy(() => z.object({ action: z.string().optional(), to: z.string().optional(), clientKey: z.string().optional() }).loose())
type AskedCall = z.infer<typeof AskedCallSchema>

/**
 * `retries`: the keys of the Thread's `agents_start` calls refused for overlap lately (`Agents.startRetries`). The
 * person approved the refused call, so its retry under the same key (with `proceed` or `after`) isn't asked again.
 */
export function asksNobody(tool: string, call: AskedCall, retries?: readonly string[]): boolean {
  // A merged tool's read-only mode asks no more than the read-only tool it replaced (`MERGED_TOOLS`).
  if (tool === "memory_save" || tool === "memory_recall" || WITHIN_THE_TREE.has(tool) || readsOnly(tool, ReadModeFieldsSchema.catch({}).parse(call))) return true
  if (tool === "agents_start") return call.clientKey !== undefined && retries?.includes(call.clientKey) === true
  // A message is agents talking, to a Fin or another Apex alike, bounded by its own limits: no access mode asks for it.
  if (tool === "agents_send") return call.to !== undefined
  return tool === "apex" && call.action !== undefined && APEX_BOOKKEEPING.has(call.action)
}

/** Who writes each: the person in the Overview or Settings, and an Apex its own two through `apex rules_write`. */
export const RULE_LAYER_CHARS = 8_000
/** What every layer together adds to one agent's note: past it, the most general are cut, then left out. */
export const RULES_BUDGET_CHARS = 20_000
/** A layer cut to fit keeps at least this much, else it's left out. */
const CUT_FLOOR = 400

/** The standing line each layer is said as. */
const RULE_LAYER_LINES = {
  you: "rules:you",
  "you-folder": "rules:you-folder",
  folder: "rules:folder",
  apex: "rules:apex",
  "apex-fins": "rules:apex-fins",
} as const satisfies Record<RuleLayer, string>

/** One layer as an agent's note carries it: its words, its lessons, and what was cut to fit. */
export interface RulePart {
  layer: RuleLayer
  /** "You", "You in mako", "mako", "Mobile", "Mobile's Fins". */
  label: string
  /** Who reads it, in the Overview's words: "Every Thread you start, everywhere". */
  audience: string
  text: string
  memories: number
  /** Characters it holds before any cut. */
  chars: number
  /** What it adds to the note now. */
  sent: number
  fit?: "cut" | "left-out"
}

/** An Apex's own two layers, as its files hold them; an empty one is absent. */
export interface ApexOwnRules {
  rules?: string
  finRules?: string
}

/** The person's own layers for a folder and the lessons it reads, as Settings and the Overview edit them. */
export interface PersonLayers {
  you: string
  youFolder: string
  folder: string
  memories: Memory[]
}

/** What one reader takes of each layer: an Apex its own rules, a Fin its Apex's Fin rules, and everyone the person's. */
export interface RuleReading {
  you?: string
  youFolder?: string
  folder?: string
  folderName?: string
  memories: readonly Memory[]
  /** Lessons the turn's words left out of the note past the budget (`lessonsForTurn`): counted with those recall reaches. */
  unread?: ReadonlySet<string>
  apex?: { name: string; rules?: string; finRules?: string }
  /** For a Fin that leads Fins of its own, read as an Apex: the one it's a Fin of, whose Fin rules it follows too. */
  above?: { name: string; finRules?: string }
  as: "apex" | "fin" | "thread"
}

const AUDIENCE = (layer: RuleLayer, folder: string, apex: string): string => ({
  you: "Every Thread you start, everywhere",
  "you-folder": `Every Thread you start in ${folder}`,
  folder: `Every Thread in ${folder}, whoever starts it`,
  apex: `What ${apex} itself follows`,
  "apex-fins": `Every ${FIN_WORD} of ${apex} follows these; ${apex} doesn't`,
})[layer]

const LABEL = (layer: RuleLayer, folder: string, apex: string): string => ({
  you: "You",
  "you-folder": `You in ${folder}`,
  folder,
  apex,
  "apex-fins": `${apex}'s ${FIN_WORD}s`,
})[layer]

/** What the note says past a scope's essentials: how many more it keeps, and the tool that reaches them. */
export function unnotedLine(count: number): string {
  return `- ${count} more kept: memory_recall finds them by topic.`
}

/**
 * A scope's lessons as the note carries them, the last confirmed first: its essentials (`notedMemories`), then how many
 * more `memory_recall` reaches. One another replaced (`supersededBy`) is never read.
 */
function memoryLines(memories: readonly Memory[], scope: MemoryScope, unread: ReadonlySet<string> | undefined) {
  const essentials = notedMemories(memories, scope)
  const noted = unread?.size ? essentials.filter((memory) => !unread.has(memory.id)) : essentials
  const more = unnotedCount(memories, scope) + essentials.length - noted.length
  const lines = noted.map((memory) => `- ${memory.topic}: ${memory.lesson} (${memory.kind === "decision" ? "decided" : "confirmed"} ${new Date(memory.confirmedAt).toISOString().slice(0, 10)})`)
  return { lines: more ? [...lines, unnotedLine(more)] : lines, noted: noted.length }
}

/**
 * The layers a reader takes, each with its size and, past `RULES_BUDGET_CHARS`, what was cut to fit: the most
 * specific keep their room, so an Apex's own rules outlast the person's general ones. What the Overview's context
 * preview shows and the note carries are the same parts.
 */
export function ruleParts(reading: RuleReading, budget = RULES_BUDGET_CHARS): RulePart[] {
  const folder = reading.folderName ?? "this folder"
  const apex = reading.apex?.name ?? APEX_WORD
  const wanted: { layer: RuleLayer; text: string; memories: number; owner: string }[] = []
  const add = (layer: RuleLayer, rules: string | undefined, scope?: MemoryScope, owner = apex) => {
    const lessons = scope ? memoryLines(reading.memories, scope, reading.unread) : { lines: [], noted: 0 }
    const text = [rules?.trim(), lessons.lines.length ? `Remembered:\n${lessons.lines.join("\n")}` : undefined].filter(Boolean).join("\n\n")
    wanted.push({ layer, text, memories: lessons.noted, owner })
  }
  add("you", reading.you, "you")
  add("you-folder", reading.youFolder, "you-folder")
  add("folder", reading.folder, "folder")
  // A Fin that leads Fins: the Fin rules of the one above it, then its own, the more specific.
  if (reading.as === "apex" && reading.above) add("apex-fins", reading.above.finRules, undefined, reading.above.name)
  if (reading.as === "apex" && reading.apex) add("apex", reading.apex.rules)
  if (reading.as === "fin" && reading.apex) add("apex-fins", reading.apex.finRules)
  let left = budget
  const parts = new Map<RuleLayer, RulePart>()
  // The most specific first: what's left after it goes to the next more general one.
  for (const { layer, text, memories, owner } of [...wanted].reverse()) {
    const part: RulePart = { layer, label: LABEL(layer, folder, owner), audience: AUDIENCE(layer, folder, owner), text, memories, chars: text.length, sent: text.length }
    if (text.length > left) {
      if (left >= CUT_FLOOR) Object.assign(part, { text: `${text.slice(0, left - 1).trimEnd()}…`, sent: left, fit: "cut" as const })
      else Object.assign(part, { text: "", sent: 0, fit: "left-out" as const })
    }
    left -= part.sent
    parts.set(layer, part)
  }
  return wanted.map(({ layer }) => parts.get(layer)!)
}

/** The section of RULES.md where corrections land, one dated line each. */
const LEARNED_HEADING = "## Learned"

/**
 * RULES.md with its Learned section last, holding only its lessons: a real model folding its first correction into the
 * file's first rule with rules_edit put the heading between that rule and the next two, which then read as lessons.
 * Every line under the heading that isn't a list item, one's indented continuation or blank goes back above it, in order,
 * and a second Learned heading joins the first. A file without the heading is as it was.
 */
export function learnedLast(rules: string): string {
  const lines = rules.split("\n")
  if (!lines.some((line) => line.trim() === LEARNED_HEADING)) return rules
  const above: string[] = []
  const learned: string[] = []
  let under = false
  for (const line of lines) {
    if (line.trim() === LEARNED_HEADING) {
      under = true
      continue
    }
    if (/^#{1,6}\s/.test(line)) under = false
    if (!under) above.push(line)
    else if (!line.trim() || /^\s*[-*]\s/.test(line) || (/^\s+\S/.test(line) && learned.length)) learned.push(line)
    else above.push(line)
  }
  const head = above.join("\n").replace(/\n{3,}/g, "\n\n").trim()
  return `${head ? `${head}\n\n` : ""}${LEARNED_HEADING}\n${learned.join("\n").replace(/\n{3,}/g, "\n\n")}`.trimEnd()
}

/** One lesson under RULES.md's Learned heading: its words without the list mark, and the day it starts with, if any. */
interface LearnedItem {
  /** Its place among the Learned items, from 0: what `withLearned` names it by. */
  index: number
  text: string
  /** `YYYY-MM-DD`, when the line starts with one. */
  date?: string
}

/** RULES.md split at its Learned heading: the rules above it, and each list item under it with its continuation lines. */
function learnedSplit(rules: string): { above: string; items: string[] } | undefined {
  const lines = learnedLast(rules).split("\n")
  const at = lines.findIndex((line) => line.trim() === LEARNED_HEADING)
  if (at === -1) return undefined
  const items: string[] = []
  for (const line of lines.slice(at + 1)) {
    if (/^\s*[-*]\s/.test(line)) items.push(line.replace(/^\s*[-*]\s+/, ""))
    else if (line.trim() && items.length) items[items.length - 1] += `\n${line.trim()}`
  }
  return { above: lines.slice(0, at).join("\n").trim(), items }
}

const LEARNED_DATE = /^\**(\d{4}-\d{2}-\d{2})\**\s*(?:[:—–-]\s*)?/

/** The lessons an Apex wrote under "## Learned" in its RULES.md, in order: Settings › Rules & skills lists each on its own. */
export function learnedItems(rules: string): LearnedItem[] {
  return (learnedSplit(rules)?.items ?? []).map((item, index) => {
    const date = LEARNED_DATE.exec(item)?.[1]
    return { index, text: date ? item.replace(LEARNED_DATE, "").trim() : item.trim(), ...(date && { date }) }
  })
}

/** The rules above RULES.md's Learned heading: what Settings › Rules & skills shows as the Apex's own rules. */
export function rulesAboveLearned(rules: string): string {
  return learnedSplit(rules)?.above ?? rules.trim()
}

/**
 * RULES.md with its rules above the Learned heading replaced by `above`, its lessons as they were: Settings › Rules & skills
 * edits the two apart.
 */
export function withRulesAbove(rules: string, above: string): string {
  const split = learnedSplit(rules)
  if (!split) return above.trim()
  return [above.trim(), split.items.length ? `${LEARNED_HEADING}\n${learnedList(split.items)}` : ""].filter(Boolean).join("\n\n")
}

function learnedList(items: readonly string[]): string {
  return items.map((item) => `- ${item.replace(/\n/g, "\n  ")}`).join("\n")
}

/**
 * RULES.md with one Learned item replaced by `text` (its date kept), or taken out when `text` is undefined or empty;
 * the heading goes with its last item. The rules above it are as they were.
 */
export function withLearned(rules: string, index: number, text?: string): string {
  const split = learnedSplit(rules)
  if (!split || index < 0 || index >= split.items.length) return rules
  const items = split.items.flatMap((item, at) => {
    if (at !== index) return [item]
    if (!text?.trim()) return []
    const date = LEARNED_DATE.exec(item)?.[1]
    return [date ? `${date}: ${text.trim()}` : text.trim()]
  })
  return [split.above, items.length ? `${LEARNED_HEADING}\n${learnedList(items)}` : ""].filter(Boolean).join("\n\n")
}

/** One of the person's own layers as `rule-layers.json` keeps it, for Settings › Rules & skills: its words, and when they changed. */
export interface KeptLayer {
  layer: MemoryScope
  /** The project folder, for `you-folder` and `folder`. */
  folder?: string
  text: string
  /** When it was last saved, by a build that keeps it. */
  at?: number
}

/** The two rule files of a Thread that keeps notes (a deliberate Apex, or a Thread that led a Fin), with when each changed. */
export interface KeptNotes {
  thread: string
  name: string
  /** Made an Apex on purpose; a Thread that keeps notes from its first Fin otherwise. */
  deliberate: boolean
  folder?: string
  rules?: string
  rulesAt?: number
  finRules?: string
  finRulesAt?: number
}

/**
 * Everything Mako keeps for agents to remember on this device, as Settings › Rules & skills lists it: the person's layers in
 * every folder, every lesson in every scope, and each notes keeper's rule files. Read off the files the agents' notes
 * are made of (`rule-layers.json`, `apexes/<thread>/`), never a copy.
 */
export interface Remembered {
  layers: KeptLayer[]
  memories: Memory[]
  notes: KeptNotes[]
  /** The title of each Thread a lesson names as its saver (`Memory.by`), where it's still known. */
  titles: Record<string, string>
  /**
   * The folders whose rules and lessons stay on this device while it follows an account: neither a GitHub repository
   * nor a project folder holding some (`contracts/project-identity.ts`), so no other device can tell they're the same folder.
   */
  staying?: string[]
}

/** Each layer's standing line by its name (`RULE_LAYER_LINES`), where it has something to say. */
interface RuleLayerLines {
  "rules:you"?: string
  "rules:you-folder"?: string
  "rules:folder"?: string
  "rules:apex"?: string
  "rules:apex-fins"?: string
}

/** Every standing line a deliberate Apex's reader takes beside the person's: the layers, and what each is to the other. */
export interface ApexStandingLines extends RuleLayerLines {
  "apex-role"?: string
  "apex-system"?: string
  "apex-fin-role"?: string
}

/** The standing line of one layer, or the line saying it went quiet, once its reader read it (`read`). */
export function ruleLayerLines(parts: readonly RulePart[], read: ReadonlySet<string>): RuleLayerLines {
  const lines: RuleLayerLines = {}
  for (const part of parts) {
    const name = RULE_LAYER_LINES[part.layer]
    if (part.text) lines[name] = `Rules · ${part.label} (${part.audience.charAt(0).toLowerCase()}${part.audience.slice(1)}):${part.fit === "cut" ? " [cut to fit]" : ""}\n${part.text}`
    else if (read.has(name)) lines[name] = `Rules · ${part.label}: none now; any it gave you before no longer apply.`
  }
  return lines
}

// ── The plan ──

/** An Apex's plan's sections, in this order: what each item waits on is the section it's in. */
export const PLAN_SECTIONS = ["Now", "Waiting on you", "Blocked", "Decided", "Files", "Revisit"] as const
export type PlanSection = (typeof PLAN_SECTIONS)[number]
/** The plan's file, `PLAN.md` in the Apex's folder, at most this long. */
export const PLAN_CHARS = 24_000
/** What of it the Apex reads at the start of each turn; the rest it reads with `apex plan`. */
const PLAN_TURN_CHARS = 6_000
export const PLAN_FILE = "PLAN.md"

/**
 * A deliberate Apex as its row lists it for every other device (`ListedApex`, link version 31 on): its name, its
 * description's line (and from link version 34 the whole of it, when there's more), when its digest was last read and its plan, cut at a line to what a row carries, and when any of them last changed
 * (`at`), from its profile's times and its plan file's (`planAt`), so a list keeps the newer of two.
 */
export function listedApex(profile: ApexProfile, plan: string | undefined, planAt: number | undefined): ListedApex {
  const at = Math.max(profile.createdAt, profile.seenAt ?? 0, profile.changedAt ?? 0, planAt ?? 0)
  const listed: ListedApex = { name: profile.name.slice(0, APEX_NAME_CHARS), at: Math.max(0, Math.floor(at)) }
  const described = descriptionParts(apexDescription(profile))
  if (described) {
    listed.purpose = described.line.slice(0, APEX_LINE_CHARS)
    if (described.more) listed.description = descriptionText(described).slice(0, APEX_DESCRIPTION_CHARS)
  }
  if (profile.seenAt !== undefined) listed.seenAt = profile.seenAt
  if (plan) {
    if (plan.length <= LISTED_PLAN_CHARS) listed.plan = plan
    else {
      // Cut at the last line that fits: the sections that need the person come first in a plan (`PLAN_SECTIONS`).
      const cut = plan.slice(0, LISTED_PLAN_CHARS)
      const end = cut.lastIndexOf("\n")
      listed.plan = end > 0 ? cut.slice(0, end + 1) : cut
      listed.planCut = true
    }
  }
  return listed
}

interface PlanItem {
  done: boolean
  text: string
  /** A plain bullet, no checkbox: a note (a file, a decision) rather than something to do. */
  note?: true
  /** The Fin it's about, when its text names one as `fin:<name>`. */
  fin?: string
}
export interface Plan {
  title?: string
  intro?: string
  sections: { name: string; items: PlanItem[]; text?: string }[]
}

const ITEM = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/
const BULLET = /^\s*[-*]\s+(.*)$/

/** A plan file read into its sections and items; anything it doesn't know stays as its section's text. */
export function parsePlan(markdown: string): Plan {
  const plan: Plan = { sections: [] }
  let section: Plan["sections"][number] | undefined
  const intro: string[] = []
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      section = { name: heading[1]!, items: [] }
      plan.sections.push(section)
      continue
    }
    const title = /^#\s+(.+?)\s*$/.exec(line)
    if (title && !section && plan.title === undefined) {
      plan.title = title[1]!
      continue
    }
    if (!section) {
      if (line.trim()) intro.push(line)
      continue
    }
    const checked = ITEM.exec(line)
    const bullet = checked ? null : BULLET.exec(line)
    if (checked || bullet) {
      const text = (checked ? checked[2] : bullet![1])!.trim()
      const fin = /\bfin:([\w.-]+)/.exec(text)?.[1]
      section.items.push({ done: checked ? checked[1]!.toLowerCase() === "x" : false, text, ...(bullet && { note: true as const }), ...(fin && { fin }) })
    } else if (line.trim()) section.text = section.text ? `${section.text}\n${line}` : line
  }
  if (intro.length) plan.intro = intro.join("\n")
  return plan
}

/** A plan written back, the six sections first and in order, each even when empty. */
export function planText(plan: Plan): string {
  const known = PLAN_SECTIONS.map((name) => plan.sections.find((section) => section.name === name) ?? { name, items: [] })
  const named: ReadonlySet<string> = new Set(PLAN_SECTIONS)
  const others = plan.sections.filter((section) => !named.has(section.name))
  const out: string[] = []
  if (plan.title) out.push(`# ${plan.title}`, "")
  if (plan.intro) out.push(plan.intro, "")
  for (const section of [...known, ...others]) {
    out.push(`## ${section.name}`, "")
    for (const item of section.items) out.push(item.note && !item.done ? `- ${item.text}` : `- [${item.done ? "x" : " "}] ${item.text}`)
    if (section.text) out.push(section.text)
    if (section.items.length || section.text) out.push("")
  }
  return `${out.join("\n").trimEnd()}\n`
}

/**
 * The plan builds before 2026-12 wrote for a new Apex before it wrote its own: its name, its description's first line, and
 * six empty sections. A new Apex writes its own now; this tells the untouched ones apart, to tidy them away.
 */
export function seedPlan(name: string, line?: string): string {
  return planText({ title: name, ...(line && { intro: line }), sections: [] })
}

/** A plan with nothing in any section yet: what a new Apex starts with, whatever its intro says. */
export function planIsEmpty(markdown: string): boolean {
  return parsePlan(markdown).sections.every((section) => !section.items.length && !section.text)
}

/** An item checked or unchecked, by its section and its place there: the Overview's checkbox. */
export function checkPlanItem(markdown: string, section: string, index: number, done: boolean): string | undefined {
  const plan = parsePlan(markdown)
  const item = plan.sections.find((each) => each.name === section)?.items[index]
  if (!item) return undefined
  item.done = done
  delete item.note
  return planText(plan)
}

/** What the Apex reads of its plan at a turn's start: whole, or its head and where the rest is. */
export function planNote(name: string, markdown: string | undefined): string | undefined {
  const text = markdown?.trim()
  if (!text) return undefined
  const head = `Your plan, ${name}'s ${PLAN_FILE} (yours to keep true with apex plan_write or plan_edit; the person reads and checks it in your Overview):`
  if (text.length <= PLAN_TURN_CHARS) return `${head}\n${text}`
  return `${head}\n${text.slice(0, PLAN_TURN_CHARS)}…\n[${text.length - PLAN_TURN_CHARS} more characters: apex plan]`
}

/**
 * A plan line that asks the person something, rather than a thing for them to do: it ends with a question mark, and
 * may offer its answers in brackets, "Include usage examples? [Yes | No]". Answered, not ticked: the answer goes to the
 * Apex as the person's words (`Apexes.answerPlan`) and the line leaves Needs you.
 */
interface PlanQuestion {
  question: string
  options: string[]
}

export function planQuestion(text: string): PlanQuestion | undefined {
  const offered = /\s*\[([^\]]+)\]\s*$/.exec(text)
  const options = offered ? offered[1]!.split("|").map((option) => option.trim()).filter(Boolean) : []
  const question = (offered ? text.slice(0, offered.index) : text).trim()
  return question.endsWith("?") ? { question, options } : undefined
}

/** A question line once the person answered it: checked, with what they said. */
export function answeredLine(question: string, answer: string): string {
  return `${question} You: ${answer.replace(/\s+/g, " ").trim()}`
}

// ── The digest ──

export const DIGEST_SECTIONS = ["needs", "new", "progress"] as const
type DigestSection = (typeof DIGEST_SECTIONS)[number]
export const DIGEST_HEADINGS = { needs: "Needs you", new: "New", progress: "In progress" } as const satisfies Record<DigestSection, string>
/**
 * What the person sees of the plan's open Waiting on you lines, apart from the Fins that need them: "Needs you"
 * counts Fins everywhere (the rail, the Shiver card, the Overview's line), so a plan's to-dos and questions counted
 * under it made the same words say two numbers on one screen ("11 need you" over "9 need you").
 */
export const PLAN_NEEDS_HEADING = "On your list"

/** A digest's needs, split as every surface shows them: the Fins that need the person, and the plan's lines for them. */
interface NeedsSplit {
  /** The Fins that need the person: what "Needs you" counts. */
  fins: DigestItem[]
  /** The plan's open Waiting on you lines: "On your list". */
  list: DigestItem[]
}

export function needsSplit(needs: readonly DigestItem[]): NeedsSplit {
  return { fins: needs.filter((item) => item.fin), list: needs.filter((item) => !item.fin) }
}

export interface DigestItem {
  /** Stable while the fact stands: the Fin and its ask, its report, or the plan's line. */
  key: string
  /** The Fin it's about, by its Thread, name and title; absent for a line of the Apex's own plan. */
  fin?: { thread: string; name?: string; title: string }
  line: string
  kind: "ask" | "approval" | "decision" | "plan" | "question" | "done" | "failed" | "working" | "queued" | "waiting"
  /** A plan line's section and place in it, to answer or check it where it stands. */
  planAt?: { section: string; index: number }
  /** A plan question's answers, as the Apex offered them. */
  options?: string[]
  /** When it came to stand so, where that's known. */
  at?: number
}
export interface ApexDigest {
  needs: DigestItem[]
  new: DigestItem[]
  progress: DigestItem[]
}

/** A plan line that waits on the person: unchecked, under "Waiting on you" (or "Waiting on <their name>"). */
function waitsOnPerson(section: string): boolean {
  return /^waiting on\b/i.test(section)
}

/** An answer belongs to this exact ask, even if another question on the same Fin has identical words. */
export function digestAskKey(thread: string, open: OpenAsk): string {
  return `ask:${thread}:${open.ask?.id ?? open.question}`
}

/**
 * An Apex's digest, from what Mako already holds of its Fins (their asks, decisions, reports, failures, work) and the
 * lines its plan says wait on the person. Nothing in it is written by hand, so it can't drift from how things stand:
 * an ask answered, a Fin stopped or a plan line checked leaves it at once. New is what finished since the person last
 * read it (`seenAt`).
 */
export function apexDigest(fins: readonly NativeAgent[], plan: string | undefined, seenAt: number | undefined): ApexDigest {
  const digest: ApexDigest = { needs: [], new: [], progress: [] }
  for (const agent of fins) {
    if (!agent.child) continue
    const state = childStateOf(agent)
    const group = childGroup(state)
    const fin = { thread: agent.child.thread, ...(agent.child.name && { name: agent.child.name }), title: agent.title ?? agent.child.name ?? FIN_WORD }
    const at = agent.since ?? agent.settledAt ?? agent.observedAt
    const questions = personQuestions(agent)
    for (const ask of questions) {
      const kind = ask.on === "approval" ? "approval" : ask.done ? "decision" : "ask"
      digest.needs.push({ key: digestAskKey(fin.thread, ask), fin, line: askWords(ask), kind, at })
    }
    if (questions.length) continue
    if (group === "failed" || group === "done") {
      if (seenAt !== undefined && at <= seenAt) continue
      const line = finLine(state) ?? (group === "failed" ? "Failed" : "Done")
      digest.new.push({ key: `${group}:${fin.thread}:${at}`, fin, line, kind: group, at })
      continue
    }
    if (group === "working" || group === "queued" || (group === "idle" && state.kind === "idle" && state.waitingOn?.length)) {
      const kind = group === "working" ? "working" : group === "queued" ? "queued" : "waiting"
      digest.progress.push({ key: `${kind}:${fin.thread}`, fin, line: finLine(state) ?? "At work", kind, at })
    }
  }
  if (plan) {
    for (const section of parsePlan(plan).sections) {
      if (!waitsOnPerson(section.name)) continue
      section.items.forEach((item, index) => {
        if (item.done) return
        const asked = planQuestion(item.text)
        digest.needs.push({
          key: `plan:${section.name}:${item.text}`,
          line: asked?.question ?? item.text,
          kind: asked ? "question" : "plan",
          planAt: { section: section.name, index },
          ...(asked?.options.length && { options: asked.options }),
        })
      })
    }
  }
  digest.new.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return digest
}

/**
 * The Fins a digest's New holds, by Thread: an Overview draws each of them there alone, and leaves them out of its Done
 * and Failed sections until they've been read, so one Fin is never two rows of it.
 */
export function newFins(digest: Pick<ApexDigest, "new">): ReadonlySet<string> {
  return new Set(digest.new.flatMap((item) => (item.fin ? [item.fin.thread] : [])))
}

/** `fins` without those `newFins` holds. */
export function withoutNew<Fin extends { child?: { thread: string } }>(fins: readonly Fin[], fresh: ReadonlySet<string>): readonly Fin[] {
  return fresh.size ? fins.filter((agent) => !agent.child || !fresh.has(agent.child.thread)) : fins
}

/**
 * The Fins an Apex's plan says nothing of, as one line of its turn's note: those at work, and those that ended since
 * its last turn (`since`). A fact it reads, not a refusal: it keeps its plan true by its own judgement.
 */
export function planGaps(fins: readonly NativeAgent[], plan: string, since: number | undefined): string | undefined {
  const text = plan.toLowerCase()
  const said = (name: string) => text.includes(`fin:${name.toLowerCase()}`) || new RegExp(`\\b${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text)
  const gaps: string[] = []
  for (const agent of fins) {
    const name = agent.child?.name
    if (!name || said(name)) continue
    const group = childGroup(childStateOf(agent))
    if (group === "working" || group === "queued" || group === "needs") gaps.push(`fin:${name} (${group === "needs" ? "waiting on an answer" : group})`)
    else if ((group === "done" || group === "failed") && since !== undefined && (agent.settledAt ?? agent.observedAt) > since) gaps.push(`fin:${name} (${group === "done" ? "finished" : "failed"})`)
  }
  if (!gaps.length) return undefined
  const named = gaps.slice(0, 4).join(", ")
  return `Your plan doesn't mention ${named}${gaps.length > 4 ? ` and ${gaps.length - 4} more` : ""}: say where ${gaps.length === 1 ? "it stands" : "they stand"} in it before you end this turn.`
}

/** Whether what needs the person is the same set as before: an Apex speaks to them only when it isn't. */
export function needsChanged(before: readonly string[] | undefined, digest: Pick<ApexDigest, "needs">): boolean {
  const now = new Set(digest.needs.map((item) => item.key))
  const was = new Set(before ?? [])
  return now.size !== was.size || [...now].some((key) => !was.has(key))
}

/**
 * What the Apex hears at a turn's start of its digest: what needs the person now, and whether that changed since its
 * last turn, which is when it says something to them. Otherwise it ends its turn quietly and batches.
 */
export function digestNote(digest: ApexDigest, changed: boolean): string {
  const needs = digest.needs.slice(0, 8).map((item) => `- ${item.fin ? `fin:${item.fin.name ?? item.fin.title}: ` : ""}${item.line}`)
  const more = digest.needs.length > needs.length ? [`- … and ${digest.needs.length - needs.length} more`] : []
  const head = digest.needs.length
    ? `Needs the person now (${changed ? "changed since your last turn" : "unchanged since your last turn"}):`
    : `Nothing needs the person now${changed ? " (that changed since your last turn)" : ""}.`
  const rule = changed
    ? "Tell the person, in a few lines: what needs them, each with what you recommend. Lead with the decision."
    : "Don't message the person about it again: handle what's yours, update your plan, and end your turn with one line, or none."
  return [head, ...needs, ...more, rule].join("\n")
}

/** What heads Mako's note to a deliberate Apex (`Apexes.tellApex`): its words, never the person's. */
export const APEX_NOTE_PREFIX = "[mako · not the person] "

/**
 * Mako's note to an Apex as the person reads it in its transcript: who joined, in a line. "fin:readme (“README
 * overview”) joined your Shiver. …" reads "README overview joined the Shiver".
 */
export function apexNoteLine(text: string): string {
  const body = text.startsWith(APEX_NOTE_PREFIX) ? text.slice(APEX_NOTE_PREFIX.length) : text
  const first = body.split(/(?<=\.)\s/, 1)[0] ?? body
  return first.replace(/fin:[\w.-]+ \(“([^”]+)”\)/g, "$1").replace(/(joined|left) your Shiver\.?$/, `$1 the ${SHIVER_WORD}`).replace(/\.$/, "")
}

// ── Gathering Threads ──

/** Why a Thread can't move into an Apex, each said in Mako's words (`gatherWords`). */
type GatherRefusal =
  | "self"
  | "not-found"
  | "not-top-level"
  | "is-apex"
  | "archived"
  | "other-folder"
  | "in-another-apex"
  | "other-device"
  | "not-open"
  | "access-wider"
  | "unavailable"

export interface GatherRefused {
  thread: string
  title?: string
  refused: GatherRefusal
  why: string
  /**
   * A refusal the person can confirm past: a Thread of another project (`other-folder`), which moved in is read by an
   * Apex and Fins that couldn't read it before, or one whose access is lowered to the Apex's (`access-wider`).
   */
  confirmable?: true
}

/** Whether moving a Thread in changes who reads it: only then is it the person's to confirm (`other-folder`). */
export function gatherNeedsConfirm(stayed: Pick<GatherRefused, "refused" | "confirmable">): boolean {
  return stayed.confirmable === true && stayed.refused === "other-folder"
}

interface GatherFacts {
  title: string
  apex: string
  folder?: string
  apexFolder?: string
  other?: string
  access?: string
  apexAccess?: string
  device?: string
}

export function gatherWords(refused: GatherRefusal, facts: GatherFacts): string {
  const { title, apex } = facts
  switch (refused) {
    case "self":
      return `${apex} can't be one of its own ${FIN_WORD}s.`
    case "not-found":
      return `No Thread called “${title}” is on this device.`
    case "not-top-level":
      return `“${title}” is a ${FIN_WORD} of a ${FIN_WORD}. It moves with the Thread above it.`
    case "is-apex":
      return `“${title}” is an ${APEX_WORD} itself. An ${APEX_WORD} doesn't work for another: message it instead.`
    case "archived":
      return `“${title}” is archived. Restore it first, then move it in.`
    case "other-folder":
      return `“${title}” is in ${facts.folder ?? "another project"}, and ${apex} works in ${facts.apexFolder ?? "another"}. Moved in, ${apex} and its ${FIN_WORD}s can read it; it keeps working in ${facts.folder ?? "its own folder"}.`
    case "in-another-apex":
      return `“${title}” already works for ${facts.other ?? `another ${APEX_WORD}`}. A Thread works for one ${APEX_WORD}: hand it over from there.`
    case "other-device":
      return `“${title}” runs on ${facts.device ?? "another device"}. Move it here first.`
    case "not-open":
      return `“${title}” hasn't run in Mako on this device. Send it a message here first, then move it in.`
    case "access-wider":
      return `“${title}” runs on ${facts.access ?? "wider access"}, more than ${apex}'s ${facts.apexAccess ?? "access"}. Moving it in lowers it to ${facts.apexAccess ?? "that"}.`
    case "unavailable":
      return `Mako couldn't move “${title}” in right now. Try again in a moment.`
  }
}

// ── What the host answers ──

/** An Apex as every window and the phone list it: its profile, where it works, and the conversation that speaks for it. */
export interface ApexEntry extends ApexProfile {
  handle: string
  conversation?: string
  folder?: string
  harness?: string
  /** What it holds and owes, and how deep its queue is, for its rail row (`ApexHealth`); absent while all are 0. */
  health?: ApexHealth
}

/**
 * An Apex's load at a glance, as its rail row counts it (design §33.4): messages from other Apexes waiting for its next
 * turn (`waiting`), asks and handoffs it took and hasn't answered (`owes`), and its Fins waiting for room (`queued`).
 */
export interface ApexHealth {
  waiting: number
  owes: number
  queued: number
}

/** "2 messages wait for it · it owes 1 answer · 3 Fins wait for room": an Apex's health in words, for its row's tip. */
export function healthWords(health: ApexHealth): string[] {
  return [
    health.waiting ? `${health.waiting} ${health.waiting === 1 ? "message" : "messages"} from other Apexes wait for its next turn` : undefined,
    health.owes ? `It owes ${health.owes} ${health.owes === 1 ? "answer" : "answers"}` : undefined,
    health.queued ? `${health.queued} ${health.queued === 1 ? "Fin waits" : "Fins wait"} for room` : undefined,
  ].filter((line): line is string => line !== undefined)
}

export interface ApexRefused {
  refused: "unavailable" | "no-thread" | "not-yours" | "not-top-level" | "is-apex" | "not-apex" | "invalid" | "unknown-apex" | "failed" | "place-unavailable"
  why: string
}

/** A new Apex, from the New Apex form, the palette or an agent's `apex create`. */
export interface ApexCreateInput {
  name: string
  /** What it handles: a first line, then what it covers and doesn't (`descriptionParts`). */
  description?: string
  /** @deprecated A build before descriptions sends its first line alone; `description` wins when both come. */
  purpose?: string
  /** The folder its Thread works in, and so its Fins. */
  cwd: string
  harness: string
  model?: string
  /** The model's options as the picker set them (reasoning, speed), by their ids. */
  options?: Record<string, string | boolean>
  /** At most the caller's; absent, the harness's default (the person) or the caller's (an agent). */
  modeId?: string
  /** A repeat with the same key is the same Apex. */
  clientKey: string
}
export type ApexCreateResult = { thread: string; conversation: string; name: string; deduped?: true } | ApexRefused

export interface ApexChange {
  name?: string
  /** What it handles, whole; null clears it. */
  description?: string | null
  /** @deprecated Its first line alone, from a build before descriptions: replaces the line and keeps the rest. Null clears all. */
  purpose?: string | null
}

export type ApexProfileResult = { apex: ApexEntry } | ApexRefused

/** Threads moved into an Apex, and those that stayed out, each with why. */
export interface ApexGathered {
  moved: { thread: string; title: string; name: string }[]
  stayed: GatherRefused[]
}
export type ApexGatherResult = ApexGathered | ApexRefused

/**
 * Why a Fin can't be taken out of its Apex: it's no Fin (`not-fin`), it runs inside its Apex's own process (`in-process`,
 * a harness's own subagent), or it or its Apex is on another device, whose record it is (`elsewhere`).
 */
type ReleaseRefusal = "not-fin" | "in-process" | "elsewhere" | "unavailable" | "failed"

/** Remove from Apex: the Fin is a Thread of its own again, in the list; its Apex was told. */
export type ApexReleaseResult =
  | { released: { thread: string; title: string; apex: string; name: string } }
  | { refused: ReleaseRefusal; why: string }

/**
 * Threads moved into an Apex, said to it once as Mako's note: who joined (as `apexNoteLine` reads it back), where one
 * of another project works, and what to do with them.
 */
export function joinedNote(moved: readonly { name: string; title: string; folder?: string }[]): string {
  const one = moved.length === 1
  const named = (each: { name: string; title: string }) => `fin:${each.name} (“${each.title}”)`
  const elsewhere = moved.filter((each) => each.folder).map((each) => ` ${named(each)} works in ${each.folder}, another project: its files are there, not in yours.`).join("")
  return `${one ? `${named(moved[0]!)} joined your ${SHIVER_WORD}` : `${moved.length} Threads joined your ${SHIVER_WORD}: ${moved.map(named).join(", ")}`}. The person moved ${one ? "it" : "them"} in with ${one ? "its" : "their"} history, and ${one ? "its turns report" : "their turns report"} to you from now on.${elsewhere} Read ${one ? "it" : "each"} with agents_read and fold ${one ? "it" : "them"} into your plan under Now; reply to the person only if something needs them.`
}

/** A Fin taken out of its Apex, said to that Apex once as Mako's note: it no longer reports there. */
export function releasedNote(fin: { name: string; title: string }): string {
  return `fin:${fin.name} (“${fin.title}”) left your ${SHIVER_WORD}. The person took it out, and it's a Thread of their own again: it no longer reports to you and you can't message it as a ${FIN_WORD}; take it out of your plan.`
}

/** What one reader of an Apex takes of every layer, as its context preview shows it. */
export interface ApexRulesReading {
  as: "apex" | "fin"
  parts: RulePart[]
  budget: number
  /** Each layer's own words, as the person edits them. */
  texts: Partial<Record<RuleLayer, string>>
  folder?: string
  folderName?: string
  memories: Memory[]
  /** The person's rules for each role this reader is (Settings › Models, `ROLE_RULES`), each its own line. */
  roles?: { role: RoleRules; text: string }[]
}

export interface ApexPlanReading {
  text: string
  chars: number
  /** Where the file is, for an agent that reads it whole. */
  path?: string
}

// ── The tools an agent calls ──

export type ApexAction = "create" | "promote" | "demote" | "update" | "list" | "get" | "plan" | "plan_write" | "plan_edit" | "plan_check" | "rules" | "rules_write" | "rules_edit" | "describe" | "gather" | "hand"

export interface ApexActInput {
  action: ApexAction
  /** create, promote, update: its name. */
  name?: string
  /** create, promote, update: what it handles; a first line, then Covers: and Not: lines. */
  description?: string
  /** create: the folder it works in; absent, this Thread's. */
  folder?: string
  /** create: its harness and model; absent, this Thread's. */
  harness?: string
  model?: string
  /** gather: the Threads to move into this Apex, by handle, title or Thread ID. hand: the one Fin to hand over. */
  threads?: string[]
  /** hand: the Apex that takes it, by name, handle or Thread ID. get: which Apex; absent, this one. */
  to?: string
  /** gather, hand: the person agreed to what the last answer named: another project, or less access. */
  confirm?: boolean
  /** plan_write: the whole plan; rules_write: the whole layer. */
  text?: string
  /** plan_edit, rules_edit: the exact text to replace, and what replaces it. */
  old?: string
  new?: string
  /** plan_check: the section, the item's place in it from 0, and whether it's done (default true). */
  section?: string
  item?: number
  done?: boolean
  /** rules_write, rules_edit: apex (yours) or fins (every Fin's). */
  layer?: "apex" | "fins"
  /** describe: why the description should change, in a sentence the person reads beside it. */
  why?: string
  /** The person's own call only: the conversation whose Thread it is. An agent acts on its own. */
  conversation?: string
  clientKey: string
}

export type ApexActResult =
  | { outcome: "created"; apex: { thread: string; name: string; conversation: string }; next: string }
  | { outcome: "promoted" | "updated"; apex: ApexEntry; next: string }
  | { outcome: "demoted"; released: string[]; next: string }
  | { outcome: "listed"; apexes: { handle: string; name: string; description?: string; folder?: string; fins: number; you?: true; proposed?: true }[] }
  | { outcome: "proposed"; description: string; next: string }
  | { outcome: "got"; apex: ApexEntry; digest: ApexDigest; plan?: string }
  | { outcome: "gathered"; moved: ApexGathered["moved"]; stayed: GatherRefused[]; next: string }
  | { outcome: "handed"; thread: string; to: string; next: string }
  | Exclude<ApexPlanResult, ApexRefused>
  | Exclude<ApexRulesResult, ApexRefused>
  | ApexRefused

export interface ApexPlanInput {
  /** read (default), write (the whole file), edit (replace old with new), check (an item, by section and place). */
  action?: "read" | "write" | "edit" | "check"
  text?: string
  old?: string
  new?: string
  section?: string
  item?: number
  done?: boolean
  conversation?: string
  clientKey: string
}
export type ApexPlanResult =
  | { outcome: "read"; plan: string; chars: number }
  | { outcome: "written"; chars: number; next: string }
  | { outcome: "edited"; replacements: number; chars: number }
  | ApexRefused

export interface ApexRulesInput {
  /** read (default): every layer as you and your Fins read them; write: your own or your Fins' whole; edit: swap old for new in one. */
  action?: "read" | "write" | "edit"
  /** write: apex, your own; fins, every Fin of yours reads them. */
  layer?: "apex" | "fins"
  text?: string
  /** edit: the exact text to replace, as the layer reads now, and what replaces it (empty removes it). */
  old?: string
  new?: string
  conversation?: string
  clientKey: string
}
export type ApexRulesResult =
  | { outcome: "read"; apex: RulePart[]; fins: RulePart[] }
  | { outcome: "written"; layer: "apex" | "fins"; chars: number; next: string }
  | { outcome: "edited"; layer: "apex" | "fins"; replacements: number; chars: number }
  | ApexRefused

export interface MemorySaveInput {
  /** you (everywhere), you-folder (you, in this folder) or folder (every Thread in this folder). */
  scope: MemoryScope
  /** A few words it's filed under: a second save of the same topic replaces it and marks it confirmed today. */
  topic: string
  /** The lesson, in a sentence or two, as the person would want it kept. */
  lesson: string
  /** A decision (what was settled) or a lesson (how to work, the default). */
  kind?: MemoryKind
  /** The person's own words it comes from, when they said it. */
  quote?: string
  /** The topic of an older lesson in this scope that this one replaces: that one is no longer read. With `rule`: the rule line it replaces. */
  replaces?: string
  /**
   * The lesson is a rule, a line added to the scope's rule layer instead (`RuleProposals`): `folder` the project's,
   * `you-folder` and `you` the person's. The person approves it on an Inbox card, unless they let agents change rules.
   */
  rule?: boolean
  /**
   * With `rule` and a folder scope: another folder's rules, by its absolute path, where the Threads that show the lesson
   * work (an automation's run reads Threads of the person's projects from a folder of its own). Always a proposal the
   * person approves, whatever their switch says.
   */
  folder?: string
  /**
   * Ids of kept lessons (as `memory_recall` gives them) this lesson merges, dedupes or replaces: a proposal the person
   * approves (`MemoryProposals`), never saved at once. Approved, each is kept, marked replaced by it (`supersededBy`).
   */
  merges?: string[]
  conversation?: string
  clientKey: string
}
/** A lesson kept (`memory_save` without `rule`). */
export type LessonSaveResult = { outcome: "saved"; id: string; replaced?: true; superseded?: string; scope: MemoryScope; next: string } | ApexRefused
export type MemorySaveResult =
  | LessonSaveResult
  | { outcome: "ruled"; scope: ProposedLayer; chars: number; next: string }
  | { outcome: "proposed"; proposal: string; status: "pending"; expiresAt: string; next: string }
  | ApexRefused

/** `memory_recall`: the person's lessons this Thread reads, found by what they're about. */
export interface MemoryRecallInput {
  /** Words of what to find; absent, the last confirmed. */
  query?: string
  /** One scope only. */
  scope?: MemoryScope
  /** How many, 8 by default, 20 at most. */
  limit?: number
  conversation?: string
}

/** One lesson as recall answers it, with where it came from. */
export interface RecalledMemory {
  id: string
  scope: MemoryScope
  topic: string
  lesson: string
  kind?: MemoryKind
  /** The person, in `quote`, or an agent drawing it from the work. */
  saidBy?: "person" | "agent"
  quote?: string
  /** The day it was saved and last confirmed. */
  saved: string
  confirmed: string
  /** The Thread whose agent saved it, by its title. */
  thread?: string
  /** It came with the person's account from another device: it can't be merged here. */
  account?: true
  /** Mako's note carries it every turn already. */
  inNote?: true
}

export type MemoryRecallResult =
  | { outcome: "recalled"; memories: RecalledMemory[]; more?: number; next?: string }
  | ApexRefused

/** What each answer tells an agent to do next. */
export const AFTER_APEX = {
  created: "It's made and waits for work: tell the person its name and that it's in their rail. If they gave it a task, send it with agents_send to apex:<its handle>; otherwise don't message it.",
  promoted: `This Thread is an ${APEX_WORD} now. Write the lasting parts of what it handles into your rules (apex rules_write) and your plan (apex plan_write) before anything else.`,
  updated: "Saved.",
  demoted: "This Thread is a Thread again: its history, branch and Fins it started stay; Threads moved in went back to being their own.",
  gathered: `Read each with agents_read and fold it into your plan under Now.`,
  handed: `It's the other ${APEX_WORD}'s now: take it out of your plan.`,
  proposed: "Proposed: the person sees it beside your description, with Use this and Edit, and decides. It changes nothing until then; carry on with the description you have. Don't propose again unless the work changes again.",
  planWritten: "Saved: you read it at the start of every turn.",
  rulesWritten: "Saved: it's in your note from your next message on.",
  memorySaved: "Saved: every Thread in its scope reads it from its next message on.",
} as const

// ── Between Apexes ──

/** How long an Apex's Overview lists the messages between it and the other Apexes: a week. */
export const BETWEEN_APEXES_MS = 7 * 24 * 60 * 60_000

/**
 * One message between an Apex and another, as its Overview's Between Apexes list shows it: when, which way, with
 * whom, what kind, its first words, and where it stands. `held`: the account keeps it for a device that's off; `owed`:
 * an ask or a handoff that wasn't answered yet; `answered` carries when.
 */
export interface BetweenRow {
  key: string
  at: number
  way: "in" | "out"
  peer: string
  kind: "ask" | "answer" | "handoff" | "fyi"
  text?: string
  task?: string
  state: "held" | "delivered" | "owed" | "answered"
  answeredAt?: number
  /** Who holds one `held`: this device, which couldn't reach the account yet, or the account, for a device that's off since `since` (a cloud machine's: `cloud`). */
  held?: { by: "here" | "account"; cloud?: true; since?: number }
  /** The person sent this message back to the Apex it came from (`Agents.sendBack`). */
  back?: true
  /** The person sent this handoff back to the Apex it came from, at this time. */
  sentBack?: number
  /** The conversation it's in here, which the row opens: the recipient's for one sent, when it's on this device. */
  conversation?: string
}

/** "10:12", or "Yest." and the weekday further back: a Between Apexes row's time. */
export function betweenTime(at: number, now: number): string {
  const day = (time: number) => new Date(time).toDateString()
  if (day(at) === day(now)) return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (day(at) === day(now - 86_400_000)) return "Yest."
  return new Date(at).toLocaleDateString(undefined, { weekday: "short" })
}

/** A row's state in words: "held · its device is off", "answered 09:58", "owed". */
export function betweenStateWords(row: Pick<BetweenRow, "state" | "answeredAt" | "way">, now: number): string {
  if (row.state === "held") return row.way === "out" ? "held · their device is off" : "held"
  if (row.state === "answered") return `answered${row.answeredAt ? ` ${betweenTime(row.answeredAt, now)}` : ""}`
  if (row.state === "owed") return row.way === "in" ? "you owe an answer" : "waiting for an answer"
  return ""
}

/** How far back the Inbox's suggestions look, and on how many days a Thread must have started Fins to be offered as an Apex. */
export const SUGGEST_WINDOW_MS = 14 * 24 * 60 * 60_000
export const SUGGEST_LEAD_DAYS = 2
/** Fins an Apex started in one project before its work reads as an area of its own there (`SplitSuggestion`). */
export const SPLIT_MIN_FINS = 3

/**
 * "Make Release prep an Apex?": a top-level Thread, not an Apex, that started Fins on `SUGGEST_LEAD_DAYS` or more days
 * in the last two weeks. An ongoing area, by how it's used; its card offers Make this an Apex, with a drafted
 * description, and × quiets it for good (`suggestionKey`).
 */
export interface LeadSuggestion {
  key: string
  thread: string
  conversation: string
  title: string
  /** The days it started Fins on in the window. */
  days: number
  /** Its newest Fins' titles, at most three. */
  fins: string[]
}

/**
 * "Billing's Fins work in two projects": an Apex whose Fins in the last two weeks clustered in two or more projects,
 * each with `SPLIT_MIN_FINS` or more. A gentle note: New Apex for one of them, or × for good. Nothing moves on its own.
 */
export interface SplitSuggestion {
  key: string
  apex: string
  name: string
  /** Each project its Fins worked in, most Fins first. */
  areas: { folder: string; name: string; fins: number }[]
}

export interface ApexSuggestions {
  leads: LeadSuggestion[]
  splits: SplitSuggestion[]
}

/** A suggestion's key, which its × keeps quiet for good: one per Thread, one per Apex and project. */
export function suggestionKey(suggestion: { thread: string } | { apex: string; folder: string }): string {
  return "thread" in suggestion ? `lead:${suggestion.thread}` : `split:${suggestion.apex}:${suggestion.folder}`
}

/** "Started Fins on 4 days in the last 2 weeks". */
export function leadWords(suggestion: Pick<LeadSuggestion, "days">): string {
  return `Started ${FIN_WORD}s on ${suggestion.days} days in the last 2 weeks`
}

/** "Its Fins work in web (6) and ios (4)". */
export function splitWords(suggestion: Pick<SplitSuggestion, "areas">): string {
  const areas = suggestion.areas.map((area) => `${area.name} (${area.fins})`)
  return `Its ${FIN_WORD}s work in ${areas.length > 1 ? `${areas.slice(0, -1).join(", ")} and ${areas.at(-1)}` : areas[0]}`
}

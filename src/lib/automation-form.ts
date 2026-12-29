import { OutputSelectionSchema } from "@mako/protocol/run-artifacts"
import { ExternalAddressSchema } from "@mako/protocol/automations-cloud"
import { BriefSchema, type Brief } from "@mako/host/contracts/agents"
import { wallAt } from "@mako/host/contracts/automation-cron"
import {
  AutomationDeliverySchema,
  type AutomationDelivery,
  AutomationGateSchema,
  AutomationLimitsSchema,
  AutomationResultSchema,
  AutomationStartSchema,
  AutomationThreadSchema,
  AutomationToSchema,
  AutomationTriggerSchema,
  type AutomationLimits,
  type AutomationStart,
  type AutomationTrigger,
  type AutomationTriggerKind,
} from "@mako/host/contracts/automations"
import type { JsonValue } from "@mako/host/contracts/json"
import { localWords } from "@mako/protocol/computer-words"
import { z } from "zod"
import {
  accessWords,
  compactNumber,
  nextRuns,
  ordinal,
  overlapWords,
  placeWords,
  presetOf,
  RESULT_WORDS,
  toWords,
  triggerWaits,
  triggerWithCondition,
  lowerFirst,
  WEEKDAY_NAMES,
  whenAwayWords,
  zoneWords,
  localZone,
  whenAhead,
} from "@/lib/automation-words"
import { upperFirst } from "@/lib/format"

/**
 * An automation's definition as a filled-in form: its prompt as prose and lists, each trigger as a sentence in the
 * person's own time, and its settings as labelled fields under a few sections. Read against an earlier definition, each
 * field, paragraph, list item and trigger says whether it changed, and what it was. The read view
 * (`automation-form-view.tsx`) draws this; the editor uses the same section titles and labels (`FORM_SECTIONS`,
 * `FORM_LABELS`) so reading and editing look like one form. A part that doesn't parse is shown as written, never dropped.
 */

export type FormMark = "same" | "changed" | "added" | "removed"

/** One labelled value: `was` is what it said before, for a changed or removed one. */
export interface FormField {
  label: string
  value?: string
  was?: string
  mark: FormMark
  /** A quieter line under the value (what a result means). */
  detail?: string
  /** A command or an address, which keeps its own letters: drawn as inline code. */
  code?: boolean
}

/** A paragraph, list item or trigger, kept, changed, added or removed. */
export interface FormItem {
  text: string
  was?: string
  mark: FormMark
}

type PromptBlockKey = "objective" | "doneWhen" | "boundaries" | "output"

export interface PromptBlock {
  key: PromptBlockKey
  /** Absent for the objective, which leads without a heading. */
  title?: string
  items: FormItem[]
  /** Bulleted (done when, boundaries) or prose (objective, output). */
  list: boolean
  changed: boolean
}

export interface FormTrigger extends FormItem {
  kind: AutomationTriggerKind | "unread"
  /** The same schedule as written, when the sentence says it in the person's own time. */
  note?: string
  /** Why it doesn't fire yet. */
  waits?: string
  /** The parsed trigger on the side shown (after, or before for a removed one). */
  trigger?: AutomationTrigger
}

export const DELIVERY_WORDS = {
  default: "Thread defaults",
  silent: "Silent",
  inbox: "Inbox only",
  desktop: "Inbox and desktop",
} satisfies Record<AutomationDelivery | "default", string>

type FormSectionKey = "start" | "thread" | "limits" | "result"

interface FormSection {
  key: FormSectionKey
  title: string
  fields: FormField[]
  changed: boolean
}

interface AutomationForm {
  name: FormField
  prompt: { blocks: PromptBlock[]; changed: boolean }
  triggers: { items: FormTrigger[]; changed: boolean }
  sections: FormSection[]
  /** The gate, kept under Details: absent on both sides is no gate. */
  gate: { command?: FormItem; fields: FormField[]; changed: boolean } | undefined
  /** Whether anything at all differs (always false when not compared). */
  changed: boolean
}

/** The form's section titles, in the order both the read view and the editor show them. */
export const FORM_SECTIONS = {
  prompt: "What each run does",
  triggers: "When it runs",
  start: "Runs with",
  thread: "Thread",
  limits: "Limits",
  result: "Result",
  details: "Details",
} as const

/** Field labels the read view and the editor share. */
export const FORM_LABELS = {
  name: "Name",
  doneWhen: "Done when",
  boundaries: "Boundaries",
  output: "Output",
  harness: "Harness",
  model: "Model",
  reasoning: "Reasoning",
  rule: "Rule",
  access: "Access",
  place: "Runs on",
  worktree: "Worktree",
  to: "Goes to",
  thread: "Each run",
  overlap: "While a run is going",
  maxRunsPerDay: "Runs a day",
  timeout: "Stops a run after",
  tokenBudget: "Token budget",
  result: "Leaves",
  gate: "Gate command",
  gateTimeout: "Gives up after",
} as const

/** "If this Mac is off", or the device's or nothing for the cloud, which is never off. */
function whenAwayLabel(place: string): string | undefined {
  if (place === "cloud") return undefined
  if (place.startsWith("device:")) return `If ${place.slice("device:".length)} is off`
  return localWords("If this Mac is off")
}

/* ------------------------------------------------------------------ */
/* words                                                                */
/* ------------------------------------------------------------------ */

const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "UTC" })

/** A wall time as this person's clock writes one: "9:30 AM", or "09:30" where that's the custom. */
export function clockWords(hour: number, minute: number): string {
  return CLOCK.format(Date.UTC(2000, 0, 1, hour, minute))
}

/** "4 hours", "1 hour 30 minutes", "45 minutes". */
export function durationWords(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const h = hours ? `${hours} ${hours === 1 ? "hour" : "hours"}` : ""
  const m = rest ? `${rest} ${rest === 1 ? "minute" : "minutes"}` : ""
  return [h, m].filter(Boolean).join(" ") || "0 minutes"
}

/** "60 seconds", "2 minutes", "1 minute 30 seconds". */
export function secondsWords(seconds: number): string {
  if (seconds < 60 || seconds % 60 !== 0) return seconds < 60 ? `${seconds} ${seconds === 1 ? "second" : "seconds"}` : `${durationWords(Math.floor(seconds / 60))} ${seconds % 60} seconds`
  return durationWords(seconds / 60)
}

function dayIndex(wall: { year: number; month: number; day: number }): number {
  return Math.round(Date.UTC(wall.year, wall.month - 1, wall.day) / 86_400_000)
}

/** A trigger's sentence, and the same schedule as written when the sentence says it in the person's own time. */
interface TriggerWords {
  text: string
  note?: string
}

/**
 * A schedule as the person reads it: in their own time when its zone isn't theirs ("Every day at 2:30 AM your time",
 * with "9:30 AM UTC" as its note), as written when it is ("Every day at 9:30 AM"). A day that moves between the zones
 * moves with it ("Every Sunday at 5:00 PM your time"); where no plain sentence says the shift (every weekday, a date of
 * the month), the schedule's own zone leads and the note says the person's time.
 */
export function scheduleWords(cron: string, timezone: string, now = Date.now(), local = localZone()): TriggerWords {
  const preset = presetOf(cron)
  if (preset.kind === "minutes") return { text: `Every ${preset.every} minutes` }
  const next = nextRuns(cron, timezone, 1, now)[0]
  const same = timezone === local
  if (preset.kind === "custom") {
    const text = `On a custom schedule, ${preset.cron.trim()} ${zoneWords(timezone)}`
    return next ? { text, note: `Next ${whenAhead(next, now)}${same ? "" : " your time"}` } : { text }
  }
  if (preset.kind === "sixHours") return { text: `Every 6 hours from ${clockWords(0, preset.minute)}${same ? "" : " " + zoneWords(timezone)}` }
  if (preset.kind === "hourly") {
    const minute = next === undefined || same ? preset.minute : wallAt(next, local).minute
    return { text: minute === 0 ? "Every hour, on the hour" : `Every hour at :${String(minute).padStart(2, "0")}` }
  }
  const written = clockWords(preset.hour, preset.minute)
  if (same || next === undefined) return { text: `${cadence(preset, written)}` }
  const there = wallAt(next, timezone)
  const here = wallAt(next, local)
  const shift = dayIndex(here) - dayIndex(there)
  const mine = clockWords(here.hour, here.minute)
  const asWritten = `${written} ${zoneWords(timezone)}`
  if (shift === 0 && there.hour === here.hour && there.minute === here.minute) return { text: cadence(preset, written) }
  if (preset.kind === "daily") return { text: `Every day at ${mine} your time`, note: asWritten }
  if (preset.kind === "weekly") return { text: `Every ${WEEKDAY_NAMES[(((preset.day + shift) % 7) + 7) % 7]} at ${mine} your time`, note: `${WEEKDAY_NAMES[preset.day]} ${asWritten}` }
  if (shift === 0) return { text: `${cadence(preset, mine)} your time`, note: asWritten }
  return { text: `${cadence(preset, written)} ${zoneWords(timezone)}`, note: `${mine} ${shift < 0 ? "the day before" : "the next day"}, your time` }
}

function cadence(preset: Extract<ReturnType<typeof presetOf>, { hour: number }>, time: string): string {
  switch (preset.kind) {
    case "daily":
      return `Every day at ${time}`
    case "weekdays":
      return `Every weekday at ${time}`
    case "weekly":
      return `Every ${WEEKDAY_NAMES[preset.day]} at ${time}`
    case "monthly":
      return `On the ${ordinal(preset.date)} of every month at ${time}`
  }
}

/** A trigger as the form says it, with its condition; a schedule in the person's own time. */
function triggerFormWords(trigger: AutomationTrigger, now = Date.now(), local = localZone()): TriggerWords {
  if (trigger.kind !== "schedule") return { text: triggerWithCondition(trigger) }
  const words = scheduleWords(trigger.cron, trigger.timezone, now, local)
  return { ...words, text: trigger.runWhen ? `${words.text}, only if ${lowerFirst(trigger.runWhen)}` : words.text }
}

/* ------------------------------------------------------------------ */
/* parts, read                                                          */
/* ------------------------------------------------------------------ */

const TEXT = z.string()

function shown(value: JsonValue | undefined): string | undefined {
  if (value === undefined) return undefined
  const text = TEXT.safeParse(value)
  return text.success ? text.data : JSON.stringify(value)
}

const RecordSchema = z.record(z.string(), z.json())

function partOf(definition: JsonValue | undefined, key: string): JsonValue | undefined {
  const record = RecordSchema.safeParse(definition)
  return record.success ? record.data[key] : undefined
}

/** The objective's paragraphs: blank lines part them, a single line break stays inside one. */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((each) => each.trim())
    .filter(Boolean)
}

function briefOf(value: JsonValue | undefined): Brief | undefined {
  if (value === undefined) return undefined
  const parsed = BriefSchema.safeParse(value)
  if (parsed.success) return parsed.data
  const text = shown(value)
  return text ? { objective: text } : undefined
}

function promptItems(brief: Brief | undefined, key: PromptBlockKey): string[] {
  if (!brief) return []
  switch (key) {
    case "objective":
      return paragraphs(brief.objective)
    case "doneWhen":
      return brief.doneWhen ?? []
    case "boundaries":
      return brief.boundaries ?? []
    case "output":
      return brief.output ? paragraphs(brief.output) : []
  }
}

function startFields(start: AutomationStart, harnessLabel: (id: string) => string): Array<[string, string]> {
  const fields: Array<[string, string]> = [
    [FORM_LABELS.harness, start.harness ? harnessLabel(start.harness) : "Your first harness with room"],
    [FORM_LABELS.model, start.model ?? "The harness's default"],
  ]
  if (start.reasoning) fields.push([FORM_LABELS.reasoning, upperFirst(start.reasoning)])
  if (start.rule) fields.push([FORM_LABELS.rule, `Your rule ${start.rule} for Fins`])
  fields.push([FORM_LABELS.access, accessWords(start.access)], [FORM_LABELS.place, placeWords(start.place)])
  const away = whenAwayLabel(start.place)
  if (away) fields.push([away, whenAwayWords(start)])
  const workspace = start.workspace
  fields.push([
    FORM_LABELS.worktree,
    workspace ? `Its own, on ${workspace.branch ?? "a new branch"}${workspace.base ? ` from ${workspace.base}` : ""}` : "None: it works in the project folder",
  ])
  return fields
}

function limitFields(limits: AutomationLimits): Array<[string, string]> {
  return [
    [FORM_LABELS.overlap, overlapWords(limits.overlap)],
    [FORM_LABELS.maxRunsPerDay, limits.maxRunsPerDay ? (limits.maxRunsPerDay === 1 ? "At most once" : `At most ${limits.maxRunsPerDay}`) : "No limit"],
    [FORM_LABELS.timeout, durationWords(limits.timeoutMin)],
    [FORM_LABELS.tokenBudget, limits.tokenBudget ? `${compactNumber(limits.tokenBudget)} tokens` : "No budget"],
  ]
}

function sectionFields(key: FormSectionKey, definition: JsonValue | undefined, words: FormWords): Array<[string, string, string?]> {
  if (definition === undefined) return []
  switch (key) {
    case "start": {
      const value = partOf(definition, "start")
      if (value === undefined) return []
      const parsed = AutomationStartSchema.safeParse(value)
      return parsed.success ? startFields(parsed.data, words.harnessLabel) : [["Settings", shown(value) ?? ""]]
    }
    case "thread": {
      const fields: Array<[string, string]> = []
      const to = AutomationToSchema.safeParse(partOf(definition, "to"))
      const owner = to.success && to.data !== "new" ? (to.data.startsWith("apex:") ? (words.nameOf?.(to.data.slice(5)) ?? toWords(to.data)) : toWords(to.data)) : undefined
      if (owner) fields.push([FORM_LABELS.to, owner])
      const address = ExternalAddressSchema.safeParse(partOf(definition, "address")).data
      if (address) {
        const scope = { slack: "channel", github: "repository", linear: "team" }[address.service]
        fields.push(["External address", `${address.service} · ${address.installation} · ${scope} ${address.scope}`], ["Allowed senders", address.actors.join(", ")])
        if (address.delegates?.length) fields.push(["Can take over", address.delegates.map(id => words.nameOf?.(id) ?? id).join(", ")])
      }
      const value = partOf(definition, "thread")
      const thread = AutomationThreadSchema.safeParse(value ?? "new")
      const standing = thread.success && thread.data === "standing"
      fields.push([
        FORM_LABELS.thread,
        !thread.success ? (shown(value) ?? "") : to.success && to.data.startsWith("apex:") && owner ? (standing ? `Continues ${owner}'s own Thread` : `Starts a Fin of ${owner}`) : standing ? "Continues one standing Thread" : "Starts a new Thread",
      ])
      return fields
    }
    case "limits": {
      const value = partOf(definition, "limits")
      if (value === undefined) return []
      const parsed = AutomationLimitsSchema.safeParse(value)
      return parsed.success ? limitFields(parsed.data) : [["Limits", shown(value) ?? ""]]
    }
    case "result": {
      const value = partOf(definition, "result")
      if (value === undefined) return []
      const parsed = AutomationResultSchema.safeParse(value)
      const result: [string, string, string?] = parsed.success ? [FORM_LABELS.result, RESULT_WORDS[parsed.data].label, RESULT_WORDS[parsed.data].detail] : [FORM_LABELS.result, shown(value) ?? ""]
      const delivery = AutomationDeliverySchema.safeParse(partOf(definition, "notificationDelivery")).data
      const fields: [string, string, string?][] = [result]
      if (delivery) fields.push(["Notifications", DELIVERY_WORDS[delivery]])
      const outputs = partOf(definition, "outputs")
      if (outputs !== undefined) {
        const files = OutputSelectionSchema.array().safeParse(outputs)
        fields.push(["Private account files", files.success ? files.data.map(row => row.name + " (" + row.file + ")").join(", ") : shown(outputs) ?? ""])
      }
      return fields
    }
  }
}

/* ------------------------------------------------------------------ */
/* compared                                                             */
/* ------------------------------------------------------------------ */

type Mark = "same" | "remove" | "add"

/** Each of `before` and `after` kept, removed or added, by their longest common run. */
function sequenceDiff(before: readonly string[], after: readonly string[]): Array<{ mark: Mark; text: string }> {
  const a = before
  const b = after
  const table: number[][] = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
  const out: Array<{ mark: Mark; text: string }> = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ mark: "same", text: a[i]! })
      i++
      j++
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) out.push({ mark: "remove", text: a[i++]! })
    else out.push({ mark: "add", text: b[j++]! })
  }
  while (i < a.length) out.push({ mark: "remove", text: a[i++]! })
  while (j < b.length) out.push({ mark: "add", text: b[j++]! })
  return out
}

/** Items in their order; a run of removed items followed by added ones pairs up as changed, the new with what it was. */
export function compareItems(before: readonly string[], after: readonly string[]): FormItem[] {
  const diff = sequenceDiff(before, after)
  const items: FormItem[] = []
  for (let index = 0; index < diff.length; ) {
    if (diff[index]!.mark === "same") {
      items.push({ text: diff[index]!.text, mark: "same" })
      index++
      continue
    }
    const removed: string[] = []
    const added: string[] = []
    while (index < diff.length && diff[index]!.mark === "remove") removed.push(diff[index++]!.text)
    while (index < diff.length && diff[index]!.mark === "add") added.push(diff[index++]!.text)
    const pairs = Math.min(removed.length, added.length)
    for (let k = 0; k < pairs; k++) items.push({ text: added[k]!, was: removed[k]!, mark: "changed" })
    for (const text of added.slice(pairs)) items.push({ text, mark: "added" })
    for (const text of removed.slice(pairs)) items.push({ text, mark: "removed" })
  }
  return items
}

function compareFields(before: ReadonlyArray<[string, string, string?]>, after: ReadonlyArray<[string, string, string?]>, compared: boolean): FormField[] {
  if (!compared) return after.map(([label, value, detail]) => ({ label, value, mark: "same" as const, ...(detail && { detail }) }))
  const was = new Map(before.map(([label, value]) => [label, value]))
  const now = new Set(after.map(([label]) => label))
  const fields: FormField[] = after.map(([label, value, detail]) => {
    const old = was.get(label)
    const mark: FormMark = old === undefined ? "added" : old === value ? "same" : "changed"
    return { label, value, mark, ...(mark === "changed" && { was: old }), ...(detail && { detail }) }
  })
  for (const [label, value] of before) if (!now.has(label)) fields.push({ label, was: value, mark: "removed" })
  return fields
}

function triggerList(definition: JsonValue | undefined, now: number, local: string, cloudRegistered: boolean | undefined): FormTrigger[] {
  const value = partOf(definition, "triggers")
  if (value === undefined) return []
  if (!Array.isArray(value)) return [{ text: shown(value) ?? "", mark: "same", kind: "unread" }]
  return value.map((each): FormTrigger => {
    const parsed = AutomationTriggerSchema.safeParse(each)
    if (!parsed.success) return { text: shown(each) ?? "", mark: "same", kind: "unread" }
    const words = triggerFormWords(parsed.data, now, local)
    const waits = triggerWaits(parsed.data, cloudRegistered)
    return { ...words, mark: "same", kind: parsed.data.kind, trigger: parsed.data, ...(waits && { waits }) }
  })
}

/** What a trigger is, for telling kept ones from changed ones: its sentence as written, zone and all. */
function triggerIdentity(item: FormTrigger): string {
  return item.trigger ? triggerWithCondition(item.trigger) : item.text
}

function compareTriggers(before: FormTrigger[], after: FormTrigger[]): FormTrigger[] {
  const kept = new Set(before.map(triggerIdentity).filter((text) => after.some((other) => triggerIdentity(other) === text)))
  const removed = before.filter((each) => !kept.has(triggerIdentity(each)))
  const items: FormTrigger[] = after.map((each) => {
    if (kept.has(triggerIdentity(each))) return each
    // A trigger of the same kind that went away is this one changed (a schedule moved, a repo renamed).
    const at = removed.findIndex((old) => old.kind === each.kind)
    if (at < 0) return { ...each, mark: "added" }
    const [old] = removed.splice(at, 1)
    return { ...each, mark: "changed", was: old!.text }
  })
  return [...items, ...removed.map((each): FormTrigger => ({ ...each, mark: "removed", was: each.text }))]
}

interface FormWords {
  harnessLabel: (id: string) => string
  /** An Apex's name by its handle. */
  nameOf?: (handle: string) => string | undefined
  /** Whether the cloud holds this automation, for what its cloud triggers wait on. */
  cloudRegistered?: boolean
  now?: number
  /** The person's timezone; this Mac's by default. */
  zone?: string
}

/**
 * A definition as a form; with `before`, each part against it. A delete reads `before` alone (pass it as `after`), a
 * create `after` alone.
 */
export function automationForm(after: JsonValue | undefined, before: JsonValue | undefined, words: FormWords): AutomationForm {
  const compared = before !== undefined
  const now = words.now ?? Date.now()
  const local = words.zone ?? localZone()
  const nameNow = shown(partOf(after, "name"))
  const nameWas = shown(partOf(before, "name"))
  const name: FormField = { label: FORM_LABELS.name, ...(nameNow !== undefined && { value: nameNow }), mark: !compared || nameWas === nameNow ? "same" : nameNow === undefined ? "removed" : nameWas === undefined ? "added" : "changed", ...(compared && nameWas !== nameNow && nameWas !== undefined && { was: nameWas }) }

  const briefNow = briefOf(partOf(after, "prompt"))
  const briefWas = compared ? briefOf(partOf(before, "prompt")) : undefined
  const keys: PromptBlockKey[] = ["objective", "doneWhen", "boundaries", "output"]
  const blocks = keys.flatMap((key): PromptBlock[] => {
    const now = promptItems(briefNow, key)
    const was = promptItems(briefWas, key)
    const items = compared ? compareItems(was, now) : now.map((text) => ({ text, mark: "same" as const }))
    if (!items.length) return []
    const title = key === "objective" ? undefined : FORM_LABELS[key]
    return [{ key, ...(title && { title }), items, list: key === "doneWhen" || key === "boundaries", changed: items.some((item) => item.mark !== "same") }]
  })

  const triggersNow = triggerList(after, now, local, words.cloudRegistered)
  const triggerItems = compared ? compareTriggers(triggerList(before, now, local, words.cloudRegistered), triggersNow) : triggersNow

  const sectionKeys: FormSectionKey[] = ["start", "thread", "limits", "result"]
  const sections = sectionKeys.flatMap((key): FormSection[] => {
    const fields = compareFields(compared ? sectionFields(key, before, words) : [], sectionFields(key, after, words), compared)
    return fields.length ? [{ key, title: FORM_SECTIONS[key], fields, changed: fields.some((field) => field.mark !== "same") }] : []
  })

  const gateNow = AutomationGateSchema.safeParse(partOf(after, "gate"))
  const gateWasValue = compared ? partOf(before, "gate") : undefined
  const gateWas = AutomationGateSchema.safeParse(gateWasValue)
  const commandNow = gateNow.success ? gateNow.data.command : shown(partOf(after, "gate"))
  const commandWas = gateWas.success ? gateWas.data.command : shown(gateWasValue)
  const timeoutNow: Array<[string, string]> = gateNow.success ? [[FORM_LABELS.gateTimeout, secondsWords(gateNow.data.timeoutS)]] : []
  const timeoutWas: Array<[string, string]> = gateWas.success ? [[FORM_LABELS.gateTimeout, secondsWords(gateWas.data.timeoutS)]] : []
  const gateFields = compareFields(timeoutWas, timeoutNow, compared)
  const command: FormItem | undefined =
    commandNow !== undefined
      ? { text: commandNow, mark: !compared || commandWas === commandNow ? "same" : commandWas === undefined ? "added" : "changed", ...(compared && commandWas !== undefined && commandWas !== commandNow && { was: commandWas }) }
      : commandWas !== undefined
        ? { text: commandWas, was: commandWas, mark: "removed" }
        : undefined
  const gate = command ? { command, fields: gateFields, changed: command.mark !== "same" || gateFields.some((field) => field.mark !== "same") } : undefined

  const prompt = { blocks, changed: blocks.some((block) => block.changed) }
  const triggers = { items: triggerItems, changed: triggerItems.some((item) => item.mark !== "same") }
  return {
    name,
    prompt,
    triggers,
    sections,
    gate,
    changed: compared && (name.mark !== "same" || prompt.changed || triggers.changed || sections.some((section) => section.changed) || Boolean(gate?.changed)),
  }
}

/**
 * What approving an agent's create does, as its card says before the person decides: it turns on and runs as its
 * triggers say, in the form's own words for them, or it stays off when its agent asked to leave it off (`startOff`).
 */
export function createApprovalWords(after: JsonValue | undefined, startOff: boolean, words: Pick<FormWords, "now" | "zone"> = {}): string {
  if (startOff) return "Stays off when you approve, until you turn it on."
  const triggers = triggerList(after, words.now ?? Date.now(), words.zone ?? localZone(), undefined).filter((item) => item.kind !== "unread" && item.kind !== "unsupported")
  const firing = triggers.filter((item) => item.kind !== "manual")
  const said = (firing.length ? firing : triggers).map((item) => lowerFirst(item.text))
  return `Turns on when you approve: runs ${said.length ? said.join("; ") : "when you press Run now"}.`
}

/** A folded section's one line: its values, joined. */
export function sectionSummary(fields: readonly FormField[]): string {
  return fields
    .filter((field) => field.value !== undefined)
    .map((field) => field.value!)
    .join(", ")
}

/** Whether a part wears the changed bar and tint (`automation-form-view.tsx`). */
export function marked(mark: FormMark): boolean {
  return mark !== "same"
}

/** Runs of more than two unchanged items fold to a line that opens them, so what changed stands together. */
type Shown = { item: FormItem; index: number } | { fold: number; at: number }

export function foldRuns(items: readonly FormItem[], compared: boolean, open: boolean): Shown[] {
  const shown: Shown[] = []
  for (let index = 0; index < items.length; ) {
    let end = index
    while (end < items.length && items[end]!.mark === "same") end++
    if (compared && !open && end - index > 2) {
      shown.push({ fold: end - index, at: index })
      index = end
    } else if (end > index) {
      for (let at = index; at < end; at++) shown.push({ item: items[at]!, index: at })
      index = end
    } else {
      shown.push({ item: items[index]!, index })
      index++
    }
  }
  return shown
}

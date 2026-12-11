import { ControlFault, controlFaultData, controlInput } from "./fault.js"
import {
  RecordingHandle,
  RecordingOptionsSchema,
  RecordingReceiptSchema,
  recordingReceipt,
  type RecordingOptions,
} from "./recording.js"
import {
  ControlSelectorSchema,
  ControlReadScopeSchema,
  inScope,
  isExactName,
  nameMatches,
  NameMatchSchema,
  scopeControlNodes,
  scopeLabel,
  type ControlReadScope,
  type NameMatch,
} from "./scope.js"
import { PRESENT, PresentationSchema, presented } from "./present.js"
import { appsValue, browsersValue, tabsValue, windowsValue } from "./discovery.js"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import {
  ControlOperationSchema,
  operationLabel,
  pointerOperationSchema,
  ControlTargetSchema,
  PageTargetSchema,
  WindowControlTargetSchema,
  type NativeScreenshotOptions,
  type ControlTarget,
  type PageTarget,
} from "./contract.js"
import {
  PageObservationNodeSchema,
  PageNodeSelectorSchema,
  pageNodeLines,
  pageOutlineLine,
  selectPageNodes,
  type PageNodeSelector,
  type PageObservationNode,
  type PageNodeSelection,
} from "../browser/observation.js"
import type {
  CdpCommand,
  CdpCommandArguments,
  CdpCommandResult,
} from "../browser/protocol.js"
import type { JsonObject, JsonValue } from "../json.js"
import { SAY_CHARS, StepSaySchema } from "../program/steps.js"

export type ControlCall = (
  action: string,
  args: JsonObject
) => Promise<JsonValue>
export const ControlObservationSchema = z.object({
  target: ControlTargetSchema,
  observation: z.string(),
  lineage: z.string().min(1).optional(),
  nodes: z.array(PageObservationNodeSchema),
  lines: z.array(z.string()),
  scope: ControlReadScopeSchema.extend({ maxDepth: z.number().int().min(1).max(25).optional() }).optional(),
  coverage: z.object({
    complete: z.boolean(),
    omitted: z.number().nonnegative().nullable(),
    textComplete: z.boolean(),
  }),
  page: z.object({ title: z.string(), url: z.string() }).optional(),
  viewport: z
    .object({
      width: z.number(),
      height: z.number(),
      scrollX: z.number(),
      scrollY: z.number(),
      contentWidth: z.number(),
      contentHeight: z.number(),
      pagesAbove: z.number(),
      pagesBelow: z.number(),
    })
    .nullish(),
  offset: z.number().int().nonnegative().optional(),
  nextOffset: z.number().int().nullish(),
  matched: z.number().int().optional(),
})
export type ControlObservationData = z.infer<typeof ControlObservationSchema>
const selectorSchema = ControlSelectorSchema.extend({
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Zod schema composition API.
  within: ControlReadScopeSchema.shape.within.optional(),
})
const selectorHint =
  'Use {role:"button",name:"Save"}; to scope it, add within:[{role:"form",name:"Profile"}]. A string name is exact; for names with live text use name:{prefix:"Draft"}, {contains:"draft"} or a RegExp (/^Draft/). Copy the role from observe(); to search by text use observe({query}) or select({text}); CSS selectors are not supported.'
const selectionHint =
  'Use {role:"button",name:"Save",max:20}; optional keys: text (substring of role, name, value or visibleText), roles, states, refsOnly, includeAncestors. Selections take strings; for name patterns use locator({role,name:{prefix}|{contains}|/re/}).'
export type ElementSelector = z.infer<typeof selectorSchema>

// Program values may come from another realm: Zod's checks hold across
// realms, and a RegExp is detected by its tag.
const ProgramObjectSchema = z.lazy(() => z.looseObject({}))
const ProgramListSchema = z.lazy(() => z.array(z.unknown()))
const RegExpNameSchema = z
  .custom<RegExp>((value) => Object.prototype.toString.call(value) === "[object RegExp]")
  .transform((pattern) => {
    const flags = pattern.flags.replace(/[gyd]/g, "")
    return flags ? { regex: pattern.source, flags } : { regex: pattern.source }
  })
/** RegExp names become `{regex,flags}` before they cross to the host, where
 * structured cloning would turn them into empty objects. */
export function regexNames<T>(value: T): T {
  const record = ProgramObjectSchema.safeParse(value)
  if (!record.success) return value
  const converted = { ...record.data }
  const name = RegExpNameSchema.safeParse(converted.name)
  if (name.success) converted.name = name.data
  const within = ProgramListSchema.safeParse(converted.within)
  if (within.success) converted.within = within.data.map(regexNames)
  if (ProgramObjectSchema.safeParse(converted.match).success) converted.match = regexNames(converted.match)
  // SAFETY: only name, within and match changed, from RegExp patterns to the
  // {regex,flags} form NameMatchSchema parses; every other field is the caller's.
  return converted as T
}
/** Text a name pattern can search by, or undefined for a regular expression. */
function nameText(name: NameMatch): string | undefined {
  if (isExactName(name)) return name
  if ("prefix" in name) return name.prefix
  if ("contains" in name) return name.contains
  return undefined
}
/** Same-role nodes that share a word with the wanted name, then any of that role. */
function nearNames(nodes: readonly PageObservationNode[], role: string, name: NameMatch) {
  const words = (nameText(name) ?? "").toLocaleLowerCase().split(/\W+/).filter((word) => word.length > 1)
  const sameRole = nodes.filter((node) => node.role === role)
  const sharing = sameRole.filter((node) => words.some((word) => (node.name ?? "").toLocaleLowerCase().includes(word)))
  return [...new Set([...sharing, ...sameRole])].slice(0, 6).map((node) => ({ ref: node.ref, name: node.name?.slice(0, 120) }))
}

/** The CSS and text selector spellings callers reach for instead of `{role,name}`. */
const textSelectorSchema = z.lazy(() => z.union([
  z.string(),
  z.object({ css: z.string() }).transform((input) => input.css),
  z.object({ selector: z.string() }).transform((input) => input.selector),
]))

/** Quotes a CSS or text selector back to the caller: the stock example alone
 * does not show that accessible names can differ from visible labels. */
export function controlSelector(value: JsonValue | ElementSelector): ElementSelector {
  const text = textSelectorSchema.safeParse(value).data
  if (text === undefined)
    return controlInput(selectorSchema.safeParse(regexNames(value)), "selector", selectorHint)
  const quoted = /["'](.{1,60}?)["']/.exec(text)?.[1] ?? /^text=(.{1,60})$/.exec(text)?.[1]
  throw new ControlFault(
    "invalid-request",
    `${JSON.stringify(text.slice(0, 80))} is a CSS or text selector; selectors are {role,name,within?} copied from an observation. Observe with ${quoted ? `{query:${JSON.stringify(quoted)},interactive:true}` : "{interactive:true}"} and copy the matching node's role and exact name. A node's visibleText is its label when that differs from its name, and names match the name, not the label. Nothing was dispatched.`,
    "not-dispatched"
  )
}
/** Without a name, a role alone says one exists (or, with `absent`, none does); a value or states need exactly one. */
const expectationSchema = selectorSchema
  .extend({
    name: NameMatchSchema.optional(),
    value: z.string().optional(),
    states: z
      .preprocess(
        (states) => Array.isArray(states) ? Object.fromEntries(states.map((state) => [state, true])) : states,
        z.record(
          z.string(),
          z.union([z.string(), z.number(), z.boolean(), z.null()])
        )
      )
      .optional(),
    absent: z.boolean().default(false),
  })
  .strict()
  .refine(
    (x) => !x.absent || (x.value === undefined && x.states === undefined),
    "Absence cannot have a value or states"
  )
export type ElementExpectation = z.input<typeof expectationSchema>
/** What a tab can wait for without naming an element. */
const pageConditionSchema = z.lazy(() => z
  .object({
    text: z.string().optional(),
    selector: z.string().optional(),
    url: z.string().optional(),
    title: z.string().optional(),
    hidden: z.boolean().optional(),
    networkIdle: z.boolean().optional(),
  })
  .strict()
  .refine((condition) => [condition.text, condition.selector, condition.url, condition.title, condition.networkIdle].some((value) => value !== undefined && value !== false)))
export type PageCondition = z.input<typeof pageConditionSchema>
export type PageWaitResult = { satisfied: boolean; elapsedMs: number }

export interface ControlExpectationResult {
  status: "matched"
  target: ControlTarget
  observation: string
  expectation: z.output<typeof expectationSchema>
  evidence: PageObservationNode | null
  coverage: ControlObservationData["coverage"]
}

export interface ControlSelection extends PageNodeSelection {
  target: ControlTarget
  observation: string
  lines: string[]
  coverage: ControlObservationData["coverage"]
  toJSON(): Omit<ControlSelection, "nodes" | "toJSON">
}

const spaced = (text: string) => text.replace(/\s+/g, " ").trim().toLocaleLowerCase()

/** Explains a miss where the requested name is only what the control shows or
 * part of its name; string names stay exact, so the fix is to use the listed
 * accessible name. */
function visibleTextHint(nodes: readonly PageObservationNode[], role: string, name: NameMatch) {
  if (!isExactName(name) || !spaced(name)) return ""
  const wanted = spaced(name)
  const shown = nodes
    .filter(
      (node) =>
        node.role === role &&
        ((node.visibleText !== undefined && spaced(node.visibleText) === wanted) || spaced(node.name ?? "").includes(wanted))
    )
    .slice(0, 3)
  if (!shown.length) return ""
  const named = shown.map((node) => `${role} ${JSON.stringify(node.name ?? "")}${node.ref ? ` (${node.ref})` : ""}`).join(", ")
  const relation = shown.some((node) => node.visibleText !== undefined && spaced(node.visibleText) === wanted)
    ? "the visible text"
    : "part of the name"
  return `${JSON.stringify(name)} is ${relation} of ${named}. A string name matches the accessible name exactly, so use locator({role:${JSON.stringify(role)},name:${JSON.stringify(shown[0]!.name ?? "")}}) or name:{contains:${JSON.stringify(name)}}; nothing was dispatched.`
}

const inspectionSchema = z.lazy(() => z.looseObject({
  tag: z.string(),
  text: z.string(),
  textLength: z.number().optional(),
  attributes: z.record(z.string(), z.string()),
  box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  visible: z.boolean(),
  inViewport: z.boolean(),
  styles: z.record(z.string(), z.string()).optional(),
  value: z.string().optional(),
  checked: z.boolean().optional(),
  disabled: z.boolean().optional(),
}))

/** What was asked for first: the element, its place, then requested styles.
 * Attributes print when requested or when no styles were; the default set
 * repeats inline styles. */
function inspectionText(
  inspection: z.infer<typeof inspectionSchema>,
  options: { attributes?: string[]; styles?: string[] }
): string {
  const { box } = inspection
  const facts = [
    `${Math.round(box.width)}×${Math.round(box.height)} at ${Math.round(box.x)},${Math.round(box.y)}`,
    inspection.visible ? (inspection.inViewport ? "visible" : "visible, off-screen") : "hidden",
    ...(inspection.value !== undefined ? [`value=${JSON.stringify(inspection.value)}`] : []),
    ...(inspection.checked !== undefined ? [inspection.checked ? "checked" : "unchecked"] : []),
    ...(inspection.disabled ? ["disabled"] : []),
    ...(inspection.textLength ? [`text is ${inspection.textLength} chars; .text holds the first 2000`] : []),
  ]
  const lines = [`${inspection.tag} ${JSON.stringify(inspection.text)} · ${facts.join(" · ")}`]
  const styles = Object.entries(inspection.styles ?? {})
  if (styles.length) lines.push(`styles ${styles.map(([name, value]) => `${name}: ${value}`).join("; ")}`)
  const attributes = Object.entries(inspection.attributes)
  if (attributes.length && (options.attributes || !options.styles?.length))
    lines.push(`attributes ${attributes.map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(" ")}`)
  return lines.join("\n")
}

/** The header an agent reads above an observation's rows: where the page is,
 * how much of it the rows cover and how to read the rest. */
function observationHeader(data: ControlObservationData, returned: number): string[] {
  const head: string[] = []
  const viewport = data.viewport
  const place = viewport
    ? ` · ${viewport.width}×${viewport.height} at y=${Math.round(viewport.scrollY)} of ${Math.round(viewport.contentHeight)}${viewport.pagesBelow ? `, ${viewport.pagesBelow} pages below` : ""}`
    : ""
  if (data.page) {
    // A data: or signed URL can run to thousands of characters on every read;
    // the value keeps it whole.
    const { url } = data.page
    const shown = url.length > 200 ? `${url.slice(0, 160)}… (${url.length} chars in .page.url)` : url
    head.push(`page ${JSON.stringify(data.page.title)} ${shown}${place}`)
  }
  const within = data.scope?.within ?? []
  if (within.length || data.scope?.match)
    head.push(`scope ${[...within.map(scopeLabel), ...(data.scope?.match ? [`match ${scopeLabel(data.scope.match)}`] : [])].join(" › ")}`)
  const first = (data.offset ?? 0) + 1
  const rows = `rows ${first}–${first + returned - 1} of ${data.matched ?? "more"}`
  if (data.nextOffset != null)
    head.push(`${rows}; observe({offset:${data.nextOffset}}) reads on, or narrow with within, match or query`)
  else if (data.offset) head.push(`${rows}, the last`)
  else if (!data.coverage.complete && data.coverage.omitted)
    head.push(`${data.coverage.omitted} more elements not shown; narrow with within, match or maxDepth`)
  else if (!data.coverage.complete) head.push("filtered read: absence here proves nothing")
  if (!data.coverage.textComplete) head.push("some long text is shortened; inspect(ref) reads it whole")
  if (!returned) head.push("no elements")
  return head
}

/** Structured evidence stays local; returning an observation emits its compact view once. */
export class ControlObservation {
  readonly data: ControlObservationData
  constructor(value: JsonValue | ControlObservationData) {
    this.data = ControlObservationSchema.parse(value)
  }
  get page() {
    return this.data.page
  }
  get viewport() {
    return this.data.viewport ?? undefined
  }
  get nextOffset() {
    return this.data.nextOffset ?? undefined
  }
  [PRESENT]() {
    return [...observationHeader(this.data, this.nodes.length), ...this.lines].join("\n")
  }
  get target() {
    return this.data.target
  }
  get observation() {
    return this.data.observation
  }
  get nodes(): PageObservationNode[] {
    return this.data.nodes
  }
  get lines() {
    return this.data.lines
  }
  get coverage() {
    return this.data.coverage
  }
  get(selector: ElementSelector): PageObservationNode {
    const { role, name, within } = controlSelector(selector)
    const matches = scopeControlNodes(this.nodes, {
      within,
      match: { role, name },
    })
    const shown = matches.length ? "" : visibleTextHint(this.nodes, role, name)
    if (matches.length !== 1)
      throw new ControlFault(
        matches.length ? "target-ambiguous" : "target-not-found",
        `Expected one observed ${role} ${JSON.stringify(name)}, found ${matches.length}. ${
          shown ||
          (matches.length
            ? `Matches: ${JSON.stringify(matches.slice(0, 5).map((node) => ({ ref: node.ref, name: node.name?.slice(0, 120), depth: node.depth })))}. Scope it with within:[{role,name}] or use a ref; nothing was dispatched.`
            : `Observed ${role} names: ${JSON.stringify(nearNames(this.nodes, role, name))}. Copy one, or match live text with name:{prefix}, {contains} or a RegExp; nothing was dispatched.`)
        }`,
        "not-dispatched"
      )
    return matches[0]!
  }
  select(selector: PageNodeSelector): ControlSelection {
    const selection = selectPageNodes(
      { nodes: this.nodes },
      controlInput(
        PageNodeSelectorSchema.safeParse(selector),
        "selection",
        selectionHint
      )
    )
    const { nodes, ...counts } = selection
    const compact = {
      ...counts,
      target: this.target,
      observation: this.observation,
      lines: pageNodeLines(nodes),
      coverage: this.coverage,
    }
    return presented(
      { ...compact, nodes, toJSON: () => compact },
      () =>
        [
          `selected ${counts.returned - counts.context} of ${counts.matched}${counts.context ? `, with ${counts.context} ancestors for context` : ""}${counts.omitted ? `; ${counts.omitted} more match, raise max` : ""}`,
          ...compact.lines,
        ].join("\n")
    )
  }
  diff(previous: ControlObservation) {
    if (JSON.stringify(previous.target) !== JSON.stringify(this.target))
      throw new Error("Cannot diff different targets")
    const full = (reason: string) => ({
      kind: "full" as const,
      reason,
      ...this.toJSON(),
    })
    const scope = (view: ControlObservation) =>
      ControlReadScopeSchema.parse(view.data.scope ?? {})
    if (JSON.stringify(scope(previous)) !== JSON.stringify(scope(this)))
      return full("scope-changed")
    if (!this.data.lineage || !previous.data.lineage)
      return full("lineage-unavailable")
    if (this.data.lineage !== previous.data.lineage)
      return full("lineage-changed")
    if (
      !this.coverage.complete ||
      !previous.coverage.complete ||
      !this.coverage.textComplete ||
      !previous.coverage.textComplete
    )
      return full("incomplete-observation")
    // Compare structured values and ancestry, not the display's shortened text.
    // Order changes require a full view: a multiset cannot describe reordering.
    const key = (node: ControlObservationData["nodes"][number]) =>
      JSON.stringify(
        Object.entries(node)
          .filter(([name]) => name !== "ref")
          .sort(([a], [b]) => a.localeCompare(b))
      )
    const current = this.nodes.map(key)
    const before = previous.nodes.map(key)
    const subtract = (left: string[], right: string[]) => {
      const counts = new Map<string, number>()
      for (const item of right) counts.set(item, (counts.get(item) ?? 0) + 1)
      return left.flatMap((item, index) => {
        const count = counts.get(item) ?? 0
        if (!count) return [index]
        counts.set(item, count - 1)
        return []
      })
    }
    const added = subtract(current, before)
    const removed = subtract(before, current)
    if (
      !added.length &&
      !removed.length &&
      JSON.stringify(current) !== JSON.stringify(before)
    )
      return full("order-changed")
    const result = {
      kind: "delta" as const,
      target: this.target,
      observation: this.observation,
      lineage: this.data.lineage,
      scope: this.data.scope,
      coverage: this.coverage,
      added: pageNodeLines(added.map((index) => this.nodes[index]!)),
      removed: pageNodeLines(
        removed.map((index) => {
          const node = { ...previous.nodes[index]! }
          delete node.ref
          return node
        })
      ),
    }
    if (
      added.length + removed.length > 120 ||
      JSON.stringify(result).length > 16_000
    )
      return full("change-budget-exceeded")
    return result
  }
  toJSON() {
    return {
      page: this.data.page,
      lines: this.lines,
      coverage: this.coverage,
      nextOffset: this.data.nextOffset ?? undefined,
    }
  }
}

/** Quiet notifications are timing information, not action verification. */
export const NativeSettlingSchema = z.lazy(() => z
  .object({
    status: z.enum(["events_quiet", "deadline", "unavailable"]),
    scope: z.literal("process_notifications"),
    elapsed_ms: z.number().int().nonnegative(),
    events: z.number().int().nonnegative(),
    subscriptions: z.number().int().nonnegative(),
  })
  .strict())
export type NativeSettling = z.infer<typeof NativeSettlingSchema>

/** A bounded native observation, not a guarantee of continuous focus isolation. */
export const NativeFocusChangeSchema = z.lazy(() => z
  .object({
    previous_pid: z.number().int().positive(),
    current_pid: z.number().int().positive().nullable(),
    restoration_attempted: z.boolean(),
    input_activity_observed: z.boolean(),
  })
  .strict())
export type NativeFocusChange = z.infer<typeof NativeFocusChangeSchema>

export const ExecutionReceiptSchema = z.lazy(() => z.object({
  status: z.literal("dispatched"),
  actionId: z.string(),
  route: z.string(),
  delivery: z.enum(["background", "foreground", "none"]),
  verification: z.literal("not-requested"),
  settling: NativeSettlingSchema.optional(),
  focus_change: NativeFocusChangeSchema.optional(),
  guard: z.record(z.string(), z.json()),
  result: z.json().optional(),
}))
export type ExecutionReceipt = z.infer<typeof ExecutionReceiptSchema>

/** What was sent and how; the rest of the receipt prints only when unusual. */
function receiptText(operation: z.input<typeof ControlOperationSchema>, receipt: ExecutionReceipt): string {
  const parts = [`dispatched ${operationLabel(operation)} · ${receipt.route} · ${receipt.delivery}`]
  if (JSON.stringify(receipt.guard) !== '{"status":"settled"}') parts.push(`guard ${JSON.stringify(receipt.guard)}`)
  if (receipt.settling) parts.push(`settling ${receipt.settling.status} after ${receipt.settling.elapsed_ms} ms`)
  if (receipt.focus_change)
    parts.push(`focus moved from pid ${receipt.focus_change.previous_pid} to ${receipt.focus_change.current_pid ?? "none"}${receipt.focus_change.restoration_attempted ? ", restore attempted" : ""}`)
  if (receipt.result !== undefined && receipt.result !== null) parts.push(`result ${JSON.stringify(receipt.result)}`)
  return parts.join(" · ")
}

const ShotSchema = z.looseObject({
  view: z.string(),
  mimeType: z.string(),
  data: z.string(),
  coordinates: z
    .looseObject({
      units: z.string().optional(),
      imageWidth: z.number().optional(),
      imageHeight: z.number().optional(),
      imageScaleX: z.number().optional(),
      imageScaleY: z.number().optional(),
      pageX: z.number().optional(),
      pageY: z.number().optional(),
      viewportPageX: z.number().optional(),
      viewportPageY: z.number().optional(),
    })
    .optional(),
})
/** A screenshot prints as its geometry and view token, never its pixels. */
function screenshotValue(value: JsonValue) {
  const shot = ShotSchema.safeParse(value)
  if (!shot.success || !(value instanceof Object)) return value
  return presented(value, () => {
    const { coordinates: c, mimeType, view, data } = shot.data
    const size = c?.imageWidth && c.imageHeight ? `${c.imageWidth}×${c.imageHeight} ` : ""
    const offsetX = (c?.pageX ?? 0) - (c?.viewportPageX ?? 0)
    const offsetY = (c?.pageY ?? 0) - (c?.viewportPageY ?? 0)
    const mapping =
      c && ((c.imageScaleX ?? 1) !== 1 || (c.imageScaleY ?? 1) !== 1 || offsetX || offsetY)
        ? `click x = imageX/${c.imageScaleX ?? 1}${offsetX ? ` + ${offsetX}` : ""}, y = imageY/${c.imageScaleY ?? 1}${offsetY ? ` + ${offsetY}` : ""}`
        : "image pixels are click coordinates"
    return `screenshot ${mimeType} ${size}(${Math.round((data.length * 3) / 4 / 1024)} KB) view ${view} · ${mapping} with {x,y,view:shot.view} · emitImage(shot) shows it`
  })
}
const AppshotValueSchema = ShotSchema.extend({
  kind: z.literal("appshot"),
  text: z.string(),
  elements: z.number(),
  truncated: z.boolean(),
})
/** An Appshot prints as its outline, then its picture's size and view token, never its pixels. */
function appshotValue(value: JsonValue) {
  const shot = AppshotValueSchema.safeParse(value)
  if (!shot.success || !(value instanceof Object)) return value
  return presented(value, () => {
    const { coordinates: c, mimeType, view, data, text } = shot.data
    const size = c?.imageWidth && c.imageHeight ? `${c.imageWidth}×${c.imageHeight} ` : ""
    return `${text}\n\nimage ${mimeType} ${size}(${Math.round((data.length * 3) / 4 / 1024)} KB) view ${view} · emitImage(shot) shows it · its boxes and {x,y,view:shot.view} are image pixels`
  })
}
export type ObserveOptions = ControlReadScope & {
  query?: string
  interactive?: boolean
  max?: number
}
export type NativeObserveOptions = ObserveOptions & { maxDepth?: number }
const pointSchema = z.lazy(() => z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    view: z.string().min(1),
  })
  .strict())
const clickOptionsSchema = pointerOperationSchema.omit({ kind: true, at: true })
const SaySchema = StepSaySchema.optional()
/**
 * What an action says it does, in a few words the person reads: over their live view of the tab or app while it runs,
 * and as that action's line in the transcript ("Open the billing page"). Never required.
 */
export type Said = { say?: string }
/** An action's caption as its call carries it, checked: the program's runtime takes it off before the call goes on. */
function sayOf(said: Said | undefined): Said {
  const say = controlInput(SaySchema.safeParse(said?.say), "say", `Use a few words the person reads, at most ${SAY_CHARS} characters: {say:"Open the billing page"}.`)
  return say ? { say } : {}
}
export type Point = z.infer<typeof pointSchema>
const CHORD_MODIFIERS = new Set(["cmd", "meta", "ctrl", "control", "alt", "option", "shift"])
/** "Shift+Tab", "Meta+," or "Control+Shift+K": modifiers, then the one key they hold. */
export function keyChord(key: string): { key: string; modifiers: string[] } {
  const modifiers: string[] = []
  let start = 0
  // Each `Letters+` before a non-empty rest, scanned once: a pattern with nested repeats backtracks on long input.
  for (let plus = key.indexOf("+"); plus > start && plus < key.length - 1 && /^[A-Za-z]+$/.test(key.slice(start, plus)); plus = key.indexOf("+", start)) {
    modifiers.push(key.slice(start, plus))
    start = plus + 1
  }
  return modifiers.length && modifiers.every((name) => CHORD_MODIFIERS.has(name.toLowerCase()))
    ? { key: key.slice(start), modifiers }
    : { key, modifiers: [] }
}
const StringSchema = z.string()
const RefAtSchema = z.lazy(() => z.object({ ref: z.string() }))
function pointerAt(at: string | Point) {
  const ref = StringSchema.safeParse(at)
  return ref.success
    ? { ref: ref.data }
    : controlInput(
        pointSchema.safeParse(at),
        "point",
        "Use an observed ref string or {x:100,y:80,view:shot.view} from this tab’s latest screenshot."
      )
}

/** Where a step acts: an element found fresh by role and name, or, for a pointer, a point from a screenshot. */
const stepElementSchema = z.lazy(() => selectorSchema)
const stepPointSchema = z.lazy(() => z.union([pointSchema, selectorSchema]))
const stepCommon = {
  /** The change this step should make, checked like expect() before the next step runs. */
  expect: z.json().optional(),
  /** How long to wait for that change; default 5000. */
  timeoutMs: z.number().int().min(0).max(55_000).optional(),
  /** Whether the step can delete, send, buy or close something; judged from its name or key when left out. */
  destructive: z.boolean().optional(),
  say: SaySchema,
}
const BatchStepSchema = z.lazy(() => z.discriminatedUnion("do", [
  z.object({ do: z.literal("click"), at: stepPointSchema, button: z.enum(["left", "right", "middle"]).optional(), count: z.number().int().min(1).max(3).optional(), ...stepCommon }).strict(),
  z.object({ do: z.literal("setValue"), at: stepElementSchema, text: z.string(), ...stepCommon }).strict(),
  z.object({ do: z.literal("pressKey"), key: z.string().min(1), at: stepElementSchema.optional(), modifiers: z.array(z.string()).optional(), ...stepCommon }).strict(),
  z.object({ do: z.literal("scroll"), at: stepPointSchema.optional(), deltaX: z.number().finite().optional(), deltaY: z.number().finite().optional(), ...stepCommon }).strict(),
  z.object({ do: z.literal("selectOption"), at: stepElementSchema, option: z.union([z.object({ value: z.string() }).strict(), z.object({ label: z.string() }).strict()]), ...stepCommon }).strict(),
]))
export type BatchStep = z.input<typeof BatchStepSchema>
type CheckedStep = z.output<typeof BatchStepSchema>
const BatchOptionsSchema = z.lazy(() => z.object({ allowDestructive: z.boolean().optional() }).strict())
const BatchStepsSchema = z.lazy(() => z.array(BatchStepSchema).min(1).max(40))
const NamePatternSchema = z.lazy(() => z.object({ regex: z.string() }))
const stepsHint =
  'Use steps([{do:"click",at:{role:"button",name:"New"},expect:{role:"dialog"}}, {do:"setValue",at:{role:"textbox",name:"Title"},text:"Q3"}, {do:"pressKey",key:"Enter"}]). do is click, setValue, pressKey, scroll or selectOption; at is {role,name,within?} (or {x,y,view} for click and scroll); expect, timeoutMs, destructive and say are optional on each.'
/** Words on a control whose press can't be taken back: it deletes, sends, pays, publishes or closes. */
const DESTRUCTIVE_WORDS =
  /\b(?:delete|remove|discard|erase|trash|destroy|wipe|empty|send|submit|post|publish|share|pay|purchase|buy|order|checkout|transfer|confirm|approve|merge|deploy|quit|close|sign out|log out|logout|uninstall|revoke|reset|overwrite|replace|unsubscribe)\b/i
/** Chords that close, quit, send or delete in most apps, held with a command modifier. */
const DESTRUCTIVE_CHORD_KEYS = new Set(["q", "w", "backspace", "delete", "enter", "return"])
const COMMAND_MODIFIERS = new Set(["cmd", "meta", "command", "ctrl", "control"])
const PRESSING_KEYS = new Set(["enter", "return", " ", "space"])

/** What a step does, in a few words: click button "Save". */
function stepLabel(step: CheckedStep): string {
  const element = (at: ElementSelector | Point | undefined) =>
    !at ? "" : "role" in at ? ` ${at.role} ${JSON.stringify(nameText(at.name) ?? at.name)}` : ` at ${Math.round(at.x)},${Math.round(at.y)}`
  switch (step.do) {
    case "click": return `click${element(step.at)}`
    case "setValue": return `setValue${element(step.at)}`
    case "pressKey": return `pressKey ${[...(step.modifiers ?? []), step.key].join("+")}${step.at ? ` on${element(step.at)}` : ""}`
    case "scroll": return `scroll${element(step.at)}`
    case "selectOption": return `selectOption${element(step.at)}`
  }
}

/**
 * Whether a step can't be taken back, judged before anything runs: a press
 * on a control named for deleting, sending, paying or closing, or a command
 * chord that quits, closes, sends or deletes. A point says nothing about
 * what it presses, so a click there must say `destructive` itself.
 */
function stepDestructive(step: CheckedStep, index: number): boolean {
  if (step.destructive !== undefined) return step.destructive
  const named = (at: ElementSelector) => {
    const pattern = NamePatternSchema.safeParse(at.name)
    return DESTRUCTIVE_WORDS.test(nameText(at.name) ?? (pattern.success ? pattern.data.regex : ""))
  }
  if (step.do === "click") {
    if (!("role" in step.at))
      throw new ControlFault(
        "invalid-request",
        `Step ${index + 1} clicks a point, and a point doesn't say what it presses. Add destructive:false when it can't delete, send, buy or close anything, or destructive:true (with allowDestructive) when it can. Nothing was sent.`,
        "not-dispatched"
      )
    return named(step.at)
  }
  if (step.do === "pressKey") {
    const chord = keyChord(step.key)
    const modifiers = [...(step.modifiers ?? []), ...chord.modifiers].map((name) => name.toLowerCase())
    const key = chord.key.toLowerCase()
    if (modifiers.some((name) => COMMAND_MODIFIERS.has(name)) && DESTRUCTIVE_CHORD_KEYS.has(key)) return true
    return step.at !== undefined && PRESSING_KEYS.has(key) && named(step.at)
  }
  return false
}

export interface BatchStepReport {
  step: number
  did: string
  receipt: ExecutionReceipt
  /** The expected change, as matched; absent when the step expected none. */
  saw?: string
}
export interface BatchReport {
  status: "completed"
  steps: BatchStepReport[]
}

export class ControlHandle {
  readonly target: ControlTarget
  constructor(
    protected readonly call: ControlCall,
    target: ControlTarget
  ) {
    this.target = Object.freeze(
      controlInput(
        ControlTargetSchema.safeParse(target),
        "target",
        "Use an exact target returned by discovery/open/claim; do not guess a lease or window ID."
      )
    )
  }
  locator(selector: ElementSelector) {
    return new ControlLocator(
      this,
      controlSelector(selector)
    )
  }
  async observe(options: ObserveOptions = {}) {
    return new ControlObservation(
      await this.call("observe", { ...regexNames(options), target: this.target })
    )
  }
  async record(options: RecordingOptions = {}) {
    controlInput(
      RecordingOptionsSchema.safeParse(options),
      "recording options",
      "Use {directory?,name?,cursor?,keys?,zoom?,idle?:'trim'|'keep',fps?,maxSide?,maxDurationMs?}. Read handle.capabilities() for this target’s frame-rate limit."
    )
    const receipt = recordingReceipt(
      RecordingReceiptSchema.parse(
        await this.call("recording", {
          operation: "start",
          target: this.target,
          // Checked above, sent as given: the host fills the defaults, so a host from before an option was added
          // still takes a request that doesn't name it.
          options,
        })
      ),
      this.target
    )
    return new RecordingHandle(this.call, receipt)
  }
  async recording(id: string) {
    const exact = controlInput(z.string().min(1).safeParse(id), "recording ID", "Copy the id from the recording receipt; this reads an existing recording and never starts one.")
    const receipt = recordingReceipt(
      RecordingReceiptSchema.parse(await this.call("recording", { operation: "status", target: this.target, id: exact })),
      this.target,
      exact
    )
    return new RecordingHandle(this.call, receipt)
  }
  capabilities() {
    return this.call("capabilities", { target: this.target })
  }
  protected async perform(
    operation: z.input<typeof ControlOperationSchema>,
    said?: Said
  ): Promise<ExecutionReceipt> {
    const receipt = ExecutionReceiptSchema.parse(
      await this.call("dispatch", {
        ...sayOf(said),
        target: this.target,
        operation: controlInput(
          ControlOperationSchema.safeParse(operation),
          "operation",
          "Use setValue(ref,text), click(ref), pressKey(key,{modifiers?}) or scroll({deltaX?,deltaY?,at?}); copy refs from this target’s latest observation."
        ),
      })
    )
    return presented(receipt, () => receiptText(operation, receipt))
  }
  setValue(ref: string, value: string, said: Said = {}) {
    return this.perform({ kind: "set-text", ref, text: value }, said)
  }
  click(
    at: string | Point,
    options: { button?: "left" | "right" | "middle"; count?: number } & Said = {}
  ) {
    const { say, ...pointer } = options
    const click = controlInput(
      clickOptionsSchema.safeParse(pointer),
      "click options",
      'Use {button:"right",count:1}; button is left/right/middle, count is 1–3.'
    )
    const reference = z.string().safeParse(at)
    if (reference.success && click.button === "left" && click.count === 1)
      return this.activate(reference.data, { say })
    return this.perform({
      kind: "pointer",
      at: reference.success
        ? { ref: reference.data }
        : controlInput(
            pointSchema.safeParse(at),
            "click point",
            "Use an observed ref string or {x:100,y:80,view:shot.view} from this target’s latest screenshot."
          ),
      ...click,
    }, { say })
  }
  activate(ref: string, said: Said = {}) {
    return this.perform({ kind: "activate", ref }, said)
  }
  pressKey(key: string, options: { modifiers?: string[]; ref?: string } & Said = {}) {
    const { say, ...press } = options
    const chord = keyChord(key)
    return this.perform({
      kind: "press-key",
      ...press,
      key: chord.key,
      ...(chord.modifiers.length > 0 && { modifiers: [...(press.modifiers ?? []), ...chord.modifiers] }),
    }, { say })
  }
  scroll(delta: {
    deltaX?: number
    deltaY?: number
    at?: { ref: string } | Point
  } & Said) {
    const { say, ...scroll } = delta
    return this.perform({ kind: "scroll", ...scroll }, { say })
  }
  selectOption(ref: string, option: { value: string } | { label: string }, said: Said = {}) {
    return this.perform({ kind: "select-option", ref, ...option }, said)
  }
  /**
   * Several inputs in one call, each sent once and in order. A step with
   * `expect` waits for that change before the next step runs; the first
   * change that doesn't appear stops the batch and says which step it was
   * and what the target showed instead. A step whose outcome is unknown
   * stops it too, and nothing is ever sent again. A step that can delete,
   * send, buy or close something needs {allowDestructive:true}, checked for
   * every step before the first one runs.
   */
  async steps(steps: BatchStep[], options: { allowDestructive?: boolean } = {}): Promise<BatchReport> {
    // A name may be a RegExp, as in locator(); it becomes {regex,flags} before the steps are checked.
    const named = ProgramListSchema.safeParse(steps).success
      ? steps.map((step) => {
          const fields = ProgramObjectSchema.safeParse(step)
          return fields.success && fields.data.at !== undefined ? { ...fields.data, at: regexNames(fields.data.at) } : step
        })
      : steps
    const list = controlInput(BatchStepsSchema.safeParse(named), "steps", stepsHint)
    const { allowDestructive = false } = controlInput(BatchOptionsSchema.safeParse(options), "steps options", "Use {allowDestructive:true} only when the person asked for what those steps do.")
    // Every expectation is checked before anything is sent, so a typo in
    // step four can't stop a batch after three inputs already landed.
    list.forEach((step, index) => {
      if (step.expect === undefined) return
      if (this instanceof TabHandle && pageConditionSchema.safeParse(step.expect).success) return
      controlInput(expectationSchema.safeParse(regexNames(step.expect)), `step ${index + 1}'s expect`, `Use expect:{role:"dialog"} or {role:"textbox",name:"Title",value:"Q3"}${this instanceof TabHandle ? ", or a page condition such as {text:\"Saved\"}" : ""}.`)
    })
    const destructive = list.flatMap((step, index) => stepDestructive(step, index) ? [index] : [])
    if (destructive.length && !allowDestructive)
      throw new ControlFault(
        "destructive-step",
        `${destructive.map((index) => `Step ${index + 1} (${stepLabel(list[index]!)})`).join(", ")} can delete, send, buy or close something that can't be taken back, so nothing was sent. If the person asked for exactly that, pass {allowDestructive:true}; otherwise leave ${destructive.length > 1 ? "those steps" : "it"} out, or ask them. A step that only looks destructive can say destructive:false.`,
        "not-dispatched"
      )
    return runSteps(this, list)
  }
  events(options: { after?: number; limit?: number } = {}) {
    return this.call("events", { target: this.target, ...options })
  }
  expect(expectation: ElementExpectation, options?: { timeoutMs?: number; everyMs?: number }): Promise<ControlExpectationResult>
  expect(condition: PageCondition, options?: { timeoutMs?: number }): Promise<PageWaitResult>
  async expect(
    expectation: ElementExpectation | PageCondition,
    options: { timeoutMs?: number; everyMs?: number } = {}
  ): Promise<ControlExpectationResult | PageWaitResult> {
    const page = pageConditionSchema.safeParse(expectation)
    if (page.success && this instanceof TabHandle)
      return this.waitFor(page.data, { timeoutMs: Math.max(100, options.timeoutMs ?? 5000) })
    const wanted = controlInput(
      expectationSchema.safeParse(regexNames(expectation)),
      "expectation",
      `Use {role:"textbox",name:"Name",value:"Ada"}, or {role:"dialog"} for any dialog; optional within, states such as {disabled:true} or ["disabled"], absent.${this instanceof TabHandle ? " A page condition is {url?,title?,text?,selector?,hidden?} on its own, without role or name." : ""}`
    )
    const subject = wanted.name === undefined ? { role: wanted.role } : { role: wanted.role, name: wanted.name }
    const single = wanted.name !== undefined || wanted.value !== undefined || wanted.states !== undefined
    const timing = controlInput(
      z
        .object({
          timeoutMs: z.number().int().min(0).max(55_000).default(5000),
          everyMs: z.number().int().min(20).max(2000).default(100),
        })
        .strict()
        .safeParse(options),
      "assertion timing",
      "Use {timeoutMs:5000,everyMs:100}; timeoutMs is 0–55000 and everyMs is 20–2000."
    )
    const deadline = Date.now() + timing.timeoutMs
    for (;;) {
      const view = await this.observe({
        max: 2,
        within: wanted.within,
        match: subject,
      })
      const matches = view.nodes.filter((node) => inScope(node.role, node.name, subject))
      if (matches.length > 1 && single)
        throw new ControlFault(
          "target-ambiguous",
          `Assertion ambiguous: ${matches.length} observed ${scopeLabel(subject)}. ${wanted.name === undefined ? "Add its name, or" : ""} scope it with within:[{role,name}].`,
          "not-dispatched"
        )
      const node = matches[0]
      if (
        node?.valueExact === false &&
        (wanted.value !== undefined || wanted.states?.value !== undefined)
      )
        throw new ControlFault(
          "unsupported",
          "Exact value unavailable: this native driver returned display-normalized text. An exact-value-capable driver is required; no input was replayed.",
          "not-dispatched"
        )
      const matched = wanted.absent
        ? !node && view.coverage.complete && view.coverage.textComplete
        : node !== undefined &&
          view.coverage.textComplete &&
          (wanted.value === undefined ||
            (node.valueExact !== false && node.value === wanted.value)) &&
          Object.entries(wanted.states ?? {}).every(
            ([key, value]) => node[key] === value
          )
      if (matched)
        return presented(
          {
            status: "matched" as const,
            target: this.target,
            observation: view.observation,
            expectation: wanted,
            evidence: node ?? null,
            coverage: view.coverage,
          },
          () =>
            wanted.absent
              ? `matched: no ${scopeLabel(subject)}`
              : `matched ${node ? pageOutlineLine(node) : wanted.role}`
        )
      if (Date.now() >= deadline)
        throw new ControlFault(
          "assertion-failed",
          `Assertion not established: ${JSON.stringify(wanted)}; ${JSON.stringify(view)}`,
          "not-dispatched"
        )
      await delay(Math.min(timing.everyMs, Math.max(1, deadline - Date.now())))
    }
  }
  toJSON() {
    return this.target
  }
}

/** Keeps semantic intent, never an expiring reference. Each action reads once,
 * resolves strictly and dispatches once; failures are never retried. */
export class ControlLocator {
  constructor(
    private readonly handle: ControlHandle,
    readonly selector: ElementSelector
  ) {}
  locator(selector: ElementSelector) {
    const next = controlSelector(selector)
    return new ControlLocator(this.handle, {
      ...next,
      within: [
        ...(this.selector.within ?? []),
        { role: this.selector.role, name: this.selector.name },
        ...(next.within ?? []),
      ],
    })
  }
  read(options: { max?: number } = {}) {
    return this.handle.observe({
      ...options,
      within: [
        ...(this.selector.within ?? []),
        { role: this.selector.role, name: this.selector.name },
      ],
    })
  }
  private async resolve() {
    const view = await this.handle.observe({
      within: this.selector.within,
      match: { role: this.selector.role, name: this.selector.name },
      max: 6,
    })
    if (!view.coverage.complete || !view.coverage.textComplete)
      throw new ControlFault(
        "incomplete-observation",
        "Locator coverage is incomplete. Narrow its scope with within:[{role,name}]; nothing was dispatched.",
        "not-dispatched"
      )
    const { role, name, within } = this.selector
    if (!view.nodes.some((node) => node.role === role && nameMatches(node.name, name))) {
      const query = nameText(name)
      const nearbyOptions: ObserveOptions = { within, interactive: true, max: 40 }
      if (query && this.handle.target.kind === "page") nearbyOptions.query = query
      const nearby = await this.handle.observe(nearbyOptions)
      const shown = visibleTextHint(nearby.nodes, role, name)
      throw new ControlFault(
        "target-not-found",
        `No ${role} is named ${JSON.stringify(name)}. ${shown || `Observed ${role} names: ${JSON.stringify(nearNames(nearby.nodes, role, name))}. Copy one, or match live text with name:{prefix}, {contains} or a RegExp; nothing was dispatched.`}`,
        "not-dispatched"
      )
    }
    const node = view.get({ role, name })
    if (!node.ref)
      throw new ControlFault(
        "target-not-actionable",
        "The matched element has no actionable reference; observe an interactive control instead. Nothing was dispatched.",
        "not-dispatched"
      )
    return node.ref
  }
  async click(
    options: { button?: "left" | "right" | "middle"; count?: number } & Said = {}
  ) {
    return this.handle.click(await this.resolve(), options)
  }
  async setValue(value: string, said: Said = {}) {
    return this.handle.setValue(await this.resolve(), value, said)
  }
  async pressKey(key: string, options: { modifiers?: string[] } & Said = {}) {
    return this.handle.pressKey(key, { ...options, ref: await this.resolve() })
  }
  async selectOption(option: { value: string } | { label: string }, said: Said = {}) {
    return this.handle.selectOption(await this.resolve(), option, said)
  }
  async scroll(delta: { deltaX?: number; deltaY?: number } & Said = {}) {
    const ref = await this.resolve()
    return this.handle.scroll({ ...delta, at: { ref } })
  }
  async screenshot(
    options: {
      format?: "png" | "jpeg"
      quality?: number
      maxSide?: number
    } = {}
  ) {
    if (!(this.handle instanceof TabHandle))
      throw new ControlFault(
        "unsupported",
        "Element screenshots currently require a browser tab. Use window.screenshot() for the native window; nothing was captured.",
        "not-dispatched"
      )
    return this.handle.screenshot({ ...options, ref: await this.resolve() })
  }
  private tab(verb: string) {
    if (!(this.handle instanceof TabHandle))
      throw new ControlFault(
        "unsupported",
        `${verb} currently requires a browser tab; native windows support click, setValue, pressKey and scroll. Nothing was dispatched.`,
        "not-dispatched"
      )
    return this.handle
  }
  async hover(said: Said = {}) {
    const tab = this.tab("hover")
    return tab.hover(await this.resolve(), said)
  }
  /** Drags this element onto another locator, an observed ref or a point.
   * Two locators resolve from one observation, since each observation
   * replaces the tab's refs. */
  async dragTo(target: ControlLocator | string | Point, options: { steps?: number; modifiers?: string[] } & Said = {}) {
    const tab = this.tab("dragTo")
    if (!(target instanceof ControlLocator)) return tab.drag(await this.resolve(), target, options)
    const view = await tab.observe({ max: 1000 })
    const ref = (locator: ControlLocator) => {
      const node = view.get(locator.selector)
      if (!node.ref)
        throw new ControlFault("target-not-actionable", "The matched element has no actionable reference; nothing was dispatched.", "not-dispatched")
      return node.ref
    }
    return tab.drag(ref(this), ref(target), options)
  }
  async inspect(options: { attributes?: string[]; styles?: string[] } = {}) {
    const tab = this.tab("inspect")
    return tab.inspect(await this.resolve(), options)
  }
  async scrollIntoView() {
    const tab = this.tab("scrollIntoView")
    return tab.scrollIntoView(await this.resolve())
  }
  expect(
    expectation: Omit<ElementExpectation, "role" | "name" | "within">,
    options: { timeoutMs?: number; everyMs?: number } = {}
  ): Promise<ControlExpectationResult> {
    return this.handle.expect({ ...expectation, ...this.selector }, options)
  }
  toJSON() {
    return { target: this.handle.target, selector: this.selector }
  }
}

/** What the target shows where a step's change was expected: that role's rows in scope, or the page's first rows. */
async function seenInstead(handle: ControlHandle, expect: JsonValue): Promise<string> {
  const wanted = expectationSchema.safeParse(regexNames(expect))
  try {
    const view = wanted.success
      ? await handle.observe({ within: wanted.data.within, match: { role: wanted.data.role }, max: 12 })
      : await handle.observe({ max: 24 })
    const text = view[PRESENT]()
    const within = wanted.success ? (wanted.data.within ?? []) : []
    if (wanted.success && !view.nodes.length) return `no ${wanted.data.role}${within.length ? ` in ${within.map(scopeLabel).join(" › ")}` : ""}`
    return text.length > 1500 ? `${text.slice(0, 1500)}…` : text
  } catch (error) {
    return `(the target couldn't be read: ${error instanceof Error ? error.message : String(error)})`
  }
}

/** The steps a failure leaves behind, in words: which were sent, which weren't. */
function stepsLeft(done: number, total: number, failed: number): string {
  const ran = done === 0 ? "No step before it was sent" : done === 1 ? "Step 1 was sent" : `Steps 1–${done} were sent`
  const rest = failed + 1 < total ? (total - failed - 1 > 1 ? `; steps ${failed + 2}–${total} weren't` : `; step ${total} wasn't`) : ""
  return `${ran}${rest}.`
}

async function runSteps(handle: ControlHandle, list: CheckedStep[]): Promise<BatchReport> {
  const reports: BatchStepReport[] = []
  const send = (step: CheckedStep): Promise<ExecutionReceipt> => {
    const said = step.say ? { say: step.say } : {}
    const at = step.at
    const element = at && "role" in at ? handle.locator(at) : undefined
    const point = at && !("role" in at) ? at : undefined
    switch (step.do) {
      case "click": {
        const pointer = { ...(step.button && { button: step.button }), ...(step.count && { count: step.count }), ...said }
        return element ? element.click(pointer) : handle.click(point!, pointer)
      }
      case "setValue": return element!.setValue(step.text, said)
      case "pressKey": {
        const press = { ...(step.modifiers && { modifiers: step.modifiers }), ...said }
        return element ? element.pressKey(step.key, press) : handle.pressKey(step.key, press)
      }
      case "scroll": {
        const delta = { ...(step.deltaX !== undefined && { deltaX: step.deltaX }), ...(step.deltaY !== undefined && { deltaY: step.deltaY }), ...said }
        return element ? element.scroll(delta) : handle.scroll({ ...delta, ...(point && { at: point }) })
      }
      case "selectOption": return element!.selectOption(step.option, said)
    }
  }
  for (const [index, step] of list.entries()) {
    const label = stepLabel(step)
    const which = `Step ${index + 1} of ${list.length} (${label})`
    let receipt: ExecutionReceipt
    try {
      receipt = await send(step)
    } catch (error) {
      // Each step is sent once. A failure keeps its own code and outcome; an
      // error that isn't a fault may have come after the input went out, so
      // it reads as unknown, and nothing is sent again either way.
      const fault = controlFaultData(error)
      const outcome = fault?.outcome ?? "unknown"
      const said = (error instanceof Error ? error.message : String(error)).trim()
      const message = /[.!?]$/.test(said) ? said : `${said}.`
      throw new ControlFault(
        fault?.code ?? "step-failed",
        outcome === "unknown"
          ? `${which} may or may not have happened: ${message} ${stepsLeft(index, list.length, index)} Nothing was sent again; observe the target before deciding what to do next.`
          : `${which} wasn't sent: ${message} ${stepsLeft(index, list.length, index)}`,
        outcome
      )
    }
    const report: BatchStepReport = { step: index + 1, did: label, receipt }
    if (step.expect !== undefined) {
      const timeoutMs = step.timeoutMs ?? 5000
      try {
        const page = pageConditionSchema.safeParse(step.expect)
        const met = handle instanceof TabHandle && page.success
          ? await handle.waitFor(page.data, { timeoutMs: Math.max(100, timeoutMs) })
          : await handle.expect(expectationSchema.parse(regexNames(step.expect)), { timeoutMs })
        report.saw = PresentationSchema.safeParse(met).data ?? JSON.stringify(step.expect)
      } catch (error) {
        const why = controlFaultData(error)?.code === "assertion-failed" ? `didn't appear within ${timeoutMs} ms` : `couldn't be checked (${error instanceof Error ? error.message.slice(0, 300) : String(error)})`
        throw new ControlFault(
          "step-unmet",
          `${which} was sent, but the change it expected, ${JSON.stringify(step.expect)}, ${why}. The target shows instead:\n${await seenInstead(handle, step.expect)}\n${stepsLeft(index + 1, list.length, index)}`,
          "rejected"
        )
      }
    }
    reports.push(report)
  }
  const result: BatchReport = { status: "completed", steps: reports }
  return presented(result, () =>
    reports.map((step) => `${step.step}. ${step.did}${step.saw ? ` · ${step.saw}` : ""}`).join("\n"))
}

export class WindowHandle extends ControlHandle {
  override observe(options: NativeObserveOptions = {}) {
    return super.observe(options)
  }
  async screenshot(options: NativeScreenshotOptions = {}) {
    return screenshotValue(
      await this.call("capture", {
        target: this.target,
        options: { ...options },
      })
    )
  }
  /**
   * The window's picture and its outline, the Appshot a person takes: one
   * line per element, indented under what holds it, each with its box in
   * the picture's pixels. A read, like screenshot(); the outline carries no
   * refs, so observe() before ref-based input.
   */
  async appshot() {
    return appshotValue(await this.call("appshot", { target: this.target }))
  }
  private nativeTarget() {
    const target = WindowControlTargetSchema.parse(this.target)
    return { pid: target.pid, window_id: target.window_id }
  }
  raw(name: string, args: JsonObject = {}) {
    return this.call("native", {
      name,
      args: { ...args, ...this.nativeTarget() },
    })
  }
}

export class TabHandle extends ControlHandle {
  private pageTarget() {
    const { kind: _kind, ...target } = PageTargetSchema.parse(this.target)
    return target
  }
  raw(name: string, args: JsonObject = {}, said?: Said) {
    return this.call("page", {
      ...sayOf(said),
      name,
      args: { ...args, target: this.pageTarget() },
    })
  }
  navigate(
    url: string,
    options: {
      waitUntil?: "load" | "domcontentloaded" | "commit"
      timeoutMs?: number
    } & Said = {}
  ) {
    const { say, ...navigation } = options
    return this.raw("navigate", { url, ...navigation }, { say })
  }
  async screenshot(options: JsonObject = {}) {
    return screenshotValue(await this.call("capture", { target: this.target, options }))
  }
  upload(ref: string, files: string[]) {
    return this.raw("upload", { ref, files })
  }
  /** Runs an expression, or a function called with JSON arguments, in the
   * page and returns its JSON value. Functions cannot see program variables. */
  async evaluate(script: string | ((...args: never[]) => void), ...args: JsonValue[]): Promise<JsonValue | undefined> {
    const source = StringSchema.safeParse(script)
    if (source.success && args.length)
      throw new ControlFault("invalid-request", "Arguments need a function: tab.evaluate((a, b) => a + b, 1, 2). Nothing was dispatched.", "not-dispatched")
    const expression = source.success ? source.data : `(${script.toString()})(...${JSON.stringify(args)})`
    const result = await this.raw("evaluate", { expression })
    const remote = z
      .object({ result: z.object({ type: z.string(), value: z.json().optional(), description: z.string().optional() }) })
      .safeParse(result)
    if (!remote.success) return result
    if (remote.data.result.value !== undefined) return remote.data.result.value
    return remote.data.result.type === "undefined" ? undefined : remote.data.result.description ?? null
  }
  /** Reads an observed element's tag, text, attributes, box and chosen
   * computed styles without changing the page. */
  async inspect(ref: string, options: { attributes?: string[]; styles?: string[] } = {}) {
    const value = await this.raw("inspect", { ref, ...options })
    const inspection = inspectionSchema.safeParse(value)
    if (!inspection.success || !(value instanceof Object) || Array.isArray(value)) return value
    return presented(value, () => inspectionText(inspection.data, options))
  }
  private async dispatched(action: string, args: JsonObject, said?: Said) {
    const result = await this.raw(action, args, said)
    const subject = [args.ref, ...[args.at, args.from, args.to].map((at) => RefAtSchema.safeParse(at).data?.ref ?? (at && JSON.stringify(at)))]
    return presented(
      { status: "dispatched" as const, action, verification: "not-requested" as const, result },
      () => `dispatched ${[action, ...subject.filter(Boolean)].join(" ")}${result !== null && result !== undefined ? ` · result ${JSON.stringify(result)}` : ""}`
    )
  }
  hover(at: string | Point, said: Said = {}) {
    return this.dispatched("hover", { at: pointerAt(at) }, said)
  }
  /** Presses at `from`, moves in steps and releases at `to`; handles native
   * HTML5 drag and drop as well as pointer-event drags. */
  drag(from: string | Point, to: string | Point, options: { steps?: number; modifiers?: string[] } & Said = {}) {
    const { say, ...drag } = options
    return this.dispatched("drag", { from: pointerAt(from), to: pointerAt(to), ...drag }, { say })
  }
  scrollIntoView(ref: string) {
    return this.dispatched("scrollIntoView", { ref })
  }
  /** Waits until every given condition holds; throws assertion-failed at the
   * deadline. Text is a substring of the page's visible text. */
  async waitFor(
    condition: PageCondition,
    options: { timeoutMs?: number } = {}
  ) {
    const timeoutMs = controlInput(
      z.number().int().min(100).max(55_000).default(10_000).safeParse(options.timeoutMs),
      "wait timeout",
      "Use {timeoutMs:10000}; 100–55000."
    )
    const wanted = controlInput(
      pageConditionSchema.safeParse(condition),
      "page condition",
      'Use {url:"/done"}, {title:"Inbox"}, {text:"Saved"} or {selector:".toast",hidden:true}; text, url and title are substrings.'
    )
    const result = z
      .object({ satisfied: z.boolean(), elapsedMs: z.number() })
      .parse(await this.raw("wait", { for: { ...wanted }, timeoutMs }))
    if (!result.satisfied)
      throw new ControlFault(
        "assertion-failed",
        `Not established within ${timeoutMs} ms: ${JSON.stringify(condition)}. Observe or screenshot to see the page's state; nothing was dispatched.`,
        "not-dispatched"
      )
    return presented(result, () => `satisfied ${JSON.stringify(condition)} after ${result.elapsedMs} ms`)
  }
  dialog(
    options: {
      auto?: "ask" | "accept" | "dismiss"
      respond?: "accept" | "dismiss"
      promptText?: string
    } = {}
  ) {
    return this.raw("dialog", options)
  }
  async children() {
    return z
      .object({
        children: z.array(
          z.object({
            browser: z.string(),
            tab: z.string(),
            title: z.string(),
            url: z.string(),
          })
        ),
        note: z.string(),
      })
      .parse(await this.raw("children"))
  }
  retain(name: string) {
    return this.raw("retain", { name })
  }
  downloadStatus(id: number, options: { timeoutMs?: number } = {}) {
    return this.raw("downloadStatus", { id, ...options })
  }
  download(options: {
    directory: string
    ref?: string
    url?: string
    timeoutMs?: number
  }) {
    const { ref, ...rest } = options
    const args: JsonObject = { ...rest }
    if (ref) args.at = { ref }
    return this.raw("download", args)
  }
  release() {
    return this.raw("release")
  }
  close() {
    return this.raw("close")
  }
  async cdp<Method extends CdpCommand>(
    method: Method,
    ...args: CdpCommandArguments<Method>
  ): Promise<CdpCommandResult<Method>> {
    const result = await this.raw("cdp", {
      method,
      params: controlInput(
        z.record(z.string(), z.json()).safeParse(args[0] ?? {}),
        "CDP parameters",
        "Use a JSON object matching help({domain,method}); functions and undefined are not protocol values."
      ),
    })
    // SAFETY: The pinned method maps to this result; the host validates the command and JSON wire data.
    return result as CdpCommandResult<Method>
  }
}

export class AppHandle {
  readonly pid: number
  constructor(
    private readonly call: ControlCall,
    pid: number
  ) {
    this.pid = controlInput(
      z.number().int().positive().safeParse(pid),
      "application PID",
      "Use a numeric pid from control.apps(); then await control.app({pid}).windows()."
    )
  }
  async windows() {
    return windowsValue(await this.call("targets", { kind: "windows", pid: this.pid }))
  }
  window(windowId: number) {
    return new WindowHandle(
      this.call,
      controlInput(
        WindowControlTargetSchema.safeParse({
          kind: "window",
          pid: this.pid,
          window_id: windowId,
        }),
        "window ID",
        "Use a numeric window_id from await control.windows(pid)."
      )
    )
  }
  toJSON() {
    return { pid: this.pid }
  }
}

export type OpenTabOptions = {
  browser?: string
  name?: string
  url?: string
  background?: boolean
  disposition?: "tab" | "window"
  lifetime?: "task" | "persistent"
  context?: "profile" | "isolated"
}
/** Creation succeeded but navigation did not. The exact tab remains owned by this task. */
export class TabNavigationError extends Error {
  constructor(
    readonly target: PageTarget,
    readonly navigation: JsonValue,
    message: string
  ) {
    super(
      `Tab created, but navigation failed: ${message}. Inspect this exact tab with control.tab(error.target); do not repeat openTab. Target: ${JSON.stringify(target)}`
    )
    this.name = "TabNavigationError"
  }
}
const DeviceListSchema = z.lazy(() => z.array(z.object({ name: z.string(), kind: z.string(), online: z.boolean(), you: z.literal(true).optional(), lastSeen: z.string().optional() })))
const FileMovedSchema = z.lazy(() => z.object({ path: z.string(), bytes: z.number() }))

const JobReadSchema = z.lazy(() => z.object({
  job: z.string(),
  from: z.number(),
  next: z.number(),
  output: z.string(),
  skipped: z.number().optional(),
  running: z.boolean(),
  exitCode: z.number().nullable().optional(),
  signal: z.string().nullable().optional(),
  ms: z.number(),
}))
type JobRead = z.infer<typeof JobReadSchema>
const TransferResultSchema = z.lazy(() => z.object({ path: z.string(), files: z.number(), bytes: z.number(), sent: z.number(), reused: z.number(), written: z.number(), removed: z.number(), ms: z.number(), mbps: z.number(), wireMbps: z.number() }))
const TransferRunningSchema = z.lazy(() => z.object({ running: z.literal(true), transfer: z.string(), what: z.string(), bytes: z.number(), sent: z.number(), ms: z.number() }))
const TransferAnswerSchema = z.lazy(() => z.union([TransferResultSchema, TransferRunningSchema]))
const ForwardResultSchema = z.lazy(() => z.object({ local: z.string(), port: z.number(), to: z.string() }))
const ClosedSchema = z.lazy(() => z.object({ closed: z.boolean() }))
const ForgotSchema = z.lazy(() => z.object({ forgot: z.number() }))
const CopySummarySchema = z.lazy(() => z.object({
  name: z.string(),
  kind: z.enum(["cookies", "aws", "gh"]),
  from: z.string(),
  expiresAt: z.string(),
  files: z.record(z.string(), z.string()),
  env: z.record(z.string(), z.string()).optional(),
  cookies: z.number().optional(),
  cookieNames: z.array(z.string()).optional(),
  localStorage: z.number().optional(),
  use: z.string(),
}))
const CopySummariesSchema = z.lazy(() => z.array(CopySummarySchema))
/** A copy of a device's sign-in kept for this Thread, as it describes itself: names, counts and paths, never values. */
export type CopySummary = z.infer<typeof CopySummarySchema>
const ForwardListSchema = z.lazy(() => z.array(z.object({ local: z.string(), to: z.string(), connections: z.number(), up: z.number(), down: z.number() })))

/** A command on another device: its shell line, folder (`~` is that device's home), extra environment and input. */
export interface RunOptions {
  cmd: string
  cwd?: string
  env?: Record<string, string>
  stdin?: string
  /** Ends the command past this long. */
  timeoutMs?: number
  /** Each piece of output as it comes. */
  onOutput?: (text: string) => void
  /** How much of the output the result keeps, its end: 200,000 characters by default. */
  keep?: number
  /** Why it runs, as the person's card on the device says it: needed when this Thread is below full access. */
  reason?: string
}
export type RunResult = { exitCode: number | null; signal: string | null; output: string; skipped: number; ms: number }
export type TransferOptions = { exclude?: string[]; replace?: boolean; reason?: string }
export type TransferResult = z.infer<typeof TransferResultSchema>
/** A transfer still under way when its call answered: wait on it with `transfer(id)` in a later cell. */
export type TransferRunning = z.infer<typeof TransferRunningSchema>
export type ForwardResult = z.infer<typeof ForwardResultSchema>

/** A command left running on another device (`control.device(name).start`). */
export interface DeviceJob {
  readonly id: string
  /** Output from `after` (the last read's `next`), waiting up to `waitMs` (20 s at most) for some. */
  read(options?: { after?: number; waitMs?: number }): Promise<JobRead>
  write(data: string, options?: { end?: boolean }): Promise<void>
  stop(): Promise<void>
  /** Follows it to its end. */
  wait(options?: { onOutput?: (text: string) => void; keep?: number }): Promise<RunResult>
}

const transferArgs = (options: TransferOptions): JsonObject => ({ ...(options.exclude && { exclude: options.exclude }), ...(options.replace && { replace: true }), ...(options.reason && { reason: options.reason }) })

async function startJob(call: ControlCall, options: Omit<RunOptions, "onOutput" | "keep">): Promise<DeviceJob> {
  const first = JobReadSchema.parse(await call("exec", {
    cmd: options.cmd,
    ...(options.cwd && { cwd: options.cwd }),
    ...(options.env && { env: options.env }),
    ...(options.stdin !== undefined && { stdin: options.stdin }),
    ...(options.timeoutMs && { timeoutMs: options.timeoutMs }),
    ...(options.reason && { reason: options.reason }),
    waitMs: 2_000,
  }))
  let pending: JobRead | undefined = first
  const job: DeviceJob = {
    id: first.job,
    read: async (read = {}) => JobReadSchema.parse(await call("exec-read", { job: first.job, after: read.after ?? 0, ...(read.waitMs !== undefined && { waitMs: read.waitMs }) })),
    write: async (data, write = {}) => void await call("exec-write", { job: first.job, data, ...(write.end && { end: true }) }),
    stop: async () => void await call("exec-stop", { job: first.job }),
    wait: async (wait = {}) => {
      const keep = wait.keep ?? 200_000
      let output = ""
      let skipped = 0
      let read = pending ?? (await job.read())
      pending = undefined
      for (;;) {
        skipped += read.skipped ?? 0
        if (read.output) {
          wait.onOutput?.(read.output)
          output += read.output
          if (output.length > keep) {
            skipped += output.length - keep
            output = output.slice(-keep)
          }
        }
        if (!read.running) return { exitCode: read.exitCode ?? null, signal: read.signal ?? null, output, skipped, ms: read.ms }
        read = await job.read({ after: read.next })
      }
    },
  }
  return job
}

/** One of the person's devices as `control.devices()` lists it. */
export interface ControlDevice {
  name: string
  kind: string
  online: boolean
  you?: true
  lastSeen?: string
}

/**
 * The control API, bound to one device: this one, or with `device`, another of the person's devices, every call going
 * to that device's host (`mako:control-remote`). The same methods either way; refs and tokens are that device's.
 */
export function controlClient(call: ControlCall, device?: { name: string; local: ControlCall }) {
  const local = device?.local ?? call
  const remote = (name: string): ControlCall => (action, args) => local("device", { device: name, command: { ...args, action } })
  const onlyDevice = (verb: string): ControlCall => {
    if (!device) throw new Error(`control.${verb} is for another device: control.device(name).${verb}. Here, do it directly.`)
    return call
  }
  const bindPage = (value: JsonValue) => {
    const target = z
      .object({
        browser: z.string(),
        tab: z.string(),
        generation: z.string(),
        lease: z.string(),
      })
      .parse(value)
    return new TabHandle(call, { kind: "page", ...target })
  }
  return Object.freeze({
    status: () => call("status", {}),
    help: (options: { topic?: "discovery" | "connection" | "handles" | "actions" | "observations" | "assertions" | "recording" | "page" | "native" | "output" | "examples"; tool?: string; domain?: string; method?: string } = {}) => call("help", { ...options }),
    app: (target: { pid: number }) => new AppHandle(call, target.pid),
    window: (target: { pid: number; window_id: number }) =>
      new WindowHandle(
        call,
        controlInput(
          WindowControlTargetSchema.safeParse({ kind: "window", ...target }),
          "window target",
          "Use control.window({pid,window_id}) with numeric IDs from control.windows(pid)."
        )
      ),
    tab: (target: PageTarget | { target: PageTarget }) => {
      const receipt = z.object({ target: z.unknown() }).safeParse(target)
      return new TabHandle(
        call,
        controlInput(
          PageTargetSchema.safeParse(receipt.success ? receipt.data.target : target),
          "page target",
          "Use control.tab(target) with the complete target returned by openTab/claimTab, or the receipt printed by mako-control open/claim; do not guess the generation or lease."
        )
      )
    },
    openTab: async (options: OpenTabOptions) => {
      const result = await call("page", { name: "open", args: { ...options } })
      const handle = bindPage(result)
      const { navigation } = z
        .object({ navigation: z.json().optional() })
        .parse(result)
      const failure = z
        .object({ fault: z.object({ message: z.string() }) })
        .safeParse(navigation)
      if (failure.success)
        throw new TabNavigationError(
          PageTargetSchema.parse(handle.target),
          navigation!,
          failure.data.fault.message
        )
      return handle
    },
    claimTab: async (options: {
      browser: string
      tab: string
      takeover?: boolean
    }) => {
      const args: JsonObject = { browser: options.browser, tab: options.tab }
      if (options.takeover !== undefined) args.takeover = options.takeover
      return bindPage(await call("page", { name: "select", args }))
    },
    apps: async (options: { all?: boolean } = {}) => appsValue(await call("targets", { kind: "apps", ...options })),
    windows: async (pid: number) => windowsValue(await call("targets", { kind: "windows", pid })),
    browsers: async () => browsersValue(await call("targets", { kind: "browsers" })),
    connectBrowser: async (browser: string) =>
      z
        .object({
          status: z.literal("connected"),
          generation: z.string().min(1),
        })
        .parse(await call("connect", { browser })),
    tabs: async (browser: string, options: { all?: boolean } = {}) =>
      tabsValue(await call("targets", { kind: "pages", browser, ...options })),
    native: (name: string, args: JsonObject = {}) =>
      call("native", { name, args }),
    command: async (options: {
      language: "shell" | "applescript" | "jxa"
      source: string
      cwd?: string
    }) =>
      ExecutionReceiptSchema.parse(
        await call("dispatch", { operation: { kind: "command", ...options } })
      ),
    /** One shell command on this device: `command({language: "shell"})`, as named in the docs for devices. */
    shell: async (options: { cmd: string; cwd?: string }) =>
      ExecutionReceiptSchema.parse(
        await call("dispatch", { operation: { kind: "command", language: "shell", source: options.cmd, ...(options.cwd && { cwd: options.cwd }) } })
      ),
    /** Files on another device: `get` brings one into this Thread's data folder, `put` writes one there from here. */
    files: Object.freeze({
      get: async (path: string) => {
        if (!device) throw new Error("control.files is for another device: control.device(name).files. On this one, read the file directly.")
        return FileMovedSchema.parse(await call("files", { op: "get", path }))
      },
      put: async (local: string, path: string) => {
        if (!device) throw new Error("control.files is for another device: control.device(name).files. On this one, write the file directly.")
        return FileMovedSchema.parse(await call("files", { op: "put", local, path }))
      },
    }),
    /**
     * A command on another device, its output streamed: answers once it ended, with its exit code and output (at most
     * `keep` characters of it, the end kept), calling `onOutput` with each piece as it comes.
     */
    run: async (options: RunOptions): Promise<RunResult> => {
      const job = await startJob(onlyDevice("run"), options)
      return job.wait({ ...(options.onOutput && { onOutput: options.onOutput }), ...(options.keep !== undefined && { keep: options.keep }) })
    },
    /** A command on another device, left running: read its output as it comes, write to it, stop it. */
    start: (options: Omit<RunOptions, "onOutput" | "keep">): Promise<DeviceJob> => startJob(onlyDevice("start"), options),
    /** A file or folder on another device into `local` here (this Thread's data folder when relative), by content. */
    pull: async (path: string, local?: string, options: TransferOptions = {}): Promise<TransferResult | TransferRunning> =>
      TransferAnswerSchema.parse(await onlyDevice("pull")("pull", { path, ...(local && { local }), ...transferArgs(options) })),
    /** A file or folder here (this Thread's data folder when relative) to `path` on another device, by content. */
    push: async (local: string, path: string, options: TransferOptions = {}): Promise<TransferResult | TransferRunning> =>
      TransferAnswerSchema.parse(await onlyDevice("push")("push", { local, path, ...transferArgs(options) })),
    /** A pull or push that answered `running`, waited on again: its result once it's done, or where it stands. */
    transfer: async (id: string): Promise<TransferResult | TransferRunning> =>
      TransferAnswerSchema.parse(await onlyDevice("transfer")("transfer", { transfer: id })),
    /**
     * A port on another device's network, here: connections to the answer's `local` (127.0.0.1 and a port) reach
     * `host:port` as that device would (its localhost by default, a LAN or VPN host by name).
     */
    forward: async (options: { port: number; host?: string; listen?: number; reason?: string }): Promise<ForwardResult> =>
      ForwardResultSchema.parse(await onlyDevice("forward")("forward", { port: options.port, ...(options.host && { host: options.host }), ...(options.listen && { listen: options.listen }), ...(options.reason && { reason: options.reason }) })),
    /**
     * One site's cookies and local storage from the person's browser on that device, copied into this cloud machine's
     * memory for this Thread alone: the answer names files and counts, never a value. Deleted after `ttlMinutes`
     * (60 by default, 480 at most), on forget, or when the machine stops.
     */
    cookies: async (site: string, options: { browser?: string; ttlMinutes?: number } = {}): Promise<CopySummary> =>
      CopySummarySchema.parse(await onlyDevice("cookies")("cookies", { site, ...(options.browser && { browser: options.browser }), ...(options.ttlMinutes && { ttlMinutes: options.ttlMinutes }) })),
    /** One CLI credential from that device, as its own CLI gives it: an AWS profile ({aws}) or a GitHub host's token ({gh}). */
    credential: async (which: { aws: string } | { gh: string }, options: { ttlMinutes?: number } = {}): Promise<CopySummary> =>
      CopySummarySchema.parse(await onlyDevice("credential")("credential", { ...which, ...(options.ttlMinutes && { ttlMinutes: options.ttlMinutes }) })),
    /** The copies this Thread holds here, by name, with when each is deleted. */
    copies: async (): Promise<CopySummary[]> => CopySummariesSchema.parse(await onlyDevice("copies")("copies", {})),
    /** Deletes one copy by name (cookies:github.com, aws:prod, gh:github.com), or every copy of this Thread's. */
    forget: async (name?: string) => ForgotSchema.parse(await onlyDevice("forget")("forget", { ...(name && { name }) })),
    /** The forwards this Thread holds here, to any device, with what each carried. */
    forwards: async () => ForwardListSchema.parse(await onlyDevice("forwards")("forwards", {})),
    /** Closes the forward listening on `local` here. */
    unforward: async (local: number) => ClosedSchema.parse(await onlyDevice("unforward")("unforward", { local })),
    /** Every device on the person's account, this one first (`you`), each with whether it's online now. */
    devices: async (): Promise<ControlDevice[]> => DeviceListSchema.parse(await local("devices", {})),
    /** The same control API on another of the person's devices; an offline one answers at once, never hangs. */
    device: (name: string) => controlClient(remote(name), { name, local }),
  })
}

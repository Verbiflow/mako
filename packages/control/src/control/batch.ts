import { z } from "zod"
import { ControlFault, controlFaultData, controlInput } from "./fault.js"
import { PRESENT, PresentationSchema, presented } from "./present.js"
import { scopeLabel } from "./scope.js"
import {
  ProgramListSchema,
  ProgramObjectSchema,
  SaySchema,
  TabHandle,
  expectationSchema,
  keyChord,
  nameText,
  pageConditionSchema,
  pointSchema,
  regexNames,
  selectorSchema,
  type ControlHandle,
  type ElementSelector,
  type ExecutionReceipt,
  type Point,
} from "./client.js"
import type { JsonValue } from "../json.js"

/**
 * Several inputs in one call (`handle.steps`), each sent once and checked
 * against the change it expects before the next. A module of its own, loaded
 * at its first use: the host loads the SDK's client as it starts, and its
 * start has a budget (`scripts/check-host-headless.mjs`).
 */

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

/**
 * Checks every step, refuses destructive ones without `allowDestructive`, then runs them, each sent once and in order.
 * A step with `expect` waits for that change before the next step runs; the first change that doesn't appear stops
 * the batch and says which step it was and what the target showed instead. A step whose outcome is unknown stops it
 * too, and nothing is ever sent again.
 */
export async function runBatch(handle: ControlHandle, steps: BatchStep[], options: { allowDestructive?: boolean }): Promise<BatchReport> {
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
      if (handle instanceof TabHandle && pageConditionSchema.safeParse(step.expect).success) return
      controlInput(expectationSchema.safeParse(regexNames(step.expect)), `step ${index + 1}'s expect`, `Use expect:{role:"dialog"} or {role:"textbox",name:"Title",value:"Q3"}${handle instanceof TabHandle ? ", or a page condition such as {text:\"Saved\"}" : ""}.`)
    })
    const destructive = list.flatMap((step, index) => stepDestructive(step, index) ? [index] : [])
    if (destructive.length && !allowDestructive)
      throw new ControlFault(
        "destructive-step",
        `${destructive.map((index) => `Step ${index + 1} (${stepLabel(list[index]!)})`).join(", ")} can delete, send, buy or close something that can't be taken back, so nothing was sent. If the person asked for exactly that, pass {allowDestructive:true}; otherwise leave ${destructive.length > 1 ? "those steps" : "it"} out, or ask them. A step that only looks destructive can say destructive:false.`,
        "not-dispatched"
      )
    return runSteps(handle, list)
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
          : outcome === "not-dispatched"
            ? `${which} wasn't sent: ${message} ${stepsLeft(index, list.length, index)}`
            : `${which} was rejected: ${message} ${stepsLeft(index, list.length, index)} Check the target before continuing. Do not repeat the step.`,
        outcome
      )
    }
    // Checking an expectation observes the window and can clear its input guard.
    // Never let that implicit read continue a batch after an interruption.
    if (receipt.recovery) {
      const why = receipt.focus_change ? "focus moved" : "the window could no longer be monitored"
      throw new ControlFault(
        "step-interrupted",
        `${which} was sent, but ${why}. ${stepsLeft(index + 1, list.length, index)} Observe the target to check what happened. Do not repeat the step.`,
        "unknown"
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


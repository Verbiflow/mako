/**
 * What a native `act` and `fill` cost through the real step code (`packages/control/src/computer/steps.ts`), against
 * a fake driver whose window changes when the case says: at once, 300 ms after dispatch, 1500 ms after dispatch (a
 * slow transition that paints nothing for longer than act's quiet window), or never (an action with no visible
 * effect). Nothing here touches a real screen, window or application.
 *
 * Each case runs `--runs` times (default 20) and must end the same way every time: the receipt's verification status
 * and how it ended. It reports the step's wall time and, for a change, how long after the change the step saw it.
 *
 * Run: tsx scripts/bench-native-act.ts [--runs 20] [--read-ms 20] [--dispatch-ms 10] [--only <regex>] [--steps <module>] [--out results.json]
 * To time an earlier version, write it beside the current one (`git show <rev>:packages/control/src/computer/steps.ts`
 * into a sibling file, so its imports resolve) and pass that path with --steps; delete it afterwards.
 * --read-ms is what one get_window_state costs; --dispatch-ms what the driver takes to answer an action (the Mac
 * driver waits for the application's accessibility notifications to go quiet, up to a second, before it answers).
 */
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import type { JsonObject, JsonValue } from "../packages/control/src/json.js"
import type { ActOptions, computerHelpers as Helpers } from "../packages/control/src/computer/steps.js"

const { values: flags } = parseArgs({
  options: {
    runs: { type: "string", default: "20" },
    "read-ms": { type: "string", default: "20" },
    "dispatch-ms": { type: "string", default: "10" },
    only: { type: "string" },
    /** Instead of the cases: act and fill with a change at every 40 ms from 40 to 960, for the lag across delays. */
    sweep: { type: "boolean", default: false },
    /** Another build of the step module to time, such as the previous commit's copy beside the current one. */
    steps: { type: "string", default: "../packages/control/src/computer/steps.js" },
    out: { type: "string" },
  },
})
const RUNS = Number(flags.runs)
const READ_MS = Number(flags["read-ms"])
const DISPATCH_MS = Number(flags["dispatch-ms"])
const TARGET = { pid: 42, window_id: 7 }
const stepsModule = flags.steps.startsWith(".") ? new URL(flags.steps, import.meta.url).href : flags.steps
const loaded = z.object({ computerHelpers: z.instanceof(Function) }).loose().parse(await import(stepsModule))
// SAFETY: the parse above checked that the module exports a computerHelpers function; --steps names a version of
// steps.ts, whose computerHelpers(api, state) signature every version shares.
const computerHelpers = loaded.computerHelpers as typeof Helpers

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A window with a button and a field; `changeAt` ms after an action, a "Done" label appears or the field takes the text. */
function fakeWindow(changeAt: number | null) {
  let snapshot = 0
  let dispatchedAt = 0
  let changedAt: number | null = null
  let pendingValue = ""
  let value = ""
  const changed = () => changedAt !== null && performance.now() >= changedAt
  const elements = (): JsonValue[] => {
    const id = `s${(++snapshot).toString(16).padStart(8, "0")}`
    return [
      { element_token: `${id}:0`, role: "AXButton", label: "Go" },
      ...(changed() ? [{ element_token: `${id}:1`, role: "AXStaticText", label: "Done", value: "Done" }] : []),
      { element_token: `${id}:2`, role: "AXTextField", label: "Name", value: changed() ? pendingValue : value, value_exact: true },
    ]
  }
  const dispatch = async () => {
    dispatchedAt = performance.now()
    changedAt = changeAt === null ? null : dispatchedAt + changeAt
    await sleep(DISPATCH_MS)
    return { route: "ax", delivery: { mode: "background" } } satisfies JsonObject
  }
  const api = {
    get_window_state: async () => {
      await sleep(READ_MS)
      return { elements: elements() }
    },
    list_windows: async () => ({ windows: [{ window_id: 7, title: "Fixture", bounds: { x: 0, y: 0, width: 800, height: 600 }, is_on_screen: true }] }),
    click: dispatch,
    set_value: async (args: JsonObject = {}) => {
      pendingValue = String(args.value)
      return dispatch()
    },
  }
  return {
    api,
    /** Milliseconds from dispatch to when the change became visible, or null. */
    changeDelay: () => (changedAt === null ? null : changedAt - dispatchedAt),
    since: () => performance.now() - dispatchedAt,
    reset: () => {
      value = ""
      changedAt = null
    },
  }
}

interface Sample {
  ms: number
  /** Milliseconds between the change becoming visible and the step returning. */
  lag: number | null
  outcome: string
}

interface Case {
  name: string
  changeAt: number | null
  run: (helpers: ReturnType<typeof Helpers>, line: (pattern: RegExp) => string) => Promise<string>
}

const actCase = (name: string, changeAt: number | null, options: ActOptions = {}): Case => ({
  name,
  changeAt,
  run: async (helpers, line) => {
    const step = await helpers.act("click", { element_token: helpers.token(line(/Button "Go"/)) }, options)
    const verification = step.receipt.verification
    return `${verification?.status}${verification && "ended" in verification ? `/${String(verification.ended)}` : ""} +${step.added.length}`
  },
})
const fillCase = (name: string, changeAt: number | null, wait?: number): Case => ({
  name,
  changeAt,
  run: async (helpers, line) => {
    const written = await helpers.fill(helpers.token(line(/TextField/)), "Ada", wait === undefined ? {} : { wait })
    const verification = written.receipt.verification
    return `${verification?.status}${verification && "ended" in verification ? `/${String(verification.ended)}` : ""}`
  },
})

const SWEEP = Array.from({ length: 24 }, (_, index) => (index + 1) * 40)
const CASES: Case[] = flags.sweep
  ? SWEEP.flatMap((delay) => [actCase(`act change at ${delay} ms`, delay), fillCase(`fill change at ${delay} ms`, delay)])
  : [
  actCase("act change", 0),
  actCase("act change at 120 ms", 120),
  actCase("act change at 300 ms", 300),
  actCase("act change at 600 ms", 600),
  actCase("act change at 1500 ms", 1500),
  actCase("act no-op", null),
  actCase("act no-op, wait 2500", null, { wait: 2_500 }),
  actCase("act change at 1500 ms, wait 2500", 1500, { wait: 2_500 }),
  actCase("act no-op, postcondition", null, { postcondition: (lines) => lines.some((entry) => /Done/.test(entry)) }),
  fillCase("fill change", 0),
  fillCase("fill change at 120 ms", 120),
  fillCase("fill change at 300 ms", 300),
  fillCase("fill no-op", null),
  fillCase("fill no-op, wait 1500", null, 1_500),
]

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]

const rows: { case: string; runs: number; outcome: string; p50: number; max: number; lagP50: number | null; lagMax: number | null }[] = []
for (const entry of CASES) {
  if (flags.only && !new RegExp(flags.only).test(entry.name)) continue
  const samples: Sample[] = []
  for (let index = 0; index < RUNS; index++) {
    const window = fakeWindow(entry.changeAt)
    const state: Record<string, JsonValue> = {}
    const helpers = computerHelpers(window.api, state)
    const lines = await helpers.view(TARGET)
    const line = (pattern: RegExp) => {
      const found = lines.find((candidate) => pattern.test(candidate))
      assert.ok(found, `no line matches ${pattern}`)
      return found
    }
    const started = performance.now()
    const outcome = await entry.run(helpers, line)
    const ms = performance.now() - started
    const delay = window.changeDelay()
    const since = window.since()
    samples.push({ ms, lag: delay === null || since < delay ? null : since - delay, outcome })
    window.reset()
  }
  const outcomes = new Set(samples.map((sample) => sample.outcome))
  const times = samples.map((sample) => sample.ms).sort((left, right) => left - right)
  const lags = samples.flatMap((sample) => (sample.lag === null ? [] : [sample.lag])).sort((left, right) => left - right)
  rows.push({
    case: entry.name,
    runs: RUNS,
    outcome: outcomes.size === 1 ? [...outcomes][0] : `NONDETERMINISTIC ${[...outcomes].join(" | ")}`,
    p50: Math.round(quantile(times, 0.5)),
    max: Math.round(times[times.length - 1]),
    lagP50: lags.length ? Math.round(quantile(lags, 0.5)) : null,
    lagMax: lags.length ? Math.round(lags[lags.length - 1]) : null,
  })
}

console.log(`read ${READ_MS} ms, dispatch ${DISPATCH_MS} ms, ${RUNS} runs each`)
console.log("| case | outcome (every run) | p50 ms | max ms | seen after change p50 / max ms |")
console.log("| --- | --- | ---: | ---: | ---: |")
for (const row of rows)
  console.log(`| ${row.case} | ${row.outcome} | ${row.p50} | ${row.max} | ${row.lagP50 === null ? "-" : `${row.lagP50} / ${row.lagMax}`} |`)
if (flags.sweep)
  for (const kind of ["act", "fill"]) {
    const lags = rows.filter((row) => row.case.startsWith(kind) && row.lagP50 !== null).map((row) => row.lagP50 ?? 0)
    console.log(`${kind}: seen after the change, across ${lags.length} delays from 40 to 960 ms: mean ${Math.round(lags.reduce((sum, lag) => sum + lag, 0) / lags.length)} ms, max ${Math.max(...lags)} ms`)
  }
if (flags.out) await writeFile(flags.out, JSON.stringify({ readMs: READ_MS, dispatchMs: DISPATCH_MS, rows }, null, 2))
const unstable = rows.filter((row) => row.outcome.startsWith("NONDETERMINISTIC"))
if (unstable.length) {
  console.error(`Not deterministic: ${unstable.map((row) => row.case).join(", ")}`)
  process.exit(1)
}

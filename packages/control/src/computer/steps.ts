import { z } from "zod"
import type { JsonObject, JsonValue } from "../json.js"
import {
  ControlIntentSchema,
  WindowTargetSchema,
  actionReceipt,
  selectRoute,
  withReceiptVerification,
  windowCapabilities,
  type ActionReceipt,
  type ControlCapabilities,
  type ControlIntent,
  type RouteDecision,
  type WindowTarget,
} from "./control-contract.js"
import {
  diffLines,
  elementLines,
  lineAddress,
  lineIdentity,
  lineToken,
  shownValue,
  windowKind,
  WindowRecordSchema,
  type LineOptions,
  type ViewDelta,
} from "./projection.js"
import { nodePlatform } from "../platform.js"

/**
 * The step primitives a computer program composes with. They run inside
 * the program worker over the same `computer.<action>` calls a program
 * makes by hand, so nothing here has authority the program lacks; they
 * exist because a click and what it revealed should be one call and one
 * turn, and a program that runs ahead should stop the moment the screen
 * is not what it assumed (docs/audits/2026-09-14, F13).
 */

export type Action = (args?: JsonObject) => Promise<JsonValue>
export type Actions = Readonly<Record<string, Action>>

export type Target = WindowTarget

const windowStateSchema = z.lazy(() => z.looseObject({ elements: z.array(z.json()) }))
const windowListSchema = z.lazy(() => z.looseObject({ windows: z.array(z.json()) }))
const jsonObjectSchema = z.lazy(() => z.record(z.string(), z.json()))
const pageRoutesSchema = z.lazy(() => z.record(
  z.string(),
  z.looseObject({ browser: z.string() })
))
/** What an action's result says about its own delivery; the rest is the window's to show. */
const RESULT_KEYS = [
  "route",
  "delivery",
  "effect",
  "mako_routes",
  "escalation",
  "fronted",
]

export interface ViewOptions extends LineOptions {
  /** Elements to request from the driver; default 400. */
  max?: number
}
export interface ActOptions {
  /** Milliseconds to wait before the first re-read; default 50. */
  settle?: number
  /**
   * Milliseconds to keep re-reading while nothing has changed. Without it
   * act ends once the window has shown no change for a second after
   * dispatch (the receipt's verification says `ended: "quiet"`); with it,
   * act keeps watching until the change or this many milliseconds after
   * the settle, exactly. A page transition in a WebKit shell took longer
   * than one settle and the empty delta cost the model a turn to look
   * again: pass `wait` for a transition known to be slow.
   */
  wait?: number
  target?: Target
  /**
   * An exact postcondition over the fresh view. When supplied, act keeps
   * observing until it is met or wait expires and records the verdict.
   */
  postcondition?: Predicate
}
export interface UntilOptions {
  /** Milliseconds before giving up; default 5000. */
  timeout?: number
  /** Milliseconds between reads; default 250. */
  every?: number
  target?: Target
}
export interface FillOptions {
  /**
   * Milliseconds to keep reading the control back, exactly. Without it
   * fill reads back for up to 1500 ms, and stops sooner once the window
   * has stayed the same for a second without showing the text.
   */
  wait?: number
  target?: Target
}
export type Predicate = (lines: string[]) => boolean
export type Expectation = boolean | Predicate

const DEFAULT_MAX = 400
const DEFAULT_SETTLE_MS = 50
/** How long a postcondition is watched for when no `wait` is given. */
const DEFAULT_WAIT_MS = 2_500
/**
 * How long after dispatch a window that has shown no change is taken to
 * have none, when the caller gave neither `wait` nor a postcondition
 * (fill: how long the window may stay the same without its text). A
 * fixed 2.5 s made every action without a visible effect cost 2.5 s. The
 * WebKit transition that outlasted a 400 ms settle is covered more than
 * twice over, and on a Mac the driver itself answers only once the
 * application's accessibility notifications have been quiet for 75 ms (up
 * to a second), so the window is read after that too.
 */
const QUIET_MS = 1_000
/**
 * Re-reads come sooner early and further apart later: the gap is a third
 * of the time since dispatch, between these bounds, so a change is seen at
 * most a third of its own delay late (plus one read) and never more than
 * 200 ms late. A fixed 250 ms grid saw a change 0 to 250 ms late however
 * early it came.
 */
const RECHECK_MIN_MS = 25
const RECHECK_MAX_MS = 200
/** What a driver says when an element has no confirm action. */
const UNSUPPORTED_CONFIRM = [
  "unsupported",
  "not supported",
  "not available",
  "not implemented",
  "-25205",
  "-25206",
]
const DEFAULT_TIMEOUT_MS = 5_000
const DEFAULT_EVERY_MS = 250
const FILL_WAIT_MS = 1_500
/**
 * How long a cached view stands in for the screen as a step's "before".
 * `state.last` outlives a program, and actions called by hand do not
 * refresh it, so a delta once reported what an earlier program changed.
 */
const BEFORE_MAX_AGE_MS = 1_500
const EXPECT_MAX_AGE_MS = 5_000

/**
 * Where the steps read the time and wait. The default is the system clock; a
 * test passes a virtual one, so its timing assertions never depend on how
 * loaded the machine is.
 */
export interface StepClock {
  now(): number
  /** Calls `fire` after `ms`; the returned function cancels it. */
  after(ms: number, fire: () => void): () => void
}

const systemClock: StepClock = {
  now: () => Date.now(),
  after: (ms, fire) => {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
}

/** The pause before the next re-read, `elapsed` ms after dispatch. */
const recheckGap = (elapsed: number) =>
  Math.min(RECHECK_MAX_MS, Math.max(RECHECK_MIN_MS, Math.round(elapsed / 3)))

export interface FillResult {
  action: "fill"
  route: "set_value"
  /** The control reads back the text. */
  confirmed: boolean
  /** The control's line after the write, when it was found. */
  line?: string
  /** The newest view; use its tokens for the next action. */
  view: string[]
  receipt: ActionReceipt
  result: JsonObject
}

export interface SubmitResult {
  action: "submit"
  /** The accessibility action that was accepted. */
  route: "confirm" | "press"
  receipt: ActionReceipt
  result: JsonObject
}

export type RouteVerdicts = ControlCapabilities

export interface ComputerHelpers {
  view(target?: Target, options?: ViewOptions): Promise<string[]>
  act(
    action: string,
    args?: JsonObject,
    options?: ActOptions
  ): Promise<
    ViewDelta & {
      action: string
      postcondition: boolean | null
      receipt: ActionReceipt
      result: JsonObject
      target: Target
      opened: JsonObject[]
      closed: JsonObject[]
    }
  >
  until(
    predicate: Predicate,
    options?: UntilOptions
  ): Promise<{ satisfied: boolean; ms: number; view: string[] }>
  expect(expectation: Expectation, message?: string): Promise<void>
  token(line: string): string
  windows(pid: number): Promise<JsonObject[]>
  fill(
    element_token: string,
    text: string,
    options?: FillOptions
  ): Promise<FillResult>
  submit(element_token: string, target?: Target): Promise<SubmitResult>
  routes(target?: Target): Promise<RouteVerdicts>
  route(intent: ControlIntent, target?: Target): Promise<RouteDecision>
}

export function computerHelpers(
  api: Actions,
  state: Record<string, JsonValue>,
  clock: StepClock = systemClock
): ComputerHelpers {
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      clock.after(Math.max(0, ms), resolve)
    })
  /** Waits `ms`, or less when `early` settles first; never leaves a timer behind. */
  const waitUnless = (ms: number, early?: Promise<unknown>) =>
    new Promise<void>((resolve) => {
      const cancel = clock.after(Math.max(0, ms), resolve)
      void early?.then(() => {
        cancel()
        resolve()
      })
    })
  const call = (name: string, args: JsonObject): Promise<JsonValue> => {
    const action = api[name]
    if (!action)
      throw new Error(
        `Unknown computer action "${name}". The reference in the tool description lists every action.`
      )
    return action(args)
  }
  const resolveTarget = (target?: Target): Target => {
    if (target) {
      const parsed = WindowTargetSchema.parse(target)
      state.target = parsed
      return parsed
    }
    const remembered = WindowTargetSchema.safeParse(state.target)
    if (!remembered.success)
      throw new Error(
        "No window is selected: pass {pid, window_id} or set state.target first (windows(pid) lists an application's document windows)."
      )
    return remembered.data
  }
  const view: ComputerHelpers["view"] = async (target, options = {}) => {
    const selected = resolveTarget(target)
    const { max, ...lineOptions } = options
    const request: JsonObject = {
      pid: selected.pid,
      window_id: selected.window_id,
      include_screenshot: false,
      max_elements: max ?? DEFAULT_MAX,
    }
    if (options.query) request.query = options.query
    const result = await call("get_window_state", request)
    const parsed = windowStateSchema.safeParse(result)
    if (!parsed.success)
      throw new Error(
        "get_window_state returned no elements array; the window may be unresolved (see the driver's degraded_reason)."
      )
    const lines = elementLines(parsed.data.elements, lineOptions)
    state.last = lines
    state.lastAt = clock.now()
    state.lastTarget = selected
    return lines
  }
  const sameTarget = (left: Target, right: Target) =>
    left.pid === right.pid && left.window_id === right.window_id
  const lastView = (
    maxAgeMs: number,
    target?: Target
  ): string[] | undefined => {
    const cached = z.array(z.string()).safeParse(state.last)
    const at = z.number().safeParse(state.lastAt)
    const rememberedTarget = WindowTargetSchema.safeParse(state.lastTarget)
    if (
      !cached.success ||
      !at.success ||
      clock.now() - at.data > maxAgeMs ||
      (target &&
        (!rememberedTarget.success ||
          !sameTarget(rememberedTarget.data, target)))
    )
      return undefined
    return cached.data
  }
  const resultOf = (raw: JsonValue): JsonObject => {
    const parsed = jsonObjectSchema.safeParse(raw)
    const result: JsonObject = {}
    if (parsed.success)
      for (const key of RESULT_KEYS)
        if (parsed.data[key] !== undefined) result[key] = parsed.data[key]
    return result
  }
  const boundArgs = (args: JsonObject, target: Target): JsonObject => {
    const pid = z.number().int().positive().safeParse(args.pid)
    const window = z.number().int().positive().safeParse(args.window_id)
    if (pid.success && pid.data !== target.pid)
      throw new Error(
        `The action names pid ${pid.data}, but the selected window belongs to pid ${target.pid}.`
      )
    if (window.success && window.data !== target.window_id)
      throw new Error(
        `The action names window ${window.data}, but the selected window is ${target.window_id}.`
      )
    return { ...args, pid: target.pid, window_id: target.window_id }
  }
  const addressOf = (
    element_token: string,
    target: Target
  ): string | undefined => {
    const line = lastView(Number.POSITIVE_INFINITY, target)?.find((entry) =>
      entry.startsWith(`${element_token} `)
    )
    return line ? lineAddress(line) : undefined
  }
  // A plain search rather than a backtracking pattern: the message is the
  // driver's, and `confirm.*unsupported` ran in polynomial time on a long
  // run of "confirm". A line names confirm (AXConfirm included), then says
  // it is unsupported.
  const unsupportedConfirm = (error: Error): boolean =>
    error.message
      .toLowerCase()
      .split(/\r\n|[\n\r\u2028\u2029]/)
      .some((line) => {
        const at = line.indexOf("confirm")
        return (
          at >= 0 &&
          UNSUPPORTED_CONFIRM.some((term) => line.includes(term, at + 7))
        )
      })
  const listWindows = async (pid: number): Promise<JsonObject[]> => {
    if (!api.list_windows) return []
    const result = await call("list_windows", { pid })
    const parsed = windowListSchema.safeParse(result)
    if (!parsed.success) return []
    // The window an agent means comes first: a titled document that is on
    // screen, largest first. Conductor lists an untitled 500×500 window
    // that is off screen before its main window, and a caller that took
    // the first row viewed an empty window.
    const ranked: { record: JsonObject; rank: number; area: number }[] = []
    for (const raw of parsed.data.windows) {
      const window = WindowRecordSchema.safeParse(raw)
      if (!window.success) continue
      const kind = windowKind(window.data)
      if (kind === "helper") continue
      const record: JsonObject = {
        window_id: window.data.window_id,
        title: window.data.title ?? "",
        kind,
      }
      const { bounds, is_on_screen } = window.data
      if (bounds) record.bounds = bounds
      if (is_on_screen !== undefined && is_on_screen !== null)
        record.is_on_screen = is_on_screen
      ranked.push({
        record,
        rank: (kind === "document" ? 2 : 0) + (is_on_screen === true ? 1 : 0),
        area: bounds ? bounds.width * bounds.height : 0,
      })
    }
    return ranked
      .sort((left, right) => right.rank - left.rank || right.area - left.area)
      .map((row) => row.record)
  }
  const readCapabilities = async (target?: Target) => {
    const selected = resolveTarget(target)
    const list = windowListSchema.safeParse(
      await call("list_windows", { pid: selected.pid })
    )
    const records = list.success
      ? list.data.windows.flatMap((raw) => {
          const window = WindowRecordSchema.safeParse(raw)
          return window.success ? [window.data] : []
        })
      : []
    const documents = records.filter(
      (window) => windowKind(window) !== "helper"
    )
    const current = records.find(
      (window) => window.window_id === selected.window_id
    )
    const pages = api.page_routes
      ? pageRoutesSchema.safeParse(await call("page_routes", {}))
      : undefined
    const page = pages?.success ? pages.data[String(selected.pid)] : undefined
    return windowCapabilities({
      platform: nodePlatform(),
      target: selected,
      documentWindows: documents.length,
      onScreen: current?.is_on_screen ?? null,
      pageBrowser: page?.browser,
    })
  }
  return {
    view,
    /**
     * The driver waits about a second after a key or click to verify it;
     * `act` reads the window while that wait runs, so a step costs the
     * longer of the two, not their sum. The action's own refusal still
     * rejects the step, at once: nothing is re-read for an action that
     * already failed.
     *
     * An action addressed by `element_token` is dispatched before anything
     * is read, whatever the age of the cached view: the driver honours
     * tokens from a window's newest snapshot only, so a read taken first
     * would make the model's own token stale. That is the view → decide →
     * act flow across two turns, and a turn is always older than the
     * freshness bound.
     */
    act: async (action, args = {}, options = {}) => {
      const selected = resolveTarget(options.target)
      const addressed = z.string().safeParse(args.element_token).success
      const dispatchedArgs = boundArgs(args, selected)
      const windowsBefore = await listWindows(selected.pid)
      const before = addressed
        ? (lastView(Number.POSITIVE_INFINITY, selected) ?? [])
        : (lastView(BEFORE_MAX_AGE_MS, selected) ?? (await view(selected)))
      const dispatchedAt = clock.now()
      const pending = call(action, dispatchedArgs)
      let settled = false
      let failed = false
      const answered = pending.then(
        () => {
          settled = true
        },
        () => {
          settled = true
          failed = true
        }
      )
      await wait(options.settle ?? DEFAULT_SETTLE_MS)
      if (failed) await pending
      const deadline = clock.now() + (options.wait ?? DEFAULT_WAIT_MS)
      // Only a call that names neither a wait nor a postcondition may end
      // on quiet; an explicit one is watched to its deadline as it always was.
      const quietBy =
        options.wait === undefined && !options.postcondition
          ? dispatchedAt + QUIET_MS
          : undefined
      // Quiet counts only once the window was read after the driver
      // answered: on a Mac that answer waits for the application's
      // accessibility notifications to go quiet.
      let readAfterAnswer = settled
      let after = await view(selected)
      let readAt = clock.now()
      let delta = diffLines(before, after)
      let postcondition = options.postcondition
        ? options.postcondition(after)
        : null
      const unmet = () =>
        options.postcondition
          ? postcondition === false
          : delta.added.length === 0 && delta.removed.length === 0
      let ended: "seen" | "quiet" | "wait" = "seen"
      while (!failed && unmet()) {
        const now = clock.now()
        // A call without a wait or postcondition ends only on quiet, and
        // only from a read taken after the driver answered: a driver slower
        // than the default wait must not end it on a read from before its
        // answer, nor report a wait the caller never gave.
        if (quietBy !== undefined) {
          if (settled && readAfterAnswer && now >= quietBy) {
            ended = "quiet"
            break
          }
        } else if (settled && now >= deadline) {
          ended = "wait"
          break
        }
        // The driver's answer wakes the next read early; once it has
        // answered, the last read lands on the quiet window's end or the
        // deadline rather than past it.
        const end = quietBy ?? deadline
        const gap = settled
          ? Math.min(recheckGap(now - dispatchedAt), Math.max(0, end - now))
          : recheckGap(now - dispatchedAt)
        await waitUnless(gap, settled ? undefined : answered)
        const answeredBeforeRead = settled
        after = await view(selected)
        readAt = clock.now()
        if (answeredBeforeRead) readAfterAnswer = true
        delta = diffLines(before, after)
        postcondition = options.postcondition
          ? options.postcondition(after)
          : null
      }
      const rawResult = await pending
      const windowsAfter = await listWindows(selected.pid)
      const idsBefore = new Set(
        windowsBefore.flatMap((window) => {
          const id = z.number().int().positive().safeParse(window.window_id)
          return id.success ? [id.data] : []
        })
      )
      const idsAfter = new Set(
        windowsAfter.flatMap((window) => {
          const id = z.number().int().positive().safeParse(window.window_id)
          return id.success ? [id.data] : []
        })
      )
      const opened = windowsAfter.filter((window) => {
        const id = z.number().int().positive().safeParse(window.window_id)
        return id.success && !idsBefore.has(id.data)
      })
      const closed = windowsBefore.filter((window) => {
        const id = z.number().int().positive().safeParse(window.window_id)
        return id.success && !idsAfter.has(id.data)
      })
      const result = resultOf(rawResult)
      const baseReceipt = actionReceipt(
        action,
        dispatchedArgs,
        selected,
        rawResult
      )
      const receipt = withReceiptVerification(baseReceipt, {
        kind: options.postcondition ? "read-back" : "observation",
        status:
          postcondition === true
            ? "confirmed"
            : delta.added.length > 0 || delta.removed.length > 0
              ? "changed"
              : "unchanged",
        ended,
        ms: Math.max(0, readAt - dispatchedAt),
      })
      return {
        action,
        postcondition,
        receipt,
        result,
        target: selected,
        opened,
        closed,
        ...delta,
      }
    },
    until: async (predicate, options = {}) => {
      const selected = resolveTarget(options.target)
      const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS
      const every = options.every ?? DEFAULT_EVERY_MS
      const started = clock.now()
      let lines = await view(selected)
      while (!predicate(lines)) {
        if (clock.now() - started >= timeout)
          return { satisfied: false, ms: clock.now() - started, view: lines }
        await wait(every)
        lines = await view(selected)
      }
      return { satisfied: true, ms: clock.now() - started, view: lines }
    },
    expect: async (expectation, message) => {
      const selected = resolveTarget()
      const lines =
        lastView(EXPECT_MAX_AGE_MS, selected) ?? (await view(selected))
      const fixed = z.boolean().safeParse(expectation)
      const met = fixed.success
        ? fixed.data
        : z
            .function({
              input: [z.array(z.string())],
              output: z.boolean(),
            })
            .parse(expectation)(lines)
      if (met) return
      throw new Error(
        `${message ?? "Expectation failed"}. The window shows:\n${lines.join("\n")}`
      )
    },
    token: lineToken,
    windows: listWindows,
    /**
     * Text into a control without a keyboard: the accessibility value
     * write, then the control read back until it shows the text. Works on
     * a backgrounded Electron, Chromium or Cocoa field and never fronts.
     */
    fill: async (element_token, text, options = {}) => {
      const selected = resolveTarget(options.target)
      const address = addressOf(element_token, selected)
      const dispatchedArgs = boundArgs(
        { element_token, value: text },
        selected
      )
      const dispatchedAt = clock.now()
      const rawResult = await call("set_value", dispatchedArgs)
      const result = resultOf(rawResult)
      const baseReceipt = actionReceipt(
        "set_value",
        dispatchedArgs,
        selected,
        rawResult
      )
      const expected = shownValue(text)
      const deadline = clock.now() + (options.wait ?? FILL_WAIT_MS)
      // An explicit wait is read back to its end; without one, a window
      // that stays the same for QUIET_MS without the text ends early. A
      // shorter window (500 ms) missed a field that showed its text later.
      const quietFor = options.wait === undefined ? QUIET_MS : undefined
      let line: string | undefined
      let lines: string[] = []
      let shown: string | undefined
      let shownSince = 0
      let readAt = dispatchedAt
      let ended: "seen" | "quiet" | "wait"
      for (;;) {
        lines = await view(selected)
        readAt = clock.now()
        line = address
          ? lines.find((entry) => lineAddress(entry) === address)
          : lines.find((entry) => entry.includes(expected))
        if (line?.includes(expected)) {
          ended = "seen"
          break
        }
        if (readAt >= deadline) {
          ended = "wait"
          break
        }
        const identity = lines.map(lineIdentity).join("\n")
        if (identity !== shown) {
          shown = identity
          shownSince = readAt
        } else if (quietFor !== undefined && readAt - shownSince >= quietFor) {
          ended = "quiet"
          break
        }
        const end =
          quietFor === undefined
            ? deadline
            : Math.min(deadline, shownSince + quietFor)
        await wait(
          Math.min(
            recheckGap(readAt - dispatchedAt),
            Math.max(0, end - readAt)
          )
        )
      }
      const confirmed = line?.includes(expected) ?? false
      const receipt = withReceiptVerification(baseReceipt, {
        kind: "read-back",
        status: confirmed ? "confirmed" : "unchanged",
        ended,
        ms: Math.max(0, readAt - dispatchedAt),
      })
      return line
        ? {
            action: "fill",
            route: "set_value",
            confirmed,
            line,
            view: lines,
            receipt,
            result,
          }
        : {
            action: "fill",
            route: "set_value",
            confirmed,
            view: lines,
            receipt,
            result,
          }
    },
    /**
     * Enter without a keyboard: the control's confirm action, or its press
     * when it has no confirm. Background, no focus change.
     */
    submit: async (element_token, target) => {
      const selected = resolveTarget(target)
      try {
        const dispatchedArgs = boundArgs(
          { element_token, action: "confirm" },
          selected
        )
        const rawResult = await call("click", dispatchedArgs)
        const result = resultOf(rawResult)
        return {
          action: "submit",
          route: "confirm",
          receipt: actionReceipt(
            "click",
            dispatchedArgs,
            selected,
            rawResult
          ),
          result,
        }
      } catch (error) {
        const parsed = z.instanceof(Error).safeParse(error)
        if (!parsed.success || !unsupportedConfirm(parsed.data)) throw error
        const dispatchedArgs = boundArgs(
          { element_token, action: "press" },
          selected
        )
        const rawResult = await call("click", dispatchedArgs)
        const result = resultOf(rawResult)
        return {
          action: "submit",
          route: "press",
          receipt: actionReceipt(
            "click",
            dispatchedArgs,
            selected,
            rawResult
          ),
          result,
        }
      }
    },
    /**
     * The routes into a window, decided before a round trip is spent on a
     * refusal: the pid keyboard is ambiguous when the application has more
     * than one document window and refused when the window is off screen;
     * a page route exists only for an application Mako launched with one.
     */
    routes: readCapabilities,
    route: async (intent, target) => {
      const selectedIntent = ControlIntentSchema.parse(intent)
      return selectRoute(selectedIntent, await readCapabilities(target))
    },
  }
}

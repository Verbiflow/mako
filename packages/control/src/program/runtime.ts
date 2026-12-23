import {
  ControlFault,
  ControlFaultSchema,
  controlFaultData,
  controlRecovery,
  type ControlFaultData,
} from "../control/fault.js"
import { existsSync } from "node:fs"
import { Worker } from "node:worker_threads"
import { z } from "zod"
import type { JsonObject, JsonValue } from "../json.js"
import {
  INLINE_IMAGE_COUNT,
  INLINE_IMAGE_BYTES,
  INLINE_TEXT_BUDGET,
  INLINE_TOTAL_BUDGET,
  spillImage,
  spillJson,
} from "./artifacts.js"
import { StepLog, StepSaySchema, type ControlSteps } from "./steps.js"

const messageSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({
    runId: z.number(),
    kind: z.literal("call"),
    id: z.number(),
    namespace: z.string(),
    command: z.record(z.string(), z.json()),
  }),
  z.object({ runId: z.number(), kind: z.literal("output"), value: z.json() }),
  z.object({ runId: z.number(), kind: z.literal("image"), value: z.json() }),
  /** A file the program wrote itself (`artifacts.save()`). */
  z.object({ runId: z.number(), kind: z.literal("file"), value: z.string() }),
  z.object({ runId: z.number(), kind: z.literal("done"), value: z.json() }),
  z.object({
    runId: z.number(),
    kind: z.literal("error"),
    message: z.string(),
    fault: ControlFaultSchema.optional(),
  }),
]))

export const PROGRAM_TIME_LIMIT_MS = 60_000
export const PROGRAM_YIELD_MS = 10_000
const MAX_RETAINED_CELLS = 8
/**
 * The program thread lives as long as its task. V8 grows a young generation it never gives back: left to itself it
 * reached 30 MB in Electron (64 MB in Node 24) after 1,500 cells while the thread's live objects stayed near 20 MB.
 * 8 MB holds it at about 6 MB for more frequent, smaller scavenges (`npm run bench:control-worker-memory`).
 */
export const PROGRAM_THREAD_LIMITS = { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 8 } as const

export const ControlProgramRequestSchema = z.lazy(() => z
  .object({
    source: z
      .string()
      .min(1)
      .max(100_000)
      .optional()
      .describe('Async JavaScript, e.g. {"source":"return 1"}.'),
    cell: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Numeric continuation ID, e.g. {"cell":1}.'),
  })
  .refine(
    (request) =>
      (request.source === undefined) !== (request.cell === undefined),
    { message: "Pass exactly one of source or cell" }
  )
  .strict())
/** Publish the XOR as well as enforcing it: Zod refinements are not JSON Schema. */
export const ControlProgramInputSchema = {
  ...z.toJSONSchema(ControlProgramRequestSchema, { io: "input" }),
  oneOf: [{ required: ["source"] }, { required: ["cell"] }],
}

export type ControlProgramRequest = z.infer<typeof ControlProgramRequestSchema>

export type ControlProgramOutput =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }

/** A state-changing call a cell made, such as "click e12", and whether it is
 * known to have finished. Reads are not effects. */
export type ControlEffect = {
  call: string
  outcome: "completed" | "unknown"
}

export function effectText(effect: ControlEffect): string {
  return effect.outcome === "unknown" ? `${effect.call} (outcome unknown)` : effect.call
}

/** What a cell that finished did, beside its printed output. `value` is its
 * JSON value when inline; one past the budget is the file in `valueArtifact`
 * instead. A cell that printed text, or returned nothing, has neither. */
export type ControlCellReport = {
  effects: ControlEffect[]
  value?: JsonValue
  valueArtifact?: { path: string; bytes: number; sha256: string }
  /** Media files the cell made, absolute (`producedMedia`): what it saved,
   * recorded, captured to a file or downloaded. */
  files?: string[]
}

/** The keys under which an action's result or arguments name a file it wrote. */
const FILE_KEYS = new Set(["path", "file", "video", "screenshot_out_file", "output_file"])
const MEDIA_FILE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|heic|tiff?|mp4|mov|m4v|webm|mkv|mp3|wav|m4a|aac|ogg|oga|flac|opus|html?|pdf)$/i
const FieldsSchema = z.lazy(() => z.record(z.string(), z.json()))
/** How much of a result `producedMedia` walks. */
const MAX_WALK = 400

/** The media files an action's arguments and result name as written: a
 * recording's video, a screenshot's out file, a download. Absolute paths
 * only, so nothing is guessed against a folder. */
export function producedMedia(command: JsonObject, result: JsonValue): string[] {
  const found: string[] = []
  let walked = 0
  const walk = (value: JsonValue | undefined, key?: string, depth = 0) => {
    if (value === undefined || value === null || walked++ > MAX_WALK || depth > 5) return
    const text = z.string().safeParse(value)
    if (text.success) {
      if (key && FILE_KEYS.has(key) && text.data.startsWith("/") && MEDIA_FILE.test(text.data) && !found.includes(text.data)) found.push(text.data)
      return
    }
    if (Array.isArray(value)) for (const item of value) walk(item, key, depth + 1)
    else {
      const fields = FieldsSchema.safeParse(value)
      if (fields.success) for (const [name, item] of Object.entries(fields.data)) walk(item, name, depth + 1)
    }
  }
  walk(command.screenshot_out_file, "screenshot_out_file")
  walk(result)
  return found
}

export interface ControlProgramExecution {
  yield?: boolean
  mode?: "script" | "repl"
  timeoutMs?: number
  /** Called once, before the output resolves, when the cell finishes. A failed
   * cell's effects are on its ControlProgramError instead. */
  report?(cell: ControlCellReport): void
  /** Called as each call the cell makes starts and settles, with all its steps so far (`StepLog`). */
  steps?(steps: ControlSteps): void
}

/** Keep already-emitted evidence when a later statement fails, times out or
 * is cancelled. It reads as its cause's fault, so fault-only callers are unchanged. */
export class ControlProgramError extends Error {
  readonly code?: string
  readonly outcome?: ControlFaultData["outcome"]
  /** The cell's state-changing calls that ran before it failed. */
  constructor(
    readonly output: ControlProgramOutput[],
    readonly cause: Error,
    readonly effects: readonly ControlEffect[] = []
  ) {
    super(cause.message)
    this.name = "ControlProgramError"
    const fault = controlFaultData(cause)
    if (fault) {
      this.code = fault.code
      this.outcome = fault.outcome
    }
  }
}

const OUTCOME_TEXT = {
  "not-dispatched": "nothing dispatched",
  rejected: "rejected",
  unknown: "outcome unknown",
} as const satisfies Record<ControlFaultData["outcome"], string>

/** How an agent reads a failed cell: one line naming the fault, then what the
 * cell had already changed, when anything. A plain script error reads as JS. */
export function programErrorText(cause: unknown): string {
  const thrown = cause instanceof ControlProgramError ? cause.cause : cause
  const fault = controlFaultData(thrown)
  const message = thrown instanceof Error ? thrown.message : String(thrown)
  const lines = [fault ? `Error ${fault.code} (${OUTCOME_TEXT[fault.outcome]}): ${message}` : `Error: ${message}`]
  const effects = cause instanceof ControlProgramError ? cause.effects : []
  const recovery = fault && controlRecovery(fault)
  if (effects.length) {
    const next = recovery?.next === "stop" ? "Stop here. Do not rerun the cell." : "Observe before acting again; do not rerun the cell."
    lines.push(`Before failing, this cell ran: ${effects.map(effectText).join(", ")}. ${next}`)
  } else if (recovery?.next === "stop") {
    lines.push("Stop here. Do not rerun the cell.")
  } else if (recovery?.dispatch === "unknown") {
    lines.push("Do not repeat the action. Check the exact target to see what happened.")
  }
  return lines.join("\n")
}

export interface ControlProgramFault {
  code: "cancelled" | "timed-out"
  message: string
  outcome: "unknown"
}

export interface ControlProgramOptions {
  /** The object programs are written against and whose helpers they get. */
  namespace: string
  actions: readonly string[]
  /**
   * Further objects a program may call, by name: the computer server
   * lends programs the `browser` object for an application's page route.
   */
  extra?: Readonly<Record<string, readonly string[]>>
  /** Where results past the inline budget are written whole. */
  artifacts: string
  /** Model instructions emitted only by the REPL, refreshed after worker reset. */
  replDocumentation?: string
  call(
    command: JsonObject,
    signal: AbortSignal,
    namespace: string
  ): Promise<JsonValue>
  image(value: JsonValue): ControlProgramOutput[]
  /** A short name for a call that may have changed something, such as
   * "click e12"; undefined for reads. Named in a failed cell's error. */
  effect?(command: JsonObject, namespace: string): string | undefined
  /** A short name for any call, a read too ("screenshot"), as a running cell's steps name it. */
  step?(command: JsonObject, namespace: string): string
  fault(detail: ControlProgramFault): Error
  /** Test override; production cells yield after ten seconds. */
  yieldAfterMs?: number
}

interface ProgramCell {
  promise: Promise<ControlProgramOutput[]>
  settled: boolean
}

/**
 * Runs trusted local control programs away from the host's event loop.
 *
 * Authority stays in the adapter: every requested action crosses back into
 * the host, where the browser or computer owner validates identity, policy,
 * arguments, and cancellation before dispatch. Output is never cut: a value
 * past the inline budget is written to an artifact file and the result
 * carries its receipt (`control-artifacts.ts`).
 */
export class ControlProgramRuntime {
  private sequence = 0
  private worker?: Worker
  private tail: Promise<void> = Promise.resolve()
  private readonly stopping = new AbortController()
  private readonly options: ControlProgramOptions
  private readonly cells = new Map<number, ProgramCell>()
  /** A worker replaced after a timeout keeps this, so it does not reprint the docs. */
  private documentationDelivered = false

  constructor(options: ControlProgramOptions) {
    this.options = options
  }

  run(source: string, signal: AbortSignal, options: ControlProgramExecution = {}): Promise<ControlProgramOutput[]> {
    if (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > PROGRAM_TIME_LIMIT_MS))
      return Promise.reject(new ControlFault("invalid-request", `Program timeout must be an integer from 1 to ${PROGRAM_TIME_LIMIT_MS} milliseconds.`, "not-dispatched"))
    const retained = this.cells.keys().next().value
    if (retained !== undefined)
      return Promise.reject(
        new ControlFault(
          "cell-pending",
          `Control cell ${String(retained)} must be collected before another program starts. Call this same exec tool with ${JSON.stringify({ cell: retained })}.`,
          "not-dispatched"
        )
      )
    const active = AbortSignal.any([signal, this.stopping.signal])
    const cellId = ++this.sequence
    const result = this.tail.then(() => {
      active.throwIfAborted()
      return this.execute(source, active, cellId, options)
    })
    this.tail = result.then(
      () => undefined,
      () => undefined
    )
    if (options.yield === false) return result
    return new Promise((resolve, reject) => {
      let yielded = false
      const timer = setTimeout(() => {
        yielded = true
        this.retainCell(cellId, result)
        resolve([
          {
            type: "text",
            text: JSON.stringify({
              cell: cellId,
              status: "running",
              wait: `Call this same exec tool with ${JSON.stringify({ cell: cellId })} to collect this program. Do not resubmit its source.`,
            }),
          },
        ])
      }, this.options.yieldAfterMs ?? PROGRAM_YIELD_MS)
      void result.then(
        (output) => {
          if (yielded) return
          clearTimeout(timer)
          resolve(output)
        },
        (error) => {
          if (yielded) return
          clearTimeout(timer)
          reject(error)
        }
      )
    })
  }

  wait(cellId: number, signal: AbortSignal): Promise<ControlProgramOutput[]> {
    signal.throwIfAborted()
    const cell = this.cells.get(cellId)
    if (!cell)
      return Promise.reject(
        new ControlFault(
          "cell-not-found",
          `Control cell ${String(cellId)} is not retained; it was already collected or belongs to another MCP client. No program was started. Check the original result or client before considering another mutation.`,
          "not-dispatched"
        )
      )
    return new Promise((resolve, reject) => {
      const abort = () => {
        signal.removeEventListener("abort", abort)
        reject(
          this.options.fault({
            code: "cancelled",
            message:
              "Stopped waiting for the control cell. The cell may still complete; wait for the same cell before starting another mutation.",
            outcome: "unknown",
          })
        )
      }
      signal.addEventListener("abort", abort, { once: true })
      void cell.promise.then(
        (output) => {
          signal.removeEventListener("abort", abort)
          // An abandoned wait never consumes the eventual action receipt.
          if (signal.aborted) return
          this.cells.delete(cellId)
          resolve(output)
        },
        (error) => {
          signal.removeEventListener("abort", abort)
          // An abandoned wait never consumes the eventual action receipt.
          if (signal.aborted) return
          this.cells.delete(cellId)
          reject(error)
        }
      )
    })
  }

  private retainCell(
    cellId: number,
    promise: Promise<ControlProgramOutput[]>
  ): void {
    while (this.cells.size >= MAX_RETAINED_CELLS) {
      const settled = [...this.cells].find(([, cell]) => cell.settled)
      if (!settled)
        throw new Error(
          "Too many control cells are still running; wait for one before starting another."
        )
      this.cells.delete(settled[0])
    }
    const cell: ProgramCell = { promise, settled: false }
    this.cells.set(cellId, cell)
    void promise.then(
      () => {
        cell.settled = true
      },
      () => {
        cell.settled = true
      }
    )
  }

  private execute(
    source: string,
    signal: AbortSignal,
    runId: number,
    execution: ControlProgramExecution
  ): Promise<ControlProgramOutput[]> {
    const compiled = new URL("./worker.js", import.meta.url)
    if (!this.worker) {
      const created = new Worker(
        existsSync(compiled) ? compiled : new URL("./worker.ts", import.meta.url),
        { env: {}, resourceLimits: PROGRAM_THREAD_LIMITS }
      )
      // A timer or abandoned promise can fail after a cell returned. Per-run
      // listeners have gone by then; an unhandled Worker error would otherwise
      // kill the desktop session owner, taking its targets and recordings too.
      // Invalidate only this worker. The next call recreates bindings/docs while
      // the shared control session remains alive; nothing is replayed.
      const invalidate = () => {
        if (this.worker === created) this.worker = undefined
      }
      created.on("error", invalidate)
      created.once("exit", invalidate)
      this.worker = created
    }
    const worker = this.worker
    const controller = new AbortController()
    const active = AbortSignal.any([signal, controller.signal])
    const { artifacts, namespace } = this.options
    return new Promise((resolve, reject) => {
      // Blocks keep their order; a spilled block is a pending receipt.
      const output: Array<
        ControlProgramOutput | Promise<ControlProgramOutput>
      > = []
      let unsaved = false
      let inlineText = 0
      let inlineImages = 0
      let inlineImageBytes = 0
      let finished = false
      const effects: ControlEffect[] = []
      const files = new Set<string>()
      let returned: Pick<ControlCellReport, "value"> | Promise<Pick<ControlCellReport, "valueArtifact">> = {}
      const unfinished = new Map<number, { command: JsonObject; namespace: string }>()
      const steps = execution.steps ? new StepLog() : undefined
      const stepped = (change: (log: StepLog) => void) => {
        if (!steps || !execution.steps) return
        change(steps)
        execution.steps(steps.snapshot())
      }
      const stepName = (call: { command: JsonObject; namespace: string }) => {
        try {
          return this.options.step?.(call.command, call.namespace) ?? String(call.command.action)
        } catch {
          return String(call.command.action)
        }
      }
      const effect = (call: { command: JsonObject; namespace: string }) => {
        try {
          return this.options.effect?.(call.command, call.namespace)
        } catch {
          return String(call.command.action)
        }
      }
      /**
       * A program's own rejection (`retainWorker`) leaves the worker and its
       * `state` in place: the worker reported it in order and is idle. Only
       * a timeout, a cancellation or a worker fault terminates the worker,
       * because then nothing about its state is known.
       */
      const finish = (error?: Error, retainWorker = false) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        signal.removeEventListener("abort", abort)
        worker.removeListener("message", message)
        worker.removeListener("error", failed)
        worker.removeListener("exit", exited)
        controller.abort()
        if (error) {
          if (!retainWorker) {
            this.worker = undefined
            void worker.terminate()
          }
          for (const call of unfinished.values()) {
            const name = effect(call)
            if (name) effects.push({ call: name, outcome: "unknown" })
          }
          void Promise.all(output).then(blocks => reject(new ControlProgramError(blocks, error, effects)), reject)
        } else
          Promise.all([Promise.all(output), returned]).then(([blocks, value]) => {
            if (unsaved) {
              reject(new ControlProgramError(blocks, new Error("A control output artifact could not be saved."), effects))
              return
            }
            execution.report?.({ effects, ...value, ...files.size && { files: [...files] } })
            resolve(blocks)
          }, reject)
      }
      const receipt = (pending: Promise<{ artifact: true }>) =>
        pending.then((value): ControlProgramOutput => ({
          type: "text",
          text: JSON.stringify(value),
        }), (): ControlProgramOutput => {
          // Keep the original fault and earlier effects even if storage failed before the cell finished.
          unsaved = true
          return { type: "text", text: "Output artifact unavailable." }
        })
      /** Returns the file a value past the inline budget was written to. */
      const appendText = (label: string, value: JsonValue) => {
        // An agent reads logged REPL strings as text, as console.log prints
        // them. CLI programs and results keep one JSON value per block.
        const logged = execution.mode === "repl" && label === "log" ? z.string().safeParse(value).data : undefined
        const text = logged ?? JSON.stringify(value)
        const bytes = Buffer.byteLength(text)
        if (
          bytes >= INLINE_TEXT_BUDGET ||
          inlineText + bytes > INLINE_TOTAL_BUDGET
        ) {
          const spilled = spillJson(artifacts, `${namespace}-${label}`, value)
          output.push(receipt(spilled))
          return spilled
        }
        inlineText += bytes
        output.push({ type: "text", text })
        return undefined
      }
      const appendImage = (block: ControlProgramOutput) => {
        if (block.type === "text") {
          output.push(block)
          return
        }
        if (inlineImages >= INLINE_IMAGE_COUNT || inlineImageBytes + block.data.length > INLINE_IMAGE_BYTES) {
          output.push(
            receipt(
              spillImage(
                artifacts,
                `${namespace}-image`,
                block.data,
                block.mimeType
              )
            )
          )
          return
        }
        inlineImages += 1
        inlineImageBytes += block.data.length
        output.push(block)
      }
      const failed = (error: Error) => finish(error)
      const exited = () =>
        finish(
          new Error(
            "Control script worker exited. Its last action may have completed."
          )
        )
      const message = (raw: JsonValue) => {
        const parsed = messageSchema.safeParse(raw)
        if (!parsed.success) {
          finish(new Error("Control script returned an invalid message"))
          return
        }
        const value = parsed.data
        if (value.runId !== runId || finished) return
        if (value.kind === "call") {
          // What the action says it does is the person's to read (its step), never the call's own argument.
          const { say, ...command } = value.command
          const call = { ...value, command }
          unfinished.set(value.id, call)
          stepped((log) => log.start(value.id, stepName(call), StepSaySchema.safeParse(say).data))
          void Promise.resolve()
            .then(() =>
              this.options.call(command, active, value.namespace)
            )
            .then(
              (result) => {
                if (finished) return
                unfinished.delete(value.id)
                stepped((log) => log.settle(value.id, true))
                const name = effect(call)
                if (name) effects.push({ call: name, outcome: "completed" })
                for (const path of producedMedia(command, result)) files.add(path)
                worker.postMessage({
                  kind: "reply",
                  id: value.id,
                  value: result,
                })
              },
              (error) => {
                if (finished) return
                unfinished.delete(value.id)
                stepped((log) => log.settle(value.id, false))
                const fault = controlFaultData(error)
                const name = (fault?.outcome ?? "unknown") === "unknown" ? effect(call) : undefined
                if (name) effects.push({ call: name, outcome: "unknown" })
                worker.postMessage({
                  kind: "reply",
                  id: value.id,
                  fault,
                  error: error instanceof Error ? error.message : String(error),
                })
              }
            )
        } else if (value.kind === "output") appendText("log", value.value)
        else if (value.kind === "file") {
          if (MEDIA_FILE.test(value.value)) files.add(value.value)
        }
        else if (value.kind === "image") {
          try {
            for (const block of this.options.image(value.value))
              appendImage(block)
          } catch (error) {
            finish(
              error instanceof Error
                ? error
                : new Error("Control script returned an invalid image")
            )
          }
        } else if (value.kind === "error")
          finish(
            value.fault
              ? new ControlFault(
                  value.fault.code,
                  value.message,
                  value.fault.outcome
                )
              : new Error(value.message),
            true
          )
        else {
          if (value.value !== null) {
            const spilled = appendText("result", value.value)
            returned = spilled
              ? spilled.then(({ path, bytes, sha256 }) => ({ valueArtifact: { path, bytes, sha256 } }), () => ({}))
              : { value: value.value }
          }
          finish()
        }
      }
      const abort = () =>
        finish(
          this.options.fault({
            code: "cancelled",
            message:
              "Script cancelled. The worker was stopped; observe any dispatched control action before retrying.",
            outcome: "unknown",
          })
        )
      const timer = setTimeout(
        () =>
          finish(
            this.options.fault({
              code: "timed-out",
              message: `Script exceeded ${(execution.timeoutMs ?? PROGRAM_TIME_LIMIT_MS) / 1000} seconds. Observe before retrying; script state was reset.`,
              outcome: "unknown",
            })
          ),
        execution.timeoutMs ?? PROGRAM_TIME_LIMIT_MS
      )
      signal.addEventListener("abort", abort, { once: true })
      worker.on("message", message)
      worker.once("error", failed)
      worker.once("exit", exited)
      const repl = execution.mode === "repl"
      const introduce = repl && !this.documentationDelivered
      if (repl) this.documentationDelivered = true
      worker.postMessage({
        kind: "run",
        runId,
        source,
        mode: execution.mode ?? "script",
        documentation: this.options.replDocumentation,
        introduce,
        namespace,
        actions: this.options.actions,
        extra: this.options.extra ?? {},
        artifacts,
      })
    })
  }

  /** Serialized with both interfaces. Target ownership stays in the session. */
  reset(signal: AbortSignal): Promise<void> {
    if (this.cells.size)
      return Promise.reject(new ControlFault("cell-pending", "Collect the pending CLI program before resetting bindings.", "not-dispatched"))
    const result = this.tail.then(async () => {
      signal.throwIfAborted()
      this.stopping.signal.throwIfAborted()
      await this.worker?.terminate()
      this.worker = undefined
      this.documentationDelivered = false
    })
    this.tail = result.catch(() => {})
    return result
  }

  async close(): Promise<void> {
    this.stopping.abort()
    await this.tail
    await this.worker?.terminate()
    this.worker = undefined
    this.cells.clear()
  }
}

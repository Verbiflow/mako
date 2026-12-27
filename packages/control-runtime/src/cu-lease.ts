import type { ChildProcessWithoutNullStreams } from "node:child_process"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"
import { ControlFault } from "@mako/control/control"
import { z } from "zod"
import type { ComputerDriverCallOptions, ComputerDriverClient, ComputerDriverResult } from "./computer-driver-client.js"
import { CuWorker, type CuPress, type CuWindow } from "./cu-worker.js"
import type { JsonObject } from "./json.js"

const text = z.string().min(1).max(4096).refine(value => !value.includes("\0") && Buffer.from(value).toString() === value)
const stamp = z.bigint().positive().max(0xffffffffffffffffn)
const binding = z.lazy(() => z.strictObject({
  pid: z.int().positive().max(0x7fffffff), windowId: z.int().positive(), title: text,
  birthTicks: stamp, lifetime: stamp,
}))
const press = z.lazy(() => z.strictObject({ button: text, label: text, before: text, after: text }).refine(value => value.before !== value.after))
const target = { pid: z.int().positive(), window_id: z.int().positive() }
const read = z.lazy(() => z.strictObject({ ...target, max_elements: z.int().positive().optional(), include_screenshot: z.literal(false).optional() }))
const click = z.lazy(() => z.strictObject({ ...target, element_token: z.string() }))

/** Host capabilities only. The caller owns the trusted distribution and local device authority. */
export interface CuGrant {
  /** The trusted launcher may only supply a synthetic adapter with no desktop access. */
  scope: "synthetic"
  target: CuWindow
  launchPinnedWorker: () => ChildProcessWithoutNullStreams
  /** Synchronously check current approval, device ownership, target lifetime and pause/stop state. */
  active: (task: string, target: Readonly<CuWindow>, action?: Readonly<CuPress>) => boolean
  /** Atomically and durably consume the one approval before delivery. Never clear it on transport loss. */
  input?: { action: CuPress; consume: () => boolean }
}

function refuse(): never {
  throw new ControlFault("cu-unavailable", "No active CU grant for this operation and observation. Nothing was sent.", "not-dispatched")
}

/** In-process only. A lease can be claimed once and never reconnects after transport loss. */
export class CuLease implements ComputerDriverClient {
  readonly target
  private readonly action
  private readonly stopped = new AbortController()
  private worker?: CuWorker
  private claimed = false
  private busy = false
  private consumed = false
  private snapshot = 0
  private observed?: { token: string; generation: bigint }

  constructor(readonly task: string, private readonly grant: CuGrant) {
    // OPEN_EXACT_V1 can validate a native ID while the accessibility provider resolves
    // another window. No desktop adapter is admitted until it proves that mapping at use.
    if (grant.scope !== "synthetic") refuse()
    this.target = Object.freeze(binding.parse(grant.target))
    this.action = grant.input && Object.freeze(press.parse(grant.input.action))
  }

  claim(task: string, environment?: NodeJS.ProcessEnv) {
    if (task !== this.task || this.claimed || this.stopped.signal.aborted) refuse()
    if (this.action && (!environment?.MAKO_CONTROL_URL || !environment.MAKO_CONTROL_TOKEN)) refuse()
    this.claimed = true
    return this
  }

  async listTools(): Promise<Tool[]> {
    const properties = { pid: { type: "integer" }, window_id: { type: "integer" } }
    const tools: Tool[] = [{ name: "get_window_state", inputSchema: { type: "object", properties } }]
    if (this.action) tools.push({ name: "click", inputSchema: { type: "object", properties: { ...properties, element_token: { type: "string" } } } })
    return tools
  }

  assertTarget(args: JsonObject) {
    if (args.pid !== this.target.pid || args.window_id !== this.target.windowId) refuse()
  }

  private check(signal: AbortSignal, action?: CuPress) {
    if (!this.claimed || signal.aborted || this.grant.active(this.task, this.target, action) !== true || signal.aborted) refuse()
  }

  async callTool(name: string, args: JsonObject, options: ComputerDriverCallOptions = {}): Promise<ComputerDriverResult> {
    const signal = options.signal ? AbortSignal.any([this.stopped.signal, options.signal]) : this.stopped.signal
    this.assertTarget(args)
    if (this.busy) refuse()
    this.busy = true
    let sent = false
    try {
      const observed = this.observed
      this.observed = undefined
      if (name === "get_window_state" && read.safeParse(args).success) {
        this.check(signal)
        if (!this.worker) {
          this.worker = new CuWorker(this.grant.launchPinnedWorker())
          this.check(signal)
          await this.worker.open(this.target, signal)
        }
        this.check(signal)
        const { elements, generation } = await this.worker.observe(signal)
        this.check(signal)
        if (++this.snapshot > 0xffffffff) refuse()
        const snapshot = "s" + this.snapshot.toString(16).padStart(8, "0")
        const action = this.action
        const matches = action && !this.consumed ? elements.filter(e => e.role === "button" && e.name === action.button) : []
        const rows = elements.slice(0, Number(args.max_elements ?? elements.length)).map(({ role, name: label, value }, index) => {
          const row: JsonObject = { role, label }
          if (value !== undefined) row.value = value
          if (matches.length === 1 && matches[0] === elements[index]) {
            const token = snapshot + ":" + index
            this.observed = { token, generation }
            row.element_token = token
          }
          return row
        })
        return { content: [], structuredContent: {
          pid: this.target.pid, window_id: this.target.windowId, snapshot_id: snapshot,
          elements: rows, total_element_count: elements.length, generation: String(generation),
        } }
      }
      if (name !== "click" || !click.safeParse(args).success || !this.worker || !this.action || this.consumed ||
          !observed || observed.token !== args.element_token) refuse()
      this.check(signal, this.action)
      this.consumed = true
      if (this.grant.input?.consume() !== true) refuse()
      this.check(signal, this.action)
      sent = true
      await this.worker.press(observed.generation, this.action, signal)
      this.check(signal, this.action)
      return { content: [], structuredContent: { verified: 1 } }
    } catch {
      this.stop()
      if (sent) throw new ControlFault("cu-unconfirmed", "The press may have happened. Do not repeat it.", "unknown")
      refuse()
    } finally {
      this.busy = false
    }
  }

  onClose(listener: () => void) {
    this.stopped.signal.addEventListener("abort", listener, { once: true })
  }

  stop() {
    this.stopped.abort()
    this.worker?.close()
  }

  async close() {
    this.stop()
  }
}

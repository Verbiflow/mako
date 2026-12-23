/**
 * What a long-lived Local Control worker holds as its task runs cells: the worker process's resident memory, each of
 * its isolates' heaps (the session's main isolate and the program thread), what lives outside them (external memory
 * and ArrayBuffers), and the garbage collections and CPU it spends per 1,000 cells.
 *
 * The worker is started the way the host starts one (`ControlSessions` over a `ControlWorkers` pool), with only an
 * inspector added, and read through that inspector: the program thread through Node's worker domain. Nothing in the
 * worker is changed to be measured.
 *
 *   npm run bench:control-worker-memory [-- --cells 1500] [--every 250] [--snapshot <dir>] [--out results.json]
 *   [--electron]  the worker on Electron's Node, as the app runs it ([--heavy] screenshot-sized values)
 *   [--budget]  on Electron, fails when a reading is over scripts/control-worker-memory-budget.json: the young
 *               generations and heaps after the last cell, and the collections per 1,000 cells, which a tighter cap
 *               would raise (`npm run test:control-worker-memory`)
 */
import { execFileSync } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { performance } from "node:perf_hooks"
import { parseArgs } from "node:util"
import WebSocket from "ws"
import { z } from "zod"
import type { JsonObject } from "@mako/control"
import { ControlWorkers, startDesktopControlSession } from "@mako/control-runtime/session"
import { ControlSessions } from "@mako/host/control/sessions"

const { values } = parseArgs({
  options: {
    cells: { type: "string", default: "1500" },
    every: { type: "string", default: "250" },
    snapshot: { type: "string" },
    out: { type: "string" },
    budget: { type: "boolean", default: false },
    heavy: { type: "boolean", default: false },
    /** Run the worker on Electron's Node, as the app does, rather than this Node. */
    electron: { type: "boolean", default: false },
    /** macOS: write the worker's `vmmap --summary` at the first and last reading into this folder. */
    vmmap: { type: "string" },
    /** Extra Node or V8 flags for the worker process, to compare a setting before it ships. */
    "worker-flag": { type: "string", multiple: true, default: [] },
  },
})
const cells = z.coerce.number().int().positive().parse(values.cells)
const every = z.coerce.number().int().positive().parse(values.every)
const MB = 1024 * 1024
const round = (value: number) => Math.round(value * 10) / 10

/** What the inspector sends: the answer to a request, by its id, or an event. */
const InspectorMessageSchema = z.object({
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.json()).optional(),
  result: z.json().optional(),
  error: z.object({ message: z.string() }).optional(),
})
const EvaluatedSchema = z.object({ result: z.object({ value: z.json().optional() }), exceptionDetails: z.json().optional() })
const ThreadAnswerSchema = z.object({ id: z.number(), result: EvaluatedSchema })
const AttachedSchema = z.object({ sessionId: z.string(), workerInfo: z.object({ url: z.string() }) })
const SessionSchema = z.object({ sessionId: z.string() })
const ReceivedSchema = z.object({ message: z.string() })
const ChunkSchema = z.object({ chunk: z.string() })
const AnySchema = z.json().optional()

/** One inspector connection; the program thread is reached through it (`NodeWorker`). */
class Inspector {
  private id = 0
  private readonly waiting = new Map<number, (reply: z.infer<typeof InspectorMessageSchema>) => void>()
  private readonly listeners: Array<(method: string, params: JsonObject) => void> = []
  private constructor(private readonly socket: WebSocket) {
    socket.on("message", (raw: Buffer) => {
      const message = InspectorMessageSchema.parse(JSON.parse(raw.toString()))
      if (message.id !== undefined) {
        this.waiting.get(message.id)?.(message)
        this.waiting.delete(message.id)
      } else if (message.method) for (const listener of this.listeners) listener(message.method, message.params ?? {})
    })
  }

  static async open(url: string): Promise<Inspector> {
    const socket = new WebSocket(url, { perMessageDeflate: false, maxPayload: 2 ** 31 })
    await new Promise((resolve, reject) => {
      socket.once("open", resolve)
      socket.once("error", reject)
    })
    return new Inspector(socket)
  }

  on(listener: (method: string, params: JsonObject) => void): void {
    this.listeners.push(listener)
  }

  send<T>(method: string, schema: z.ZodType<T>, params: JsonObject = {}): Promise<T> {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (reply) => {
        if (reply.error) reject(new Error(`${method}: ${reply.error.message}`))
        else resolve(schema.parse(reply.result))
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  close(): void {
    this.socket.close()
  }
}

/** Evaluates in the worker's main isolate, or in the program thread through its inspector session. */
class WorkerProbe {
  private thread: string | undefined
  private threadId = 0
  private readonly threadWaiting = new Map<number, (answer: z.infer<typeof EvaluatedSchema>) => void>()
  private chunks: string[] = []
  constructor(private readonly inspector: Inspector) {
    inspector.on((method, params) => {
      if (method === "NodeWorker.attachedToWorker") {
        const attached = AttachedSchema.parse(params)
        if (!attached.workerInfo.url.includes("program/worker")) return
        this.thread = attached.sessionId
        void this.inThread(GC_COUNTER, AnySchema)
      } else if (method === "NodeWorker.detachedFromWorker") {
        if (SessionSchema.parse(params).sessionId === this.thread) this.thread = undefined
      } else if (method === "NodeWorker.receivedMessageFromWorker") {
        const answer = ThreadAnswerSchema.safeParse(JSON.parse(ReceivedSchema.parse(params).message))
        if (!answer.success) return
        this.threadWaiting.get(answer.data.id)?.(answer.data.result)
        this.threadWaiting.delete(answer.data.id)
      } else if (method === "HeapProfiler.addHeapSnapshotChunk") this.chunks.push(ChunkSchema.parse(params).chunk)
    })
  }

  async start(): Promise<void> {
    await this.inspector.send("Runtime.enable", AnySchema)
    await this.main(GC_COUNTER, AnySchema)
    await this.inspector.send("NodeWorker.enable", AnySchema, { waitForDebuggerOnStart: false })
  }

  async main<T>(expression: string, schema: z.ZodType<T>): Promise<T> {
    const evaluated = await this.inspector.send("Runtime.evaluate", EvaluatedSchema, { expression, returnByValue: true, awaitPromise: true })
    if (evaluated.exceptionDetails) throw new Error(`main isolate: ${JSON.stringify(evaluated.exceptionDetails)}`)
    return schema.parse(evaluated.result.value)
  }

  /** Undefined while there is no program thread, or when it doesn't answer within 5 s. */
  async inThread<T>(expression: string, schema: z.ZodType<T>): Promise<T | undefined> {
    const sessionId = this.thread
    if (!sessionId) return undefined
    const id = ++this.threadId
    const answered = new Promise<z.infer<typeof EvaluatedSchema>>((resolve) => this.threadWaiting.set(id, resolve))
    void this.inspector.send("NodeWorker.sendMessageToWorker", AnySchema, {
      sessionId,
      message: JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }),
    })
    const late = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5_000).unref())
    const evaluated = await Promise.race([answered, late])
    return evaluated && !evaluated.exceptionDetails ? schema.parse(evaluated.result.value) : undefined
  }

  async snapshot(path: string): Promise<void> {
    this.chunks = []
    await this.inspector.send("HeapProfiler.enable", AnySchema)
    await this.inspector.send("HeapProfiler.takeHeapSnapshot", AnySchema, { reportProgress: false })
    await writeFile(path, this.chunks.join(""))
    this.chunks = []
  }
}

/** Counts each isolate's collections from its own `gc` performance entries, from when it is installed. */
const GC_COUNTER = `(() => {
  if (globalThis.__benchGc) return true
  const { PerformanceObserver, constants } = process.getBuiltinModule("node:perf_hooks")
  const gc = globalThis.__benchGc = { minor: 0, major: 0, other: 0, ms: 0, majorFlags: {} }
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const kind = entry.detail?.kind
      if (kind === constants.NODE_PERFORMANCE_GC_MINOR) gc.minor++
      else if (kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
        gc.major++
        gc.majorFlags[entry.detail.flags] = (gc.majorFlags[entry.detail.flags] ?? 0) + 1
      }
      else gc.other++
      gc.ms += entry.duration
    }
  }).observe({ entryTypes: ["gc"] })
  return true
})()`

/** One isolate's reading: its heap as V8 sees it, and its collections so far. */
const ISOLATE = `(() => {
  const v8 = process.getBuiltinModule("node:v8")
  const heap = v8.getHeapStatistics()
  const spaces = Object.fromEntries(v8.getHeapSpaceStatistics().map((space) => [space.space_name, space.space_size]))
  return { total: heap.total_heap_size, used: heap.used_heap_size, external: heap.external_memory, malloced: heap.malloced_memory, spaces, gc: { ...globalThis.__benchGc } }
})()`
const PROCESS = `(() => ({ memory: process.memoryUsage(), cpu: process.cpuUsage() }))()`

const IsolateSchema = z.object({
  total: z.number(), used: z.number(), external: z.number(), malloced: z.number(),
  spaces: z.record(z.string(), z.number()),
  gc: z.object({ minor: z.number(), major: z.number(), other: z.number(), ms: z.number(), majorFlags: z.record(z.string(), z.number()) }),
})
const ProcessSchema = z.object({
  memory: z.object({ rss: z.number(), heapTotal: z.number(), heapUsed: z.number(), external: z.number(), arrayBuffers: z.number() }),
  cpu: z.object({ user: z.number(), system: z.number() }),
})

/** The cells a task runs, in turn: a value, a status read, a page-sized text and a kept state. */
const WORKLOAD = [
  "1+1",
  "await control.status()",
  "'x'.repeat(20_000)",
  "state.seen = (state.seen ?? 0) + 1; state.seen",
]

// --heavy: every fourth cell returns a screenshot-sized value (1.5 MB), as a task that looks at pages does.
if (values.heavy) WORKLOAD[2] = "'x'.repeat(1_500_000)"

let inspectorUrl: ((url: string) => void) | undefined
const inspectorReady = new Promise<string>((resolve) => { inspectorUrl = resolve })
// The budget is Electron's: its V8 (pointer compression, its own young-generation sizes) is what the app's workers run.
const executable = values.electron || values.budget ? z.string().parse((await import("electron")).default) : undefined
const workers = new ControlWorkers({
  spare: false,
  ...executable && { executable },
  execArgv: ["--inspect=127.0.0.1:0", ...values["worker-flag"]],
  onSpawn: (child) => {
    let text = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      text += chunk.toString()
      const found = /ws:\/\/[^\s]+/.exec(text)
      if (found) inspectorUrl?.(found[0])
    })
  },
})
const sessions = new ControlSessions(async () => undefined, startDesktopControlSession, workers)
const binding = "bench-memory"
const readings: object[] = []
/** What the budget holds: the heaps after the last cell, and the collections and CPU over the whole run. */
const summary = new Map<string, number>()
let inspector: Inspector | undefined
try {
  await sessions.start(binding)
  const run = async (code: string) => {
    const result = await sessions.request(binding, { method: "js", code }, AbortSignal.timeout(30_000))
    if (JSON.stringify(result).includes("\"isError\":true")) throw new Error(`cell failed: ${code}: ${JSON.stringify(result).slice(0, 400)}`)
  }
  await run("1+1")
  const url = await Promise.race([inspectorReady, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the worker printed no inspector address")), 20_000).unref())])
  inspector = await Inspector.open(url)
  const probe = new WorkerProbe(inspector)
  await probe.start()
  // The program thread was made by the first cell, before the worker domain was on: a second makes no new one, so
  // wait for the attach Node sends for threads already running.
  await new Promise((resolve) => setTimeout(resolve, 200))
  interface Counters { cpu: number; at: number; cell: number; mainGc: number; threadMinor: number; threadMs: number; mainMs: number }
  let previous: Counters | undefined
  let first: Counters | undefined
  const rates = (from: Counters, to: Counters) => {
    const per = 1000 / (to.cell - from.cell)
    return {
      "worker CPU ms /1k cells": round((to.cpu - from.cpu) * per),
      "thread minor GCs /1k cells": round((to.threadMinor - from.threadMinor) * per),
      "thread GC ms /1k cells": round((to.threadMs - from.threadMs) * per),
      "main GCs /1k cells": round((to.mainGc - from.mainGc) * per),
      "main GC ms /1k cells": round((to.mainMs - from.mainMs) * per),
      "wall ms /cell": round((to.at - from.at) / (to.cell - from.cell)),
    }
  }
  const read = async (cell: number) => {
    const process = await probe.main(PROCESS, ProcessSchema)
    const main = await probe.main(ISOLATE, IsolateSchema)
    const thread = await probe.inThread(ISOLATE, IsolateSchema)
    const cpu = (process.cpu.user + process.cpu.system) / 1000
    const sizes = {
      "rss MB": round(process.memory.rss / MB),
      "main heap MB": round(main.total / MB),
      "main used MB": round(main.used / MB),
      "main external MB": round(main.external / MB),
      "array buffers MB": round(process.memory.arrayBuffers / MB),
      "main new space MB": round((main.spaces.new_space ?? 0) / MB),
      "main old space MB": round((main.spaces.old_space ?? 0) / MB),
      "main malloced MB": round(main.malloced / MB),
      "thread heap MB": round((thread?.total ?? 0) / MB),
      "thread used MB": round((thread?.used ?? 0) / MB),
      "thread new space MB": round((thread?.spaces.new_space ?? 0) / MB),
      "thread old space MB": round((thread?.spaces.old_space ?? 0) / MB),
      "thread external MB": round((thread?.external ?? 0) / MB),
      "thread malloced MB": round((thread?.malloced ?? 0) / MB),
    }
    const counters: Counters = { cpu, at: performance.now(), cell, mainGc: main.gc.minor + main.gc.major, threadMinor: thread?.gc.minor ?? 0, threadMs: thread?.gc.ms ?? 0, mainMs: main.gc.ms }
    const reading = {
      cell,
      ...sizes,
      "main minor GCs": main.gc.minor,
      "main major GCs": main.gc.major,
      "thread minor GCs": thread?.gc.minor ?? 0,
      "thread major GCs": thread?.gc.major ?? 0,
      "thread major GC flags": JSON.stringify(thread?.gc.majorFlags ?? {}),
      "main major GC flags": JSON.stringify(main.gc.majorFlags),
      ...previous && cell > previous.cell && rates(previous, counters),
    }
    if (first && cell > first.cell) {
      summary.clear()
      for (const [key, value] of Object.entries({ ...sizes, ...rates(first, counters) })) summary.set(key, value)
    }
    first ??= counters
    previous = counters
    readings.push(reading)
    console.log(Object.entries(reading).map(([key, value]) => `${key} ${value}`).join("  "))
  }
  const vmmap = async (cell: number) => {
    if (!values.vmmap) return
    const pid = (await sessions.processes()).bindings[binding]
    if (pid) await writeFile(join(values.vmmap, `vmmap-${cell}.txt`), execFileSync("vmmap", ["--summary", String(pid)], { maxBuffer: 64 * MB }))
  }
  await read(1)
  await vmmap(1)
  if (values.snapshot) await probe.snapshot(join(values.snapshot, "main-1.heapsnapshot"))
  for (let cell = 2; cell <= cells; cell++) {
    await run(WORKLOAD[cell % WORKLOAD.length]!)
    if (cell % every === 0 || cell === cells) await read(cell)
  }
  await vmmap(cells)
  if (values.snapshot) await probe.snapshot(join(values.snapshot, `main-${cells}.heapsnapshot`))
} finally {
  inspector?.close()
  await sessions.close()
  await workers.close()
}
console.log(`\nafter ${cells} cells: ${[...summary].map(([key, value]) => `${key} ${value}`).join("  ")}`)
if (values.out) await writeFile(values.out, JSON.stringify({ summary: Object.fromEntries(summary), readings }, null, 2))
if (values.budget) {
  const budget = z.record(z.string(), z.number()).parse(JSON.parse(await readFile(new URL("./control-worker-memory-budget.json", import.meta.url), "utf8")))
  // A reading the budget names but the run didn't make fails too, so a renamed one can't pass unread.
  const over = Object.entries(budget).filter(([key, ceiling]) => !((summary.get(key) ?? Infinity) <= ceiling))
  for (const [key, ceiling] of over) console.error(`over budget: ${key} ${summary.get(key) ?? "not read"} > ${ceiling}`)
  if (over.length) process.exit(1)
  console.log(`within budget: ${Object.entries(budget).map(([key, ceiling]) => `${key} ${summary.get(key)} ≤ ${ceiling}`).join(", ")}`)
}

import { JsonSchema, type Json } from "@mako/protocol"
import { callDigest, CarriedAuthSchema, type CarriedAuth } from "@mako/protocol/device-trust"
import { errorMessage } from "../base/error-message.js"
import { hostClient } from "../base/host-client.js"
import { mergeTraces, readTrace, RecentLines, traceRefusal } from "../base/log-trace.js"
import type { MethodTable } from "../base/methods.js"
import type { SyncAreas } from "../base/sync-areas.js"
import { TRACE_LINES_ACTION, TraceLinesSchema, TraceQuerySchema, type TraceAnswer, type TraceDevice, type TraceLines, type TraceQuery, type TraceRequest } from "../contracts/log-trace.js"
import type { JsonValue } from "../contracts/json.js"
import type { SyncAreasReading } from "../contracts/sync-areas.js"

/** A device of the account as a trace needs it: who, whether it's a desktop, and whether its link is up. */
export interface TraceAccountDevice {
  id: string
  name: string
  kind?: string
  link?: { up: boolean }
}

/** What reading another device's logs is checked by: the pairing both devices made (`DeviceTrustHost`). */
export interface TraceTrust {
  callerAuth(target: string, call: { thread: string; action: string; digest: string }): Promise<CarriedAuth | undefined>
  refresh(): Promise<void>
  check(call: { via: string; thread: string; label: string; carried: CarriedAuth; action: string; needs: undefined; existingOnly: true; digest: () => Promise<string> }): Promise<{ run: true; trust: string } | { run: false; why: string }>
}

export interface TraceDependencies {
  /** This device's logs: the host's own, and the shared sync reader's. */
  logs: readonly { path: string; source: "host" | "syncd" }[]
  /** The account's devices and which is this one; undefined while signed out. */
  devices(): Promise<{ devices: readonly TraceAccountDevice[]; current: string } | undefined>
  /** One host call to another device's host over the account's link. */
  call(device: TraceAccountDevice, channel: string, args: readonly Json[]): Promise<Json | undefined>
  trust(): TraceTrust | undefined
  /** This host's sync areas (`SyncAreas`), kept from the host's start. */
  areas: Pick<SyncAreas, "readings">
  /** The lines this host said lately, held whether its log wrote them or not; one is made when none is given. */
  recent?: RecentLines
  now?: () => number
  /** What a call carries as its signature, read strictly; a test's own reads its fakes. */
  carried?: (proof: JsonValue | undefined) => CarriedAuth | undefined
}

/** A query as the JSON a signature covers and the link carries: what it says, and no key it leaves out. */
const queryJson = (query: TraceQuery): Json => JsonSchema.parse(JSON.parse(JSON.stringify(query)))

/** A signature as the account's devices carry one: one auth at least, each in the form its name says. */
function carriedOf(proof: JsonValue | undefined): CarriedAuth | undefined {
  const carried = CarriedAuthSchema.safeParse(proof).data
  return carried && (carried.auth || carried.hybrid) ? carried : undefined
}

/** The Thread name a trace's signed call carries: no Thread asks, the person's Diagnostics does. */
const TRACE_THREAD = "diagnostics"
/** How long a device has to answer before the trace goes on without it. */
const DEVICE_TIMEOUT_MS = 20_000

/** Only the account's other desktops are asked: a phone or the web keeps no host log. */
const askable = (device: TraceAccountDevice, current: string) => device.id !== current && (device.kind === undefined || device.kind === "desktop")

/**
 * The trace and the sync areas (`docs/tracing.md`):
 *
 * - `trace`: the lines naming an id, or an area's, from this device and, with `devices: "all"`, from each of the
 *   person's other desktops that is online and paired with this one, in one timeline.
 * - `lines`: what another device asks of this one's logs: allowed to this device's own windows, and through the account
 *   only to a paired desktop whose call carries its signature for this very query.
 * - `areas`: how each sync area stands.
 */
export class TraceService {
  readonly #dependencies: TraceDependencies
  readonly #recent: RecentLines
  readonly #now: () => number

  constructor(dependencies: TraceDependencies) {
    this.#dependencies = dependencies
    this.#now = dependencies.now ?? Date.now
    this.#recent = dependencies.recent ?? new RecentLines({ now: this.#now })
  }

  /** Holds the lines this host says from now on; returns what stops holding them. */
  follow(): () => void {
    return this.#recent.follow()
  }

  areas(): SyncAreasReading {
    return this.#dependencies.areas.readings()
  }

  async lines(query: TraceQuery, proof?: JsonValue): Promise<TraceLines> {
    const parsed = TraceQuerySchema.parse(query)
    const refusal = traceRefusal(parsed)
    if (refusal) throw new Error(refusal)
    const via = /^gateway:(desktop:[^:]+)$/.exec(hostClient())?.[1]
    if (hostClient().startsWith("gateway:")) {
      // Logs name this device's folders and Threads: only a desktop the person paired with this one reads them.
      const trust = this.#dependencies.trust()
      const carried = (this.#dependencies.carried ?? carriedOf)(proof)
      if (!via || !trust || !carried) throw new Error("Only a paired desktop reads this device's logs.")
      await trust.refresh()
      const checked = await trust.check({ via, thread: TRACE_THREAD, label: "Diagnostics", carried, action: TRACE_LINES_ACTION, needs: undefined, existingOnly: true, digest: () => callDigest([queryJson(parsed)]) })
      if (!checked.run || checked.trust !== "free") throw new Error(checked.run ? "Only a paired desktop reads this device's logs." : checked.why)
    }
    return this.#local(parsed)
  }

  async trace(request: TraceRequest): Promise<TraceAnswer> {
    const { devices: which = "all", ...query } = request
    const parsed = TraceQuerySchema.parse(query)
    const refusal = traceRefusal(parsed)
    if (refusal) throw new Error(refusal)
    const here = await this.#local(parsed)
    const answered: TraceDevice[] = [{ name: "here", outcome: "read", lines: here.lines.length }]
    const traces = [{ device: "here", lines: here.lines }]
    let truncated = here.truncated
    const listed = which === "all" ? await this.#dependencies.devices().catch(() => undefined) : undefined
    const others = listed?.devices.filter((device) => askable(device, listed.current)) ?? []
    await Promise.all(others.map(async (device) => {
      if (device.link && !device.link.up) return void answered.push({ name: device.name, outcome: "offline" })
      const trust = this.#dependencies.trust()
      const proof = trust && await trust.callerAuth(device.id, { thread: TRACE_THREAD, action: TRACE_LINES_ACTION, digest: await callDigest([queryJson(parsed)]) }).catch(() => undefined)
      if (!proof) return void answered.push({ name: device.name, outcome: "unpaired" })
      try {
        const answer = await withTimeout(this.#dependencies.call(device, "mako:trace-lines", [queryJson(parsed), JsonSchema.parse(proof)]), DEVICE_TIMEOUT_MS)
        const lines = TraceLinesSchema.parse(answer)
        traces.push({ device: device.name, lines: lines.lines })
        truncated ||= lines.truncated
        answered.push({ name: device.name, outcome: "read", lines: lines.lines.length })
      } catch (error) {
        const reason = errorMessage({ error })
        // A host from before traces doesn't know the call, or doesn't open it to other devices (`fromHostOperation`):
        // said so, rather than as a failure.
        const unsupported = /no such call|own windows make this call|Unknown Mako host method/i.test(reason)
        answered.push({ name: device.name, outcome: unsupported ? "unsupported" : "failed", reason: reason.slice(0, 200) })
      }
    }))
    return { lines: mergeTraces(traces), devices: answered, truncated }
  }

  #local(query: TraceQuery): Promise<TraceLines> {
    return readTrace(this.#dependencies.logs, query, { now: this.#now(), recent: this.#recent.lines() })
  }
}

/** The trace's host calls (`TraceService`); returns what stops holding the host's recent lines. */
export function declareTraceMethods(methods: MethodTable, dependencies: TraceDependencies): () => void {
  const service = new TraceService(dependencies)
  methods.handle("mako:trace-lines", (query: TraceQuery, proof?: JsonValue): Promise<TraceLines> => service.lines(query, proof))
  methods.handle("mako:trace", (request: TraceRequest): Promise<TraceAnswer> => service.trace(request))
  methods.handle("mako:sync-areas", (): SyncAreasReading => service.areas())
  return service.follow()
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

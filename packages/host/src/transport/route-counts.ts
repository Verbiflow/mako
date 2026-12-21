import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { CarriedFrame } from "@mako/protocol"
import type { DirectRouteState } from "@mako/protocol/direct-routes"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { COUNTED_ROUTES, RouteCountsSchema, type CountedRoute, type RouteCarried, type RouteCountsReading, type RouteTime } from "../contracts/route-counts.js"

/** Days kept: two full weeks to compare. */
const KEPT_DAYS = 14
const DAY_MS = 86_400_000
const TICK_MS = 60_000
/** A longer wait than this between two ticks was this device asleep, which is time on no route. */
const ASLEEP_MS = 150_000
/** Written after this many ticks, so a crash loses minutes and a quiet disk stays quiet. */
const SAVE_TICKS = 5
/** Kinds told apart for one device, route and day. Mako uses a few dozen. */
const KINDS_MOST = 100

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)
export const routeCountsPath = (dataRoot: string) => join(dataRoot, "direct", "route-counts.json")

/** A device's own runtime is `d-<device>`. A cloud machine's isn't one of the person's devices, and only has the gateway. */
const deviceOf = (runtimeId: string) => (runtimeId.startsWith("d-") ? runtimeId.slice(2) : undefined)

type Standing = { route: CountedRoute; why?: string }

/** One session's part in the counts: what it carried, and the route it's on to each device while it's open. */
export type SessionRouteCounts = {
  carried(runtimeId: string, route: CountedRoute, frame: CarriedFrame): void
  route(runtimeId: string, state: DirectRouteState): void
  close(): void
}

/**
 * Counts how this device reaches the account's others: time on each route and bytes by kind, by UTC day, kept in
 * `direct/route-counts.json` and sent nowhere. Time runs while a session here has a route to a device, unless this
 * device slept or, on the gateway, the account holds the other quiet: then neither could have reached it another way.
 * Several sessions to one device are one pair, on the most direct route any of them has.
 */
export class RouteCounts {
  readonly #file: string
  readonly #quiet: (device: string) => boolean
  readonly #now: () => number
  readonly #times = new Map<string, RouteTime>()
  readonly #carried = new Map<string, RouteCarried>()
  /** How many kinds each day, device and route has. */
  readonly #kinds = new Map<string, number>()
  readonly #sessions = new Set<Map<string, Standing>>()
  readonly #loaded: Promise<void>
  #settledAt: number
  #timer: ReturnType<typeof setInterval> | undefined
  #ticks = 0
  #changed = false
  #writing: Promise<void> = Promise.resolve()

  constructor(options: { dataRoot: string; quiet?: (device: string) => boolean; now?: () => number }) {
    this.#file = routeCountsPath(options.dataRoot)
    this.#quiet = options.quiet ?? (() => false)
    this.#now = options.now ?? Date.now
    this.#settledAt = this.#now()
    this.#loaded = this.#load()
  }

  session(): SessionRouteCounts {
    const standing = new Map<string, Standing>()
    this.#sessions.add(standing)
    return {
      carried: (runtimeId, route, frame) => {
        const device = deviceOf(runtimeId)
        if (device) this.#carry(device, route, frame)
      },
      route: (runtimeId, state) => {
        const device = deviceOf(runtimeId)
        if (!device || !this.#sessions.has(standing)) return
        this.#settle()
        if (state.via === "direct") standing.set(device, { route: state.kind })
        else if (state.why === "removed") standing.delete(device)
        else standing.set(device, { route: "gateway", why: state.why })
        this.#watch()
      },
      close: () => {
        this.#settle()
        this.#sessions.delete(standing)
        this.#watch()
      },
    }
  }

  reading(): RouteCountsReading {
    this.#settle()
    const now = this.#now()
    const from = dayOf(now - (KEPT_DAYS - 1) * DAY_MS)
    return {
      at: new Date(now).toISOString(),
      times: [...this.#times.values()].filter((row) => row.day >= from).map((row) => ({ ...row, ms: Math.round(row.ms) })),
      carried: [...this.#carried.values()].filter((row) => row.day >= from),
    }
  }

  /** Writes what changed. One that fails is said and tried again with the next. */
  save(): Promise<void> {
    this.#writing = this.#writing.then(async () => {
      await this.#loaded
      const reading = this.reading()
      if (!this.#changed) return
      this.#changed = false
      this.#forget(reading)
      await publishFile(this.#file, JSON.stringify(reading), { mode: 0o600, dirMode: 0o700 })
    }).catch((error) => {
      this.#changed = true
      hostWarn("direct", "the route counts weren't kept", { error: errorMessage({ error }) })
    })
    return this.#writing
  }

  async close(): Promise<void> {
    this.#settle()
    this.#sessions.clear()
    this.#watch()
    await this.save()
  }

  /** Ticks only while some device is on a route, so nothing here wakes a host that reaches no one. */
  #watch(): void {
    const wanted = [...this.#sessions].some((standing) => standing.size)
    if (!wanted) {
      clearInterval(this.#timer)
      this.#timer = undefined
    } else if (!this.#timer) {
      this.#timer = setInterval(() => {
        this.#settle()
        this.#ticks += 1
        if (this.#ticks % SAVE_TICKS === 0) void this.save()
      }, TICK_MS)
      this.#timer.unref()
    }
  }

  /** Counts the time since the last look to the route each device was on all through it. */
  #settle(): void {
    const now = this.#now()
    const ms = now - this.#settledAt
    this.#settledAt = now
    if (ms <= 0 || ms > ASLEEP_MS) return
    const best = new Map<string, Standing>()
    for (const standing of this.#sessions) for (const [device, each] of standing) {
      const held = best.get(device)
      if (!held || rank(each) < rank(held)) best.set(device, each)
    }
    for (const [device, { route, why }] of best) {
      if (route === "gateway" && this.#quiet(device)) continue
      this.#addTime({ day: dayOf(now), device, route, ...(why && { why }), ms })
      this.#changed = true
    }
  }

  #carry(device: string, route: CountedRoute, frame: CarriedFrame): void {
    const bytes = Buffer.byteLength(frame.data)
    this.#addCarried({
      day: dayOf(this.#now()), device, route, kind: frame.kind.replace(/^host\./, ""), passive: frame.passive, frames: 1,
      sent: frame.way === "sent" ? bytes : 0, received: frame.way === "received" ? bytes : 0,
    })
    this.#changed = true
  }

  #addTime(row: RouteTime): void {
    const key = [row.day, row.device, row.route, row.why].join(" ")
    const held = this.#times.get(key)
    if (held) held.ms += row.ms
    else this.#times.set(key, row)
  }

  #addCarried(row: RouteCarried): void {
    const pair = [row.day, row.device, row.route].join(" ")
    const keyOf = (each: RouteCarried) => [pair, each.kind, each.passive].join(" ")
    let held = this.#carried.get(keyOf(row))
    if (!held) {
      const kinds = this.#kinds.get(pair) ?? 0
      if (kinds >= KINDS_MOST) row = { ...row, kind: "other", passive: false }
      held = this.#carried.get(keyOf(row))
      if (!held) {
        this.#kinds.set(pair, kinds + 1)
        this.#carried.set(keyOf(row), row)
        return
      }
    }
    held.frames += row.frames
    held.sent += row.sent
    held.received += row.received
  }

  /** Days past the ones a reading holds go from memory with it. */
  #forget(reading: RouteCountsReading): void {
    const from = dayOf(Date.parse(reading.at) - (KEPT_DAYS - 1) * DAY_MS)
    for (const kept of [this.#times, this.#carried, this.#kinds]) for (const key of kept.keys()) if (key.slice(0, 10) < from) kept.delete(key)
  }

  /** What an earlier run of this host counted, joined to what this one has counted while it was read. */
  async #load(): Promise<void> {
    try {
      const { times, carried } = RouteCountsSchema.parse(JSON.parse(await readFile(this.#file, "utf8")))
      for (const row of times) this.#addTime(row)
      for (const row of carried) this.#addCarried(row)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return
      hostWarn("direct", "the route counts weren't read, so they start again", { error: errorMessage({ error }) })
    }
  }
}

/** The most direct first. */
const rank = (standing: Standing) => COUNTED_ROUTES.indexOf(standing.route)

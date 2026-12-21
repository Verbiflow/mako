import { readFileSync } from "node:fs"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFileSync } from "../base/published-files.js"
import type { LiveSessionState } from "../contracts/providers-acp.js"

/** A model's compactions kept to say where the next one comes: enough that one odd reading doesn't move it. */
const KEPT_POINTS = 5
/** The most harness and model pairs kept, the oldest leaving first. */
const KEPT_KEYS = 60
/** A reading this much of the last one or less is a compaction: a cleared tool result or an edited message takes less. */
const DROP = 0.6
/** A context smaller than this says nothing by shrinking. */
const LEAST = 40_000
/** From this much of the compaction point on, it's near. */
const NEAR = 0.85

const PointsFile = z.lazy(() => z.object({ points: z.record(z.string(), z.array(z.number().positive()).max(KEPT_POINTS)) }))

type Reading = Pick<LiveSessionState, "harness" | "nativeId" | "settings" | "usage">

/** How full a conversation's context is. `compactsAt` and `left` only where Mako has seen this harness and model compact. */
export interface ContextRoomNow {
  /** Tokens in context at the model's last call. */
  used: number
  /** About where its harness compacts by itself. */
  compactsAt?: number
  /** The percent left before that. */
  left?: number
}

interface Seen {
  native: string
  used: number
  at: number
}

/**
 * Where each harness really compacts, learned from what it did. A model's limit doesn't say: a harness compacts well
 * before it, at a point its own settings, the model and the account move. Every harness reports how full its context is,
 * so one rule reads them all: a context that suddenly holds much less was compacted, at the last reading before. One the
 * person asked for says nothing of where the harness would have, and a rewound history or another session is no
 * compaction. The points are kept, since a long session compacts a few times in days.
 */
export class ContextRoom {
  readonly #file: string
  readonly #seen = new Map<string, Seen>()
  /** Conversations compacted since they were last asked about (`takeCompacted`). */
  readonly #compacted = new Set<string>()
  readonly #now: () => number
  #points: Map<string, number[]> | undefined

  constructor(file: string, now: () => number = Date.now) {
    this.#file = file
    this.#now = now
  }

  /** One of a conversation's session reports; true when it shows a compaction. `askedAt`: when a compaction was last asked for in it, read only at a drop. */
  observe(conversation: string, session: Reading, askedAt: () => number | undefined): boolean {
    const { used, compactedFrom } = session.usage ?? {}
    const before = this.#seen.get(conversation)
    const native = `${session.harness}:${session.nativeId ?? ""}`
    const same = before?.native === native ? before : undefined
    if (used === undefined && compactedFrom === undefined) return false
    if (used !== undefined && used === same?.used) return false
    const full = compactedFrom ?? same?.used
    const dropped = same !== undefined && full !== undefined && full >= LEAST && (used === undefined || used <= full * DROP)
    if (dropped) this.#compacted.add(conversation)
    if (dropped && (askedAt() ?? 0) < same.at) this.#learn(pointKey(session), full)
    if (used === undefined) this.#seen.delete(conversation)
    else this.#seen.set(conversation, { native, used, at: this.#now() })
    return dropped
  }

  /** Its history was rewound, or it closed: the next reading follows from nothing. */
  forget(conversation: string): void {
    this.#seen.delete(conversation)
    this.#compacted.delete(conversation)
  }

  /** Whether its context was compacted, whoever asked, since this was last read. */
  takeCompacted(conversation: string): boolean {
    return this.#compacted.delete(conversation)
  }

  now(session: Reading): ContextRoomNow | undefined {
    const used = session.usage?.used
    if (used === undefined) return undefined
    const seen = this.#read().get(pointKey(session))
    // The lower middle one: later is the worse guess, since what it's for comes before the compaction.
    const compactsAt = seen && [...seen].sort((a, b) => a - b)[Math.floor((seen.length - 1) / 2)]
    return compactsAt === undefined ? { used } : { used, compactsAt, left: Math.max(0, Math.round(100 - (used / compactsAt) * 100)) }
  }

  /** The tokens left before its harness compacts, once that's near. */
  near(session: Reading): number | undefined {
    const room = this.now(session)
    return room?.compactsAt !== undefined && room.used >= room.compactsAt * NEAR ? Math.max(0, room.compactsAt - room.used) : undefined
  }

  #read(): Map<string, number[]> {
    if (this.#points) return this.#points
    try {
      this.#points = new Map(Object.entries(PointsFile.parse(JSON.parse(readFileSync(this.#file, "utf8"))).points))
    } catch {
      // None learned yet, or a file that can't be read: they're learned again.
      this.#points = new Map()
    }
    return this.#points
  }

  #learn(key: string, at: number): void {
    const points = this.#read()
    const kept = [...points.get(key) ?? [], at].slice(-KEPT_POINTS)
    // Set again so the newest is last: the first is the one that leaves.
    points.delete(key)
    points.set(key, kept)
    for (const oldest of points.keys()) if (points.size > KEPT_KEYS) points.delete(oldest)
    hostLog("live", "a context was compacted", { model: key, at })
    try {
      publishFileSync(this.#file, `${JSON.stringify({ points: Object.fromEntries(points) })}\n`, { mode: 0o600 })
    } catch (error) {
      hostWarn("live", "where a harness compacts wasn't kept", { error: errorMessage({ error }) })
    }
  }
}

/** The same model compacts elsewhere with another window, so the window is part of what's learned. */
function pointKey({ harness, settings, usage }: Reading): string {
  return `${harness}:${settings?.model ?? ""}:${usage?.size ?? ""}`
}

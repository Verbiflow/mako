import { z } from "zod"
import { type EventFrame, nextStep } from "./events.js"
import { type LiveForm, WHOLE_LIVE_FORM, readsLiveForm } from "./live-form.js"
import { DIRECT_SEQ_BASE, routeOf, type StreamPlaces } from "./direct-routes.js"

/**
 * A watched conversation's live stream (`session:<runtime>:<conversation>`), numbered and briefly kept by the gateway, so
 * a watcher whose link dropped picks up where it was rather than reading the whole conversation again.
 *
 * The gateway gives each update the next number on its stream (from a base above any number it gave before, so numbers
 * only rise, across restarts too) and keeps the last few in memory (`LiveTail`), never on disk. A watcher that subscribes
 * hears a notice first (`streamNotice`): `head`, the last number given, after which come the updates after the number it
 * asked for, then live ones; or `reread` when the tail doesn't reach back that far (or the stream started over), which
 * it answers by reading the conversation as a snapshot. A watcher on a gateway that sends no notice reads the stream as
 * before: updates relayed, numbered by the clock, a missed one found from its batches' revisions.
 *
 * A notice is a line no runtime writes, so a reader that doesn't know it passes it over. An update written in a newer live
 * form than a watcher reads (`live-form.ts`) reaches it as `reread`, numbered as the update was.
 *
 * To a watcher whose connection said it reads them (`NUMBERED_PARAM`), each update also carries its owner's number
 * (`n`, the same on every route), and a notice the owner's number of the update at its `head` where the stream has one.
 * A follower that has that update already, through the other route, lost nothing whatever the stream's own numbers say.
 */
export const StreamNoticeSchema = z.lazy(() => z
  .object({ streamNotice: z.enum(["head", "reread"]), head: z.number().int().nonnegative(), n: z.number().int().positive().optional() })
  .strict())
export type StreamNotice = z.infer<typeof StreamNoticeSchema>

const NOTICE_START = '{"streamNotice":'

export function streamNoticeText(notice: StreamNotice): string {
  return JSON.stringify(StreamNoticeSchema.parse(notice))
}

/** The notice a line is, or undefined for any other line: told apart by its first characters, so an update is never parsed. */
export function readStreamNotice(text: string): StreamNotice | undefined {
  if (!text.startsWith(NOTICE_START)) return undefined
  try {
    return StreamNoticeSchema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/**
 * A sampled live update's trace, carried as its correlation ID (a cloud Thread's `event`, a conversation's `live`) and
 * logged at each hop that carries it, begins so; any other correlation ID is an operation's.
 */
export const TRACE_PREFIX = "st-"

/** At most this many updates are kept of one stream, and this many bytes: about ten seconds of a fast answer. */
export const TAIL_FRAMES = 512
export const TAIL_BYTES = 256 * 1024
/**
 * A stream nobody watches any more keeps its numbering and tail this long, and its runtime keeps sending, so a watcher
 * whose link dropped finds what went by meanwhile when it's back.
 */
export const LINGER_MS = 30_000

/**
 * One update as the gateway kept it: its number, when it relayed it, its line, its trace if it carried one, the live
 * form it's written in when above 1, and its owner's number (`n`) where the owner gave one.
 */
export type TailFrame = { seq: number; at: string; text: string; correlationId?: string; form?: LiveForm; n?: number }

/**
 * What a reader of live form `reads` is sent for `frame`: the frame, or in its place, under its number, the notice to read
 * the conversation again when it's written in a form the reader doesn't read.
 */
export function frameFor(frame: TailFrame, reads: LiveForm): TailFrame {
  if (readsLiveForm(reads, frame.form)) return frame
  return { seq: frame.seq, at: frame.at, text: streamNoticeText({ streamNotice: "reread", head: frame.seq }) }
}

/** What the tail did, for the gateway's `inspect` and for logs. */
export type TailView = {
  base: number
  head: number
  kept: { first: number | undefined; frames: number; bytes: number }
  relayed: number
  duplicates: number
  replayed: number
  rereads: number
  /** The runtime's number (`n`) of the last update relayed, which a new link's `watch` says. */
  runtime: number | undefined
  /** Updates relayed in the compact live form. */
  compact: number
}

/**
 * One stream's numbering and its last few updates, held by whoever relays it (a gateway's runtime object, the fake
 * gateway). A runtime that numbers its updates (`n`, link version 9) and sends some again on a new link has each relayed
 * once.
 */
export class LiveTail {
  readonly base: number
  #head: number
  readonly #frames: TailFrame[] = []
  #bytes = 0
  #runtime: number | undefined
  readonly #maxFrames: number
  readonly #maxBytes: number
  readonly #stats = { relayed: 0, duplicates: 0, replayed: 0, rereads: 0, compact: 0 }

  /** `base` is above every number given to this stream before: its first update is `base + 1`. */
  constructor(base: number, limits: { frames?: number; bytes?: number } = {}) {
    this.base = Math.max(1, Math.floor(base))
    this.#head = this.base
    this.#maxFrames = limits.frames ?? TAIL_FRAMES
    this.#maxBytes = limits.bytes ?? TAIL_BYTES
  }

  /** The last number given, or the base before any. */
  get head(): number {
    return this.#head
  }

  /** The runtime's number of the last update relayed. */
  get runtime(): number | undefined {
    return this.#runtime
  }

  /**
   * A runtime's update: numbered, kept, and returned to be sent to the stream's watchers; undefined when its number says
   * it was relayed already (a runtime sending again what its old link may have carried).
   */
  take(text: string, at: Date, from: { n?: number; correlationId?: string; form?: LiveForm } = {}): TailFrame | undefined {
    if (from.n !== undefined) {
      if (this.#runtime !== undefined && from.n <= this.#runtime) {
        this.#stats.duplicates += 1
        return undefined
      }
      this.#runtime = from.n
    }
    this.#head += 1
    const frame: TailFrame = { seq: this.#head, at: at.toISOString(), text, ...(from.correlationId && { correlationId: from.correlationId }),
      ...(from.form !== undefined && from.form !== WHOLE_LIVE_FORM && { form: from.form }), ...(from.n !== undefined && { n: from.n }) }
    if (frame.form !== undefined) this.#stats.compact += 1
    this.#frames.push(frame)
    this.#bytes += text.length
    while (this.#frames.length > this.#maxFrames || (this.#bytes > this.#maxBytes && this.#frames.length > 1)) this.#bytes -= this.#frames.shift()!.text.length
    this.#stats.relayed += 1
    return frame
  }

  /**
   * What a watcher that holds everything up to `after` is sent: the kept updates after it (none when it's current), or
   * undefined when the tail no longer reaches back to it, or `after` is from before this stream began.
   */
  since(after: number): TailFrame[] | undefined {
    const first = this.#frames[0]?.seq ?? this.#head + 1
    if (after < this.base || after > this.#head || after < first - 1) {
      this.#stats.rereads += 1
      return undefined
    }
    const frames = this.#frames.slice(after - first + 1)
    this.#stats.replayed += frames.length
    return frames
  }

  /**
   * The frames a subscription of a watcher that reads live form `reads` opens with: the `head` notice and the updates
   * after `after` (0 for a new watcher: live ones only), or the `reread` notice alone when the tail can't serve it, or
   * one of them is in a form the watcher doesn't read. To a watcher that reads the owner's numbers (`numbered`), the
   * notice says the number of the update at its head, where an owner gave one.
   */
  opening(after: number, reads: LiveForm = WHOLE_LIVE_FORM, numbered = false): Array<{ seq: number; text: string; at?: string; correlationId?: string; n?: number }> {
    const head = Math.max(1, this.#head)
    const n = numbered && this.#runtime !== undefined && this.#frames.at(-1)?.n === this.#runtime ? { n: this.#runtime } : {}
    if (after === 0) return [{ seq: head, text: streamNoticeText({ streamNotice: "head", head: this.#head, ...n }) }]
    const frames = this.since(after)
    if (!frames || !frames.every((frame) => readsLiveForm(reads, frame.form))) {
      if (frames) this.#stats.rereads += 1
      return [{ seq: head, text: streamNoticeText({ streamNotice: "reread", head: this.#head, ...n }) }]
    }
    return [{ seq: head, text: streamNoticeText({ streamNotice: "head", head: this.#head, ...n }) }, ...(numbered ? frames : frames.map(({ n: _n, ...frame }) => frame))]
  }

  view(): TailView {
    return {
      base: this.base,
      head: this.#head,
      kept: { first: this.#frames[0]?.seq, frames: this.#frames.length, bytes: this.#bytes },
      ...this.#stats,
      runtime: this.#runtime,
    }
  }
}

/**
 * A log's events after a reader's place (a cloud Thread's), as a reader of live form `reads` is sent them: each event it
 * reads, and in place of each run of events written in a form it doesn't, one notice to read again (no `event`),
 * numbered as the run's last.
 */
export function logFor<T extends { seq: number; form?: LiveForm }>(events: readonly T[], reads: LiveForm): Array<{ seq: number; event?: T }> {
  const sent: Array<{ seq: number; event?: T }> = []
  for (const [index, event] of events.entries()) {
    if (readsLiveForm(reads, event.form)) sent.push({ seq: event.seq, event })
    else if (index === events.length - 1 || readsLiveForm(reads, events[index + 1]!.form)) sent.push({ seq: event.seq })
  }
  return sent
}

/**
 * What a follower does with one frame of a stream it follows:
 * - `apply` it;
 * - drop a `duplicate`;
 * - `gap`: something between went missing; subscribe again after `after`, which the gateway answers from what it kept;
 * - `reread`: what went by can't be had; read the conversation again as a snapshot;
 * - `notice`: the gateway's word on the stream, nothing to show.
 */
export type CursorVerdict =
  | { kind: "apply" }
  /** Passing state (`ephemeral`): applied as it comes, and nothing of the cursor moves. */
  | { kind: "ephemeral" }
  | { kind: "duplicate" }
  | { kind: "gap"; after: number }
  | { kind: "reread" }
  | { kind: "notice" }

/**
 * A follower's place in one stream. A log (`thread:`, `account:`) is numbered with no gaps from the start. A live
 * conversation's stream is numbered so only once its gateway says so (`streamNotice`); until then, on an older gateway,
 * every update is applied and a missed one is found from its batch's revision, as before.
 *
 * Where updates carry their owner's number (`n`, `NUMBERED_PARAM`), that number is the follower's place on every route:
 * an update it has by `n` is a repeat whichever route brought it, a route whose head it has by `n` lost it nothing, and
 * a device's direct route, which numbers its stream by `n` (`DIRECT_SEQ_BASE + n`, as its notice says), is resumed at
 * the last `n` had, however long the follower was on the gateway.
 */
export class StreamCursor {
  #numbered: boolean
  #last: number | undefined
  /** The last number applied from each route, `#last` among them. */
  #places: StreamPlaces = {}
  /**
   * A gap was found and the stream asked for again: updates of the old subscription still on their way are dropped
   * until what was asked for begins (the notice of a live stream, the next number of a log), since it brings them.
   */
  #awaiting = false
  /** The owner's number of the last update applied, whichever route brought it; none after one that came without. */
  #n: number | undefined
  /** The device's direct route numbers this stream by the owner's numbers (`DIRECT_SEQ_BASE + n`), as its notice said. */
  #directByN = false

  constructor(kind: "log" | "live", last?: number) {
    this.#numbered = kind === "log"
    if (last !== undefined) this.#at(last)
  }

  /** The last number applied, if any. */
  get last(): number | undefined {
    return this.#last
  }

  /** Whether the stream's numbers are its own and gap-free, so a gap can be told. */
  get numbered(): boolean {
    return this.#numbered
  }

  /** What to subscribe after for a live stream: where it left off, once the gateway numbers it; otherwise from now. */
  resumeAfter(): number {
    return this.#numbered && this.#last !== undefined ? this.#last : 0
  }

  /** The owner's number of the last update applied, where it had one. */
  get n(): number | undefined {
    return this.#n
  }

  /**
   * Its place on each route, to resume the other route from (`resumeOn`): on a direct route that numbers by the owner's
   * numbers, the last one had, whichever route brought it.
   */
  places(): StreamPlaces {
    const byN = this.#directByN && this.#n !== undefined ? DIRECT_SEQ_BASE + this.#n : undefined
    return { ...this.#places, ...(byN !== undefined && { direct: Math.max(byN, this.#places.direct ?? 0) }) }
  }

  /**
   * What another route sent was had through this one, up to `seq` there (a device's direct tail, asked for through the
   * gateway): its place on that route, to resume from when it goes back. The route it's on keeps its own. A direct
   * route that numbers by the owner's numbers says the owner's number of the last update it sent.
   */
  caughtUp(seq: number): void {
    const route = routeOf(seq)
    if (this.#last === undefined || route === routeOf(this.#last)) return
    this.#places[route] = Math.max(seq, this.#places[route] ?? 0)
    if (route === "direct" && this.#directByN) this.#n = Math.max(seq - DIRECT_SEQ_BASE, this.#n ?? 0)
  }

  heard(frame: Pick<EventFrame, "seq" | "ephemeral" | "n"> & { text: string }): CursorVerdict {
    if (frame.ephemeral) return { kind: "ephemeral" }
    const notice = readStreamNotice(frame.text)
    if (notice) {
      const route = routeOf(notice.head)
      // Asked from its place by the owner's numbers only once it knew the route numbers by them.
      const askedByN = this.#directByN
      if (route === "direct" && notice.n !== undefined && notice.head === DIRECT_SEQ_BASE + notice.n) this.#directByN = true
      const resuming = this.#numbered && this.#last !== undefined
      // Opened on the other route: resumed from its place there, which the route answered `head` to.
      const moved = resuming && route !== routeOf(this.#last!)
      const place = moved ? this.places()[route] : this.#last
      this.#numbered = true
      this.#awaiting = false
      if (notice.streamNotice === "reread" || (resuming && (place === undefined || notice.head < place))) {
        if (resuming && this.#n !== undefined && notice.n !== undefined) {
          // The route's own numbers can't place it, but it holds nothing past what came through the other route: what
          // follows is new, and a repeat of what came that way goes by its number.
          if (notice.n <= this.#n) {
            this.#at(notice.head)
            return { kind: "notice" }
          }
          // A device's direct route numbered by the owner's numbers: asked again from the last one had, once. A follower
          // whose first subscription went through the gateway asked it from no place of its own; one asked by its number
          // that's told to read again is past what the device keeps.
          if (route === "direct" && this.#directByN && (notice.streamNotice === "head" || !askedByN)) {
            this.#at(DIRECT_SEQ_BASE + this.#n)
            this.#awaiting = true
            return { kind: "gap", after: DIRECT_SEQ_BASE + this.#n }
          }
        }
        this.#at(notice.head)
        return { kind: "reread" }
      }
      // A new watcher starts at the head; one resuming keeps its place, and what it missed follows.
      this.#at(resuming ? place! : notice.head)
      return { kind: "notice" }
    }
    if (!this.#numbered) return this.#applied(frame.n)
    if (this.#last === undefined) {
      this.#at(frame.seq)
      return this.#applied(frame.n)
    }
    const step = nextStep(this.#last, frame)
    if (step.kind === "apply") {
      this.#awaiting = false
      this.#at(frame.seq)
      return this.#applied(frame.n)
    }
    if (step.kind === "duplicate" || this.#awaiting) return { kind: "duplicate" }
    this.#awaiting = true
    return step
  }

  /** An update next in the stream's own numbers: a repeat when the other route brought it already, by its owner's number. */
  #applied(n: number | undefined): CursorVerdict {
    if (n !== undefined && this.#n !== undefined && n <= this.#n) return { kind: "duplicate" }
    this.#n = n
    return { kind: "apply" }
  }

  /** After a snapshot read the stream again from scratch: whatever it numbered before no longer counts. */
  restart(head?: number): void {
    this.#last = undefined
    this.#n = undefined
    this.#places = {}
    if (head !== undefined) this.#at(head)
    this.#awaiting = false
  }

  #at(seq: number): void {
    this.#last = seq
    this.#places[routeOf(seq)] = seq
  }
}

/**
 * How long a follower waits before following again after its stream ended: at once the first time (with a little
 * jitter, so every device of an account doesn't come back in the same millisecond after a gateway restart), then backing
 * off while it keeps failing.
 */
export function followAgainInMs(failures: number, random: () => number = Math.random): number {
  if (failures <= 0) return Math.round(random() * 100)
  return FOLLOW_BACKOFF_MS[Math.min(failures - 1, FOLLOW_BACKOFF_MS.length - 1)]!
}
const FOLLOW_BACKOFF_MS = [250, 1_000, 2_000, 5_000, 10_000, 30_000] as const

/**
 * A follower of a conversation at work that hears nothing for this long asks its connection whether it's alive
 * (`probe`): a stalled link is found in seconds, not at the next missed heartbeat.
 */
export const SILENT_WHILE_WORKING_MS = 3_000
/** How long a probed connection has to answer before it's replaced. */
export const PROBE_ANSWER_MS = 1_500

import { localWords } from "@mako/protocol/computer-words"
/**
 * How this device's sync is going, as Diagnostics shows it: for each stream it follows of another device's work, how
 * long a traced update took to arrive, the numbers it skipped, the times it read the conversation again whole, and the
 * times its link was replaced, with why; for the account's list, its stream's number, its gaps, and how long a change
 * took from its owner to here. Kept in memory and small, on a Mac's host and in a phone's page alike.
 *
 * Times across devices are each device's own clock: a lag is as good as the two clocks agree, which on devices that
 * keep time is within a few milliseconds.
 */

/** Why a followed stream was followed again. */
type FollowAgainReason = "closed" | "silent" | "gap" | "failed" | "moved"

export type Spread = { samples: number; p50?: number; p95?: number }

type FollowReading = {
  stream: string
  /** What the person knows it by: the conversation's title, or where it runs. */
  label?: string
  frames: number
  /** Of `frames`, those its owner wrote in the compact live form, which this follower said it reads (`live-form.ts`). */
  compact: number
  lastHeardAt?: number
  /** From its owner's emitting a traced update to its arrival here. */
  lagMs: Spread
  gaps: number
  rereads: number
  probes: number
  /** The latest few, newest last. */
  reconnects: Array<{ at: number; why: FollowAgainReason }>
}

export type SyncReadings = {
  at: number
  follows: FollowReading[]
  list: {
    seq?: number
    gaps: Array<{ at: number; after: number; seq: number; why: string }>
    /** From its owner's change to its arrival here, for each row that said when it changed (`changedAt`). */
    changeMs: Spread
    prompted?: PromptedReading
    /** The latest few times this Mac checked with its account, after it was away, before running a turn of its own. */
    ownerChecks?: OwnerCheckReading[]
  }
  /** What this device sends of its own conversations that others watch; absent where it runs none (a phone). */
  owner?: OwnerReading
}

/**
 * What a device sends of its own conversations others watch: how many, and how many of them in the compact live form,
 * which goes where the gateway says every watcher reads it (`negotiated`: its link says so, version 13 on); the rest go
 * whole, as a watcher reads only form 1. Of the compact ones, `patched` go with their history page as what changed
 * (page patches, link version 45 on). And what went again after a reconnect.
 */
export type OwnerReading = { watched: number; compact: number; patched: number; negotiated: boolean; resent: number; notices: number }

/**
 * What ended a time this Mac couldn't hear its account: the host starting, a wake, the account's link opening again,
 * another account, a gap in the account's stream, the account saying this Mac was quiet (`device-quiet`), or a turn
 * about to run here while the account's link is down, which may have been down only on this Mac's side (`unheard`).
 */
export type AwayEnd = "start" | "wake" | "linked" | "account" | "gap" | "quiet" | "unheard"

/** One check (`OwnerCheck`): what began it, when, and how long until it was heard or given up. */
export type OwnerCheckReading = { why: AwayEnd; at: number; outcome: "heard" | "gave-up" | "waiting"; ms?: number }

const KEPT_SAMPLES = 200
const KEPT_RECONNECTS = 8
const KEPT_FOLLOWS = 50
const KEPT_GAPS = 8

function spread(samples: readonly number[]): Spread {
  if (!samples.length) return { samples: 0 }
  const sorted = [...samples].sort((left, right) => left - right)
  const at = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!)
  return { samples: sorted.length, p50: at(0.5), p95: at(0.95) }
}

const keep = <T>(list: T[], item: T, most: number) => {
  list.push(item)
  if (list.length > most) list.splice(0, list.length - most)
}

/** One followed stream's readings, written as its follower hears and loses it. */
export class FollowRecorder {
  label: string | undefined
  #frames = 0
  #compact = 0
  #lastHeardAt: number | undefined
  readonly #lag: number[] = []
  #gaps = 0
  #rereads = 0
  #probes = 0
  readonly #reconnects: Array<{ at: number; why: FollowAgainReason }> = []

  readonly stream: string
  readonly #now: () => number

  constructor(stream: string, now: () => number) {
    this.stream = stream
    this.#now = now
  }

  /** An update arrived; with `emittedAt` when its owner traced it, and `compact` when it came in the compact live form. */
  heard(emittedAt?: number, compact = false): void {
    const at = this.#now()
    this.#frames += 1
    if (compact) this.#compact += 1
    this.#lastHeardAt = at
    if (emittedAt !== undefined) keep(this.#lag, Math.max(0, at - emittedAt), KEPT_SAMPLES)
  }

  gap(): void {
    this.#gaps += 1
  }

  reread(): void {
    this.#rereads += 1
  }

  probe(): void {
    this.#probes += 1
  }

  followedAgain(why: FollowAgainReason): void {
    keep(this.#reconnects, { at: this.#now(), why }, KEPT_RECONNECTS)
  }

  reading(): FollowReading {
    return {
      stream: this.stream,
      ...(this.label && { label: this.label }),
      frames: this.#frames,
      compact: this.#compact,
      ...(this.#lastHeardAt !== undefined && { lastHeardAt: this.#lastHeardAt }),
      lagMs: spread(this.#lag),
      gaps: this.#gaps,
      rereads: this.#rereads,
      probes: this.#probes,
      reconnects: [...this.#reconnects],
    }
  }
}

/**
 * How a read of the account's whole list ended. A failure says its kind (`CloudFailure`), the reads that failed in a
 * row and for how long, and what reads it again: the cloud's own time to ask again (`retryMs`), else whether a sign that
 * may cure it is still to come (`signsLeft`); with neither, only a change or the person reads it again. A success after
 * failures says how many there were. `signedOut`: there's no account to read it for now.
 */
export type ListRead =
  | { failed: string; error: string; reads: number; failingMs: number; signsLeft: boolean; retryMs?: number }
  | { ok: true; failedReads?: number; failingMs?: number }
  | { signedOut: true }

/** What the recorder hears of the account's list (`SyncRecorder.listFollowed`). */
export type ListFollowed = { seq: number } | { gap: { after: number; seq: number; why: string } } | { read: ListRead }

export class SyncRecorder {
  readonly #now: () => number
  readonly #follows = new Map<string, FollowRecorder>()
  #seq: number | undefined
  readonly #gaps: SyncReadings["list"]["gaps"] = []
  readonly #changes: number[] = []
  #owner: (() => OwnerReading) | undefined
  #rows: (() => Iterable<{ promptedAt?: string }>) | undefined
  #ownerChecks: (() => OwnerCheckReading[]) | undefined
  #listListener: ((event: ListFollowed) => void) | undefined

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Hears the account's list as this recorder does: each number reached, each gap and each whole read (the sync areas' registry). */
  listFollowed(listener: (event: ListFollowed) => void): void {
    this.#listListener = listener
  }

  /** The readings of one followed stream, kept while it's among the latest followed. */
  follow(stream: string, label?: string): FollowRecorder {
    let found = this.#follows.get(stream)
    if (!found) {
      found = new FollowRecorder(stream, this.#now)
      this.#follows.set(stream, found)
      for (const oldest of this.#follows.keys()) {
        if (this.#follows.size <= KEPT_FOLLOWS) break
        this.#follows.delete(oldest)
      }
    }
    if (label) found.label = label
    return found
  }

  /** The account's stream reached `seq`. */
  listHeard(seq: number): void {
    this.#seq = seq
    this.#listListener?.({ seq })
  }

  listGap(gap: { after: number; seq: number; why: string }): void {
    keep(this.#gaps, { at: this.#now(), ...gap }, KEPT_GAPS)
    this.#listListener?.({ gap })
  }

  /** A read of the whole list ended. */
  listRead(read: ListRead): void {
    this.#listListener?.({ read })
  }

  /** A row arrived that says when its owner changed it. */
  listChanged(changedAt: string): void {
    const at = Date.parse(changedAt)
    if (Number.isFinite(at)) keep(this.#changes, Math.max(0, this.#now() - at), KEPT_SAMPLES)
  }

  /** Where the account's list as this device holds it is read from. */
  listFrom(read: () => Iterable<{ promptedAt?: string }>): void {
    this.#rows = read
  }

  /** Where what this device sends of its own watched conversations is read from. */
  ownerFrom(read: () => OwnerReading): void {
    this.#owner = read
  }

  /** Where this Mac's checks with its account after it was away are read from. */
  ownerChecksFrom(read: () => OwnerCheckReading[]): void {
    this.#ownerChecks = read
  }

  readings(): SyncReadings {
    return {
      at: this.#now(),
      follows: [...this.#follows.values()].map((follow) => follow.reading()),
      list: {
        ...(this.#seq !== undefined && { seq: this.#seq }),
        gaps: [...this.#gaps],
        changeMs: spread(this.#changes),
        ...(this.#rows && { prompted: prompted(this.#rows()) }),
        ...(this.#ownerChecks && { ownerChecks: this.#ownerChecks() }),
      },
      ...(this.#owner && { owner: this.#owner() }),
    }
  }
}

/**
 * How many of the Sessions the account's list holds say when the person last wrote to them (`promptedAt`), which every
 * rail ranks their projects by; the rest (a terminal's sessions, an owner before link version 14) rank by their start.
 */
type PromptedReading = { sessions: number; said: number }

function prompted(rows: Iterable<{ promptedAt?: string }>): PromptedReading {
  const reading: PromptedReading = { sessions: 0, said: 0 }
  for (const row of rows) {
    reading.sessions++
    if (row.promptedAt) reading.said++
  }
  return reading
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const times = (count: number) => (count === 1 ? "once" : count === 2 ? "twice" : `${count} times`)
const spreadText = (what: string, spread: Spread) =>
  spread.p50 === undefined ? undefined : `${what} in ${spread.p50} ms typically, ${spread.p95} ms at worst`
const REASON_TEXT = { closed: "link dropped", silent: "went silent", gap: "skipped an update", failed: "couldn't follow", moved: "moved route" } as const satisfies Record<FollowAgainReason, string>

/** One followed stream in a line Diagnostics shows: how fast it arrives, and what it took to keep it whole. */
export function describeFollow(follow: FollowReading): string {
  const reasons = [...new Set(follow.reconnects.map((reconnect) => REASON_TEXT[reconnect.why]))]
  return [
    spreadText("updates arrive", follow.lagMs) ?? `${plural(follow.frames, "update")} heard`,
    follow.compact ? `${follow.compact === follow.frames ? "all" : plural(follow.compact, "update")} in the compact form` : undefined,
    follow.gaps ? `${plural(follow.gaps, "skipped update")} asked for again` : undefined,
    follow.rereads ? `read again whole ${times(follow.rereads)}` : undefined,
    follow.reconnects.length ? `followed again ${times(follow.reconnects.length)} (${reasons.join(", ")})` : undefined,
  ].filter(Boolean).join(" · ")
}

/**
 * The account's list in a line: where its stream is, how fast a change arrives, what was read again after a gap, and
 * how many of its Sessions say when you last wrote to them.
 */
export function describeList(list: SyncReadings["list"]): string {
  return [
    list.seq === undefined ? "not followed yet" : `at event ${list.seq}`,
    spreadText("changes arrive", list.changeMs),
    list.gaps.length ? `read whole again after ${plural(list.gaps.length, "gap")}` : undefined,
    list.prompted?.sessions ? `${list.prompted.said} of ${plural(list.prompted.sessions, "Session")} say when you last wrote to them; the rest rank by their start` : undefined,
  ].filter(Boolean).join(" · ")
}

const AWAY_TEXT = {
  start: "Mako started",
  wake: localWords("this Mac woke"),
  linked: "its link came back",
  account: "a sign-in",
  gap: "a gap in the account's list",
  quiet: localWords("the account found this Mac quiet"),
  unheard: "a message while the account's link was down",
} as const satisfies Record<AwayEnd, string>
const duration = (ms: number) => (ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} s`)

/**
 * This Mac's checks with its account before it runs a turn of its own after it was away, in a line: the latest, and
 * how many of the rest it gave up on; undefined before any.
 */
export function describeOwnerChecks(checks: SyncReadings["list"]["ownerChecks"]): string | undefined {
  const latest = checks?.at(-1)
  if (!checks || !latest) return undefined
  const after = AWAY_TEXT[latest.why]
  const gaveUp = checks.slice(0, -1).filter((check) => check.outcome === "gave-up").length
  return [
    latest.outcome === "waiting" ? `checking since ${after}` : latest.outcome === "heard" ? `heard ${duration(latest.ms ?? 0)} after ${after}` : `not heard ${duration(latest.ms ?? 0)} after ${after}, so what waited ran here`,
    gaveUp ? `not heard in time ${times(gaveUp)} before` : undefined,
  ].filter(Boolean).join(" · ")
}

/** What this device sends of its own watched conversations, in a line; undefined when there's nothing to say. */
export function describeOwner(owner: SyncReadings["owner"]): string | undefined {
  if (!owner || (!owner.watched && !owner.resent && !owner.notices)) return undefined
  return [
    `${plural(owner.watched, "conversation")} watched from another device`,
    owner.watched && owner.compact === owner.watched ? "sent compact" : undefined,
    owner.patched ? `${owner.patched === owner.watched ? "each" : owner.patched} with its history page as what changed` : undefined,
    owner.watched > owner.compact
      ? `${owner.compact ? `${owner.watched - owner.compact} ` : ""}sent whole, as ${owner.negotiated ? "a device watching reads only the older form" : "the cloud doesn't say what its watchers read"}`
      : undefined,
    owner.resent ? `${plural(owner.resent, "update")} sent again after a reconnect` : undefined,
    owner.notices ? `${plural(owner.notices, "watcher")} told to read again` : undefined,
  ].filter(Boolean).join(" · ")
}

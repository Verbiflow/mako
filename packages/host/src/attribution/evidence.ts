import type { ActivityMark, Attribution, Author, ChangeKind, ContentRef, MakoWrite, ReportedCall, ReportedEffect } from "@mako/protocol"
import { diffLines, splitLines } from "./line-diff.js"
import { applyPatch } from "./patch.js"
import { within } from "./paths.js"
import { readOnlyCommand } from "./read-only.js"
import type { RanText } from "./scripts.js"
import { WorkingSets } from "./working-set.js"
import { distinct } from "./written.js"
import { insideOf, windowsStyle } from "../base/path-style.js"

/*
 * Who made a change, from what the tracker knows: Mako's own writes, the
 * effects tool calls reported, the paths calls in flight named (in their
 * command lines and in the scripts those ran), and which Threads had
 * anything running. `attribute` is a pure function of a change
 * and this evidence, so the same journal and evidence always give the same
 * author, and a test can state the whole ladder.
 */

/** A change this long before a call or turn was heard to start still counts: the host stamps a start when its batch flushes, 16 ms on. */
export const LEAD_MS = 100
/** A change this long after a call ended is still its own: FSEvents and the harness's report both lag. */
export const TRAIL_MS = 3_000
/** A call this far in when a change lands has run long enough that the person may be working alongside it. */
const STANDING_MS = 120_000
/**
 * Around a call's bounds as a hook marked them (`ReportedCall.exact`): the
 * hook and the file's modification time read the same clock, so a write the
 * tool made falls inside them but for rounding.
 */
const EXACT_SLACK_MS = 20
/** Mako's own writes, which it marks around the operation, lag less. */
const MAKO_TRAIL_MS = 1_500
/** Candidates named in an ambiguous author, at most. */
const MAX_CANDIDATES = 16

export interface Interval {
  kind: "turn" | "call" | "background"
  id: string
  thread: string
  session: string
  turn?: string
  checkout?: string
  cwd?: string
  label?: string
  named: string[]
  /** The Session's native record. */
  record?: string
  /** A call that only reads. */
  readOnly?: boolean
  /** Background work that runs on its own (a command, a monitor). */
  standing?: boolean
  start: number
  /** Null while it runs. */
  end: number | null
}

export interface MakoInterval {
  write: MakoWrite
  start: number
  end: number | null
}

/** What a change looks like to the rules: where, what, when, and its text on each side when known. */
export interface ObservedChange {
  /** Absolute. */
  path: string
  /** A rename's old path, absolute. */
  from?: string
  kind: ChangeKind
  changedAt: number
  /** Events were lost: the change happened some time in this stretch, so no call can be pinned on it. */
  lost?: { from: number; to: number }
  /** Text before and after, for checking a reported patch or content; undefined when not text. */
  before?: string | null
  after?: string | null
  /** The tracked root the path is in, absolute: a folder holding all of it names none of its files. */
  root?: string
  /** An agent this host doesn't run was working where the change was heard, in a few words: timing can't name a Thread then. */
  outsider?: string
  /**
   * When the change was heard, where `changedAt` may not be when it was
   * written: a deletion or rename, a modification time older than the
   * watcher's lag allows (a copy that kept it), in the future, or rounded to
   * the second by a coarse file system. Exact bounds then judge it by this,
   * allowing for the watcher's lag.
   */
  heard?: number
  /** The content's addresses either side, for a hook's own record of the file (`ExactBounds.files`). */
  refs?: { before: ContentRef | null; after: ContentRef | null }
}

/** When something ran: its marks, or a hook's exact bounds (`exact`). */
export interface Span {
  start: number
  end: number | null
  exact?: boolean
}

export const authorOf = (interval: Pick<Interval, "thread" | "session" | "turn">, call?: string, work?: string): Author => {
  const author: Author = { thread: interval.thread, session: interval.session }
  if (interval.turn) author.turn = interval.turn
  if (call) author.call = call
  if (work) author.work = work
  return author
}

const key = (session: string, id: string) => `${session}\u0000${id}`

/**
 * The changes new evidence can give another author: those heard between
 * `from` and `to` (by any of their times), only on or under `paths` when
 * given. The `names` limit applies only to named or proven writes.
 * When a Thread works on more paths, reconsider the changes there that
 * timing alone puts on that Thread.
 */
export type Reach = { from: number; to: number; paths?: readonly string[]; names?: readonly string[] } | { thread: string; paths: readonly string[] }

/** Whether `reach` takes in `change`, whose author stands at `author`. */
export function reaches(reach: Reach, change: ObservedChange, author: Attribution | null): boolean {
  let paths = reach.paths
  if ("thread" in reach) {
    if (author?.certainty !== "window" || author.author.thread !== reach.thread) return false
  } else {
    const heard = change.heard ?? change.changedAt
    const from = Math.min(change.changedAt, heard, change.lost?.from ?? heard)
    const to = Math.max(change.changedAt, heard, change.lost?.to ?? heard)
    if (from > reach.to || to < reach.from) return false
    if (author?.certainty === "named" || author?.certainty === "exact") paths ??= reach.names
  }
  return !paths || paths.some((folder) => within(folder, change.path) || (change.from !== undefined && within(folder, change.from)))
}

/** When something could have written, as far as any rule reads it: an open end runs on. */
interface Extent {
  start: number
  end: number | null
}

/** One Session's intervals and reports, by the same keys as the whole. */
interface SessionEvidence {
  intervals: Map<string, Interval>
  reports: Map<string, ReportedCall>
}

/** Turns, calls, background work, reported effects and Mako's writes, in memory for the stretch attribution looks at. */
export class Evidence {
  /** Every interval by session and id. */
  private readonly intervals = new Map<string, Interval>()
  private readonly reports = new Map<string, ReportedCall>()
  private readonly sessions = new Map<string, SessionEvidence>()
  private readonly writes = new Set<MakoInterval>()
  /** When a call's reported effect on a path proved a change, by call and path: one effect explains one change. */
  private readonly proofs = new Map<string, number>()
  /** What each call's commands ran besides their own lines (`ranTexts`), by call; empty while it's read. */
  private readonly scripts = new Map<string, RanText[]>()
  private readonly callSpans = new Map<ReportedCall, Span | undefined>()
  private readonly intervalSpans = new Map<Interval, Span>()
  private readonly exactSessions = new Map<string, boolean>()
  /** What evidence came since `takeReaches` last asked: the changes it may give another author. */
  private touched: Reach[] = []
  /** Where each Thread's work has been, over its whole history: never pruned with the rest. */
  readonly worked: WorkingSets
  /** Off, every span is read afresh: the reference the caches are checked against. */
  private readonly cached: boolean

  constructor(worked = new WorkingSets(), options: { cached?: boolean } = {}) {
    this.worked = worked
    this.cached = options.cached ?? true
  }

  /** The reaches of evidence since the last call, handed over once. */
  takeReaches(): Reach[] {
    const taken = this.touched
    this.touched = []
    return taken
  }

  /** The reaches not yet taken. */
  reaching(): readonly Reach[] {
    return this.touched
  }

  // Publish only after the journal accepts the merged edge. Another follower can finish this same call.
  mark(mark: ActivityMark, persist?: (interval: Interval) => void): Interval {
    const id = key(mark.session, `${mark.kind}:${mark.id}`)
    const previous = this.intervals.get(id)
    const call = mark.kind === "call" ? this.reports.get(key(mark.session, mark.id)) : undefined
    const was = [...(previous ? this.extentsOf(previous) : []), call && this.callSpan(call)]
    const interval: Interval = previous ? { ...previous } : {
      kind: mark.kind,
      id: mark.id,
      thread: mark.thread,
      session: mark.session,
      turn: mark.turn ?? (mark.kind === "turn" ? mark.id : undefined),
      checkout: mark.checkout,
      cwd: mark.cwd,
      label: mark.label,
      named: mark.named ?? [],
      record: mark.record,
      start: mark.at,
      end: null,
    }
    if (mark.named) interval.named = [...new Set([...interval.named, ...mark.named])]
    if (mark.checkout) interval.checkout = mark.checkout
    if (mark.cwd) interval.cwd = mark.cwd
    if (mark.label) interval.label = mark.label
    if (mark.record) interval.record = mark.record
    if (mark.readOnly) interval.readOnly = true
    if (mark.standing) interval.standing = true
    if (mark.edge === "start") interval.start = Math.min(interval.start, mark.at)
    else interval.end = Math.max(mark.at, interval.start)
    persist?.(interval)
    this.workedMore(mark.thread, { cwd: mark.cwd, named: mark.named ?? [] })
    this.intervals.set(id, interval)
    this.sessionOf(mark.session).intervals.set(id, interval)
    this.forget(previous, call)
    // A mark alone competes with a named writer only where it names a path. Keep every name
    // from both edges. With a report the mark can also move the span of any of its effects.
    this.touch(mark.session, { interval, names: call ? this.competingPaths(interval, call) : interval.named, call: mark.kind === "call" ? mark.id : undefined }, [...was, ...this.extentsOf(interval), call && this.callSpan(call)])
    return interval
  }

  report(call: ReportedCall, persist?: (merged: ReportedCall) => void): void {
    const id = key(call.session, call.call)
    const known = this.reports.get(id)
    const marked = this.intervals.get(key(call.session, `call:${call.call}`))
    const was = [known && this.callSpan(known), ...(marked ? this.extentsOf(marked) : [])]
    const exactBefore = this.exactSession(call.session)
    // A hook's bounds and the stream's report of the same call arrive apart: each keeps what the other lacks.
    const exact = call.exact ?? known?.exact
    const merged: ReportedCall = known ? { ...known, ...call, effects: call.effects.length ? call.effects : known.effects } : { ...call }
    if (exact) merged.exact = exact
    if (known?.endedAt !== undefined && merged.endedAt !== undefined) merged.endedAt = Math.max(known.endedAt, merged.endedAt)
    persist?.(merged)
    if (call.status !== "refused") this.workedMore(call.thread, { named: [], effects: call.effects.filter((effect) => !seen(effect)) })
    this.reports.set(id, merged)
    const own = this.sessionOf(call.session)
    own.reports.set(id, merged)
    // Only this call's spans moved, and its Session's turns' when a hook now bounds its calls or no longer does.
    this.forget(marked, known)
    this.exactSessions.delete(call.session)
    if (exactBefore !== this.exactSession(call.session)) for (const interval of own.intervals.values()) if (interval.kind === "turn") this.intervalSpans.delete(interval)
    this.touch(call.session, { call: call.call, names: this.competingPaths(marked, merged, known) }, [...was, this.callSpan(merged), ...(marked ? this.extentsOf(marked) : []), exact && { start: exact.start, end: exact.detached ? null : exact.end }])
    // A turn's span is exact once a hook bounds its Session's calls, and `between` reads every one of them.
    if (exactBefore !== this.exactSession(call.session)) this.touchTurns(call.session)
  }

  /** A named or proven change can only gain or lose a competitor on a path the call names.
   * Commands and the scripts they ran can name a file by its contents alone. */
  private competingPaths(marked: Interval | undefined, call: ReportedCall, previous?: ReportedCall): string[] | undefined {
    if (this.ranBy(call.session, call.call)?.length) return undefined
    const paths = [...(marked?.named ?? [])]
    for (const report of [previous, call]) {
      if (!report) continue
      for (const file of report.exact?.files ?? []) paths.push(file.path)
      for (const effect of report.effects) {
        if (effect.kind === "command") {
          if (!readOnlyReport(report)) return undefined
          continue
        }
        if (effect.kind === "rename") paths.push(effect.from, effect.to)
        else paths.push(effect.path)
      }
    }
    return paths
  }

  /** Text a reported call's commands ran, read as it was when the call started: it names files as the command line does. */
  ran(session: string, call: string, texts: readonly RanText[]): void {
    const id = key(session, call)
    const report = this.reports.get(id)
    if (!report) return
    this.scripts.set(id, [...(this.scripts.get(id) ?? []), ...texts])
    if (texts.length) this.touchTimes([this.callSpan(report)])
  }

  /** What a call's commands ran, as far as read; undefined before it's asked for. */
  ranBy(session: string, call: string): readonly RanText[] | undefined {
    return this.scripts.get(key(session, call))
  }

  /** A call's report as it stands, every report of it merged. */
  reportOf(session: string, call: string): ReportedCall | undefined {
    return this.reports.get(key(session, call))
  }

  /** A write of Mako's from `at`, to `end` when it's known it ended. */
  makoStart(write: MakoWrite, at: number, end: number | null = null): MakoInterval {
    const interval: MakoInterval = { write, start: at, end: end === null ? null : Math.max(at, end) }
    this.writes.add(interval)
    this.touched.push({ from: at - LEAD_MS, to: (interval.end ?? Infinity) + MAKO_TRAIL_MS, paths: write.paths })
    return interval
  }

  /** A write of Mako's that `makoStart` began ended at `at`: changes after it are no longer its. */
  makoEnd(interval: MakoInterval, at: number): void {
    interval.end = Math.max(interval.start, at)
    this.touched.push({ from: interval.start - LEAD_MS, to: Infinity, paths: interval.write.paths })
  }

  /** The change at `changedAt` on `path` came out `exact` for `author`'s call. */
  proved(author: Author, path: string, changedAt: number): void {
    if (!author.call) return
    const id = `${key(author.session, author.call)}\u0000${path}`
    const known = this.proofs.get(id)
    if (known !== undefined && known <= changedAt) return
    this.proofs.set(id, changedAt)
    // A later change there that the call's span covers is now someone else's write.
    const report = this.reports.get(key(author.session, author.call))
    const marked = this.intervals.get(key(author.session, `call:${author.call}`))
    this.touchTimes([report && this.callSpan(report), ...(marked ? this.extentsOf(marked) : [])], { paths: [path] })
  }

  /** When this call's effect on `path` proved a change, if it did. */
  provedAt(session: string, call: string, path: string): number | undefined {
    return this.proofs.get(`${key(session, call)}\u0000${path}`)
  }

  /**
   * A call's span: a hook's exact bounds, else its report's times, else its
   * activity marks. Exact bounds end when the tool returned or when its
   * result reached the stream, whichever is later: the harness runs the
   * person's own hooks (a formatter after an edit) between the two.
   */
  callSpan(report: ReportedCall): Span | undefined {
    if (!this.cached) return this.readCallSpan(report)
    if (this.callSpans.has(report)) return this.callSpans.get(report)
    const span = this.readCallSpan(report)
    // A caller's own copy is never told when its marks move: only the report kept here is cached.
    if (this.reports.get(key(report.session, report.call)) === report) this.callSpans.set(report, span)
    return span
  }

  private readCallSpan(report: ReportedCall): Span | undefined {
    const marked = this.intervals.get(key(report.session, `call:${report.call}`))
    if (report.exact && !report.exact.detached) {
      return { start: report.exact.start, end: Math.max(report.exact.end, report.endedAt ?? 0, marked?.end ?? 0), exact: true }
    }
    const start = report.startedAt ?? marked?.start
    if (start === undefined) return undefined
    const end = report.endedAt ?? marked?.end ?? (report.status === "running" ? null : start)
    return { start, end }
  }

  /** When an interval ran: a call's exact bounds when a hook marked them; a turn's are exact when its session's calls are. */
  span(interval: Interval): Span {
    if (!this.cached) return this.readSpan(interval)
    const known = this.intervalSpans.get(interval)
    if (known) return known
    const span = this.readSpan(interval)
    this.intervalSpans.set(interval, span)
    return span
  }

  private readSpan(interval: Interval): Span {
    if (interval.kind === "call") {
      const report = this.reports.get(key(interval.session, interval.id))
      const span = report && this.callSpan(report)
      if (span?.exact) return span
    }
    if (interval.kind === "turn" && this.exactSession(interval.session)) return { start: interval.start, end: interval.end, exact: true }
    return { start: interval.start, end: interval.end }
  }

  /** Whether a hook marks this session's calls (`ReportedCall.exact`). */
  private exactSession(session: string): boolean {
    const known = this.cached ? this.exactSessions.get(session) : undefined
    if (known !== undefined) return known
    let exact = false
    for (const report of this.sessions.get(session)?.reports.values() ?? []) if (report.exact && !report.exact.detached) { exact = true; break }
    this.exactSessions.set(session, exact)
    return exact
  }

  /** An interval's span and its call's, read again when next asked. */
  private forget(interval: Interval | undefined, report: ReportedCall | undefined): void {
    if (interval) this.intervalSpans.delete(interval)
    if (report) this.callSpans.delete(report)
  }

  /** Every pending change asks about the same spans; only new marks, reports or pruning change them. */
  private clearSpans(): void {
    this.callSpans.clear()
    this.intervalSpans.clear()
    this.exactSessions.clear()
  }

  private sessionOf(session: string): SessionEvidence {
    let found = this.sessions.get(session)
    if (!found) this.sessions.set(session, (found = { intervals: new Map(), reports: new Map() }))
    return found
  }

  /** An interval's own marks and the span the rules read for it, which a hook's bounds can move. */
  private extentsOf(interval: Interval): Extent[] {
    return [{ start: interval.start, end: interval.end }, this.span(interval)]
  }

  private workedMore(thread: string, activity: Parameters<WorkingSets["add"]>[1]): void {
    const added = this.worked.add(thread, activity)
    if (added.length) this.touched.push({ thread, paths: added })
  }

  /** The changes something spanning `extents` could cover, on or under `paths` when given. */
  private touchTimes(extents: readonly (Extent | undefined | false)[], scope?: { paths?: readonly string[]; names?: readonly string[] }): { from: number; to: number } | undefined {
    let from = Infinity
    let to = -Infinity
    for (const extent of extents) {
      if (!extent) continue
      from = Math.min(from, extent.start)
      to = Math.max(to, extent.end ?? Infinity)
    }
    if (from === Infinity) return undefined
    this.touched.push({ from: from - LEAD_MS, to: to + TRAIL_MS, ...scope })
    return { from, to }
  }

  /**
   * What a Session's interval or call, spanning `extents` before and after,
   * can change: the changes it covers, and, where a hook bounds the
   * Session's calls, those whose turn `between` judges by it. That reads
   * the calls either side of a change, so a call moves the answer from the
   * start of the call before it on.
   */
  private touch(session: string, moved: { interval?: Interval; call?: string; names?: readonly string[] }, extents: readonly (Extent | undefined | false)[]): void {
    const times = this.touchTimes(extents, moved.names && { names: moved.names })
    if (!times || !this.exactSession(session)) return
    const turns = this.turnsOf(session)
    if (!turns) return
    let previous = -Infinity
    for (const span of this.callsOf(session, moved)) if (span.start <= times.from && span.start > previous) previous = span.start
    this.touched.push({ from: Math.max(previous - LEAD_MS, turns.from), to: turns.to })
  }

  /** Every change a turn of this Session covers. */
  private touchTurns(session: string): void {
    const turns = this.turnsOf(session)
    if (turns) this.touched.push(turns)
  }

  /** Where this Session's turns could cover a change, end to end; undefined with none. */
  private turnsOf(session: string): { from: number; to: number } | undefined {
    let from = Infinity
    let to = -Infinity
    for (const interval of this.sessions.get(session)?.intervals.values() ?? []) {
      if (interval.kind !== "turn") continue
      from = Math.min(from, interval.start)
      to = Math.max(to, interval.end ?? Infinity)
    }
    return from === Infinity ? undefined : { from: from - LEAD_MS, to: to + TRAIL_MS }
  }

  /** The spans `between` reads for a Session, but those of the interval or call that moved. */
  private *callsOf(session: string, except: { interval?: Interval; call?: string }): Generator<Span> {
    const own = this.sessions.get(session)
    if (!own) return
    for (const interval of own.intervals.values())
      if (interval.kind !== "turn" && interval !== except.interval && !(interval.kind === "call" && interval.id === except.call)) yield this.span(interval)
    for (const report of own.reports.values()) {
      if (report.call === except.call || report.status === "refused") continue
      const span = this.callSpan(report)
      if (span) yield span
    }
  }

  /**
   * Whether `change` falls where a turn whose calls a hook bounds wrote
   * nothing: while the model wrote a call (or the person approved it) before
   * the tool ran, or between a call's end and the next one's start. Only a
   * call writes, and every one of this session's is accounted for. A call
   * that left work running, and the stretch after the turn's last call (the
   * person's own hooks run as it stops), are no such stretch.
   */
  between(turn: Interval, change: ObservedChange): boolean {
    if (turn.kind !== "turn" || change.lost || change.heard !== undefined || !this.exactSession(turn.session)) return false
    const at = change.changedAt
    const own = this.sessions.get(turn.session)
    if (!own) return false
    const found: Span[] = []
    let writing = false
    for (const interval of own.intervals.values()) {
      if (interval.kind === "turn") continue
      const span = this.span(interval)
      if (span.exact && interval.start - LEAD_MS <= at && at < span.start - EXACT_SLACK_MS) writing = true
      found.push(span)
    }
    for (const report of own.reports.values()) {
      if (report.status === "refused") continue
      // Work a call left running before the change may have written it.
      if (report.exact?.detached && report.exact.start <= at) return false
      const span = this.callSpan(report)
      if (span) found.push(span)
    }
    let ended: Span | undefined
    let next = false
    for (const span of found) {
      if (covers(span, change)) return false
      if (span.start > at) next = true
      else if (span.end !== null && span.end < at && (ended?.end === undefined || ended.end === null || span.end > ended.end)) ended = span
    }
    return writing || (Boolean(ended?.exact) && next)
  }

  calls(): IterableIterator<ReportedCall> {
    return this.reports.values()
  }

  all(): IterableIterator<Interval> {
    return this.intervals.values()
  }

  makoWrites(): IterableIterator<MakoInterval> {
    return this.writes.values()
  }

  /** The Sessions with anything running at `at`: those whose folder holds `path`, else every one. */
  sessionsAt(at: number, path: string): Set<string> {
    const inside = new Set<string>()
    const all = new Set<string>()
    for (const interval of this.intervals.values()) {
      if (!spans(interval.start, interval.end, at)) continue
      all.add(interval.session)
      const folder = interval.checkout ?? interval.cwd
      if (folder && within(folder, path)) inside.add(interval.session)
    }
    return inside.size ? inside : all
  }

  /**
   * When the earliest call still running or just ended at `now` started;
   * Infinity when none is. A change it could still be said to have made, one
   * from `TRAIL_MS` before that on, isn't quiet yet.
   */
  liveSince(now: number): number {
    let since = Infinity
    for (const report of this.reports.values()) {
      const span = this.callSpan(report)
      if (span && (span.end === null || span.end + TRAIL_MS > now)) since = Math.min(since, span.start)
    }
    for (const interval of this.intervals.values())
      if (interval.kind === "call" && (interval.end === null || interval.end + TRAIL_MS > now)) since = Math.min(since, interval.start)
    return since
  }

  /** Forget what ended before `before`, which no unsettled change can reach. */
  prune(before: number): void {
    for (const [id, interval] of this.intervals)
      if (interval.end !== null && interval.end + TRAIL_MS < before) {
        this.intervals.delete(id)
        this.sessions.get(interval.session)?.intervals.delete(id)
      }
    // A call's span reads its marks, some of them gone now.
    this.clearSpans()
    for (const [id, report] of this.reports) {
      const span = this.callSpan(report)
      if (!span || (span.end !== null && span.end + TRAIL_MS < before)) {
        this.reports.delete(id)
        this.sessions.get(report.session)?.reports.delete(id)
      }
    }
    for (const [session, own] of this.sessions) if (!own.intervals.size && !own.reports.size) this.sessions.delete(session)
    for (const id of this.proofs.keys()) if (!this.reports.has(id.slice(0, id.lastIndexOf("\u0000")))) this.proofs.delete(id)
    for (const id of this.scripts.keys()) if (!this.reports.has(id)) this.scripts.delete(id)
    for (const write of this.writes) if (write.end !== null && write.end + MAKO_TRAIL_MS < before) this.writes.delete(write)
    this.clearSpans()
  }
}

const spans = (start: number, end: number | null, at: number, lead = LEAD_MS, trail = TRAIL_MS) =>
  start - lead <= at && (end === null || at <= end + trail)

/**
 * Whether a change could have happened while something ran. Within exact
 * bounds by when the file was written, give or take rounding; or, for a
 * change timed by when it was heard, up to the watcher's lag after. Within
 * bounds the stream marked, with the lead and trail its lag needs.
 */
function covers(span: Span, change: ObservedChange): boolean {
  if (!span.exact) return spans(span.start, span.end, change.changedAt)
  if (change.heard !== undefined) return spans(span.start, span.end, change.heard, EXACT_SLACK_MS, TRAIL_MS)
  return spans(span.start, span.end, change.changedAt, EXACT_SLACK_MS, EXACT_SLACK_MS)
}
const overlaps = (start: number, end: number | null, from: number, to: number) => start - LEAD_MS <= to && (end === null || end + TRAIL_MS >= from)

/** A file the harness only saw change while the call ran: any process's write in that stretch is listed the same way. */
const seen = (effect: ReportedEffect) => "seen" in effect && effect.seen === true

const readOnlyReports = new WeakMap<ReportedCall, boolean>()
/** A reported call that only read: reads, and command lines that only inspect. */
function readOnlyReport(report: ReportedCall): boolean {
  let found = readOnlyReports.get(report)
  if (found === undefined) {
    found = report.effects.length > 0 && report.effects.every((effect) => effect.kind === "read" || seen(effect) || (effect.kind === "command" && readOnlyCommand(effect.command)))
    readOnlyReports.set(report, found)
  }
  return found
}

interface Claim {
  effect: "create" | "modify" | "write" | "delete" | "rename"
  proven: boolean
  conflict?: boolean
}

/** Which effect, if any, a reported call claims for this change, and whether the content proves it. */
export function claim(effects: readonly ReportedEffect[], change: ObservedChange, status: ReportedCall["status"]): Claim | undefined {
  for (const effect of effects) {
    if (seen(effect)) continue
    switch (effect.kind) {
      case "create":
      case "write": {
        if (effect.path !== change.path) break
        if (change.kind !== "create" && change.kind !== "modify") return { effect: effect.kind, proven: false, conflict: true }
        const proven = effect.content !== undefined && change.after === effect.content
        // A harness's add-file over a path that exists overwrites it: its whole content proves that, and nothing less does.
        if (effect.kind === "create" && change.kind !== "create") {
          if (proven) return { effect: "write", proven }
          if (effect.content !== undefined) return { effect: "write", proven, conflict: true }
          break
        }
        return { effect: effect.kind, proven, conflict: !proven && effect.content !== undefined }
      }
      case "modify": {
        if (effect.path !== change.path) break
        if (change.kind !== "modify") return { effect: "modify", proven: false, conflict: true }
        const proven = change.before !== undefined && change.before !== null && change.after !== undefined && provenModify(effect, change.before, change.after)
        return { effect: "modify", proven, conflict: !proven && (effect.patch !== undefined || Boolean(effect.edits?.length)) }
      }
      case "delete":
        if (effect.path === change.path) {
          const proven = change.kind === "delete" && status === "completed"
          return { effect: "delete", proven, conflict: !proven }
        }
        break
      case "rename":
        if (change.kind === "rename" && effect.to === change.path && effect.from === change.from) return { effect: "rename", proven: status === "completed", conflict: status !== "completed" }
        if ((change.kind === "delete" && effect.from === change.path) || (change.kind === "create" && effect.to === change.path)) return { effect: "rename", proven: status === "completed", conflict: status !== "completed" }
        break
      case "read":
      case "command":
        break
    }
  }
  return undefined
}

/** A hook's own record of a file it saw the call change (`ExactBounds.files`): exactly this change, by content on both sides. */
function hashed(report: ReportedCall, change: ObservedChange): Claim | undefined {
  const refs = change.refs
  if (!refs || change.from) return undefined
  const file = report.exact?.files?.find((item) => item.path === change.path)
  if (!file) return undefined
  const proven = file.before === refs.before && file.after === refs.after
  return { effect: refs.before === null ? "create" : refs.after === null ? "delete" : "modify", proven, conflict: !proven }
}

/** Whether the reported patch or edits, applied to `before`, give exactly `after`. */
function provenModify(effect: Extract<ReportedEffect, { kind: "modify" }>, before: string, after: string | null): boolean {
  if (after === null) return false
  if (effect.patch !== undefined && applyPatch(before, effect.patch) === after) return true
  if (!effect.edits?.length) return false
  let text = before
  for (const edit of effect.edits) {
    if (!text.includes(edit.old)) return false
    text = edit.all ? text.split(edit.old).join(edit.new) : text.replace(edit.old, () => edit.new)
  }
  return text === after
}

/**
 * How a call names this path: the path itself, or a folder holding it below the call's checkout and below
 * the path's tracked root. A command run at a repository's root (its cwd, after a `cd` into one repository
 * of a project folder) names none of that repository's files by its folder alone.
 */
function naming(interval: Interval | undefined, report: ReportedCall | undefined, change: ObservedChange): "target" | "command" | undefined {
  const checkout = interval?.checkout ?? report?.checkout
  const paths = [change.path, ...(change.from ? [change.from] : [])]
  const broad = (named: string) => Boolean((checkout && within(named, checkout)) || (change.root && within(named, change.root)))
  const names = (named: string) => paths.some((path) => path === named) ? "target" : paths.some((path) => within(named, path) && !broad(named)) ? "command" : undefined
  let found: "target" | "command" | undefined
  const consider = (named: string) => {
    const by = names(named)
    if (by === "target" || (by && !found)) found = by
  }
  for (const named of interval?.named ?? []) consider(named)
  for (const effect of report?.effects ?? []) {
    if (effect.kind === "command") {
      for (const named of effect.named ?? []) consider(named)
      if (effect.cwd) consider(effect.cwd)
    } else if (effect.kind !== "read" && effect.kind !== "rename" && !seen(effect)) consider(effect.path)
  }
  return found
}

/**
 * A command whose text holds lines the change added, a block two writers
 * wouldn't type alike: a heredoc, a script's string, an inline replace. It
 * wrote them, though it named no path.
 */
function echoed(report: ReportedCall, change: ObservedChange): "content" | undefined {
  const commands = report.effects.flatMap((effect) => (effect.kind === "command" ? [effect.command] : []))
  if (!commands.length) return undefined
  return addedBlocks(change).some((block) => commands.some((command) => command.includes(block))) ? "content" : undefined
}

/**
 * A command whose text spells out the changed file, where the parsed
 * command names nothing (`namedPaths` leaves out a script's strings, a
 * heredoc's body, an option's value): `plt.savefig("tide.png")` in a
 * heredoc, `--screenshot=shot.png`, `-o out/report.pdf`. The text it ran
 * counts the same (`ranTexts`): `draw.py`'s for `python3 draw.py`, a
 * package script's for `npm run gen`, the Makefile's rules for `make`, each
 * as it was when the command started. A save of the person's while the
 * command runs, of a file none of that spells, stays only timing's.
 */
function spelled(report: ReportedCall, change: ObservedChange, ran: readonly RanText[]): "command" | undefined {
  for (const effect of report.effects) if (effect.kind === "command" && spellsPath(effect.command, change.path, [effect.cwd])) return "command"
  return ran.some((item) => spellsPath(item.text, change.path, item.folders)) ? "command" : undefined
}

/**
 * Whether `text` spells `path`: from one of `folders` (`./` and all), or
 * absolute, as a whole word: between quotes, spaces, `=`, `:`, `,`,
 * parentheses or redirects, never inside a longer path. Only a name that
 * reads as a file's (a dot or a folder in it) counts, so a word that happens
 * to match doesn't.
 */
function spellsPath(text: string, path: string, folders: readonly (string | undefined)[]): boolean {
  const names = [path]
  for (const folder of folders) {
    if (!folder || folder === path || !within(folder, path)) continue
    const inside = insideOf(folder, path)
    names.push(inside, `./${inside}`)
    // On Windows a command spells it either way.
    if (windowsStyle(folder)) names.push(inside.replaceAll("/", "\\"), `.\\${inside.replaceAll("/", "\\")}`)
  }
  return names.some((name) => /[./]/.test(name) && spells(text, name))
}

/** Characters a file's name ends at in a command's text. */
const WORD_EDGE = /[\s'"`=:,;()<>|&]/

/** Whether `name` stands in `text` as a whole word. */
function spells(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = at === 0 ? " " : text[at - 1]!
    const after = text[at + name.length] ?? " "
    if (WORD_EDGE.test(before) && WORD_EDGE.test(after)) return true
  }
  return false
}

/** A change's added stretches distinct enough to tell writers apart, each as one string; a change is re-attributed often, so this runs once. */
const blocks = new WeakMap<ObservedChange, string[]>()
function addedBlocks(change: ObservedChange): string[] {
  let found = blocks.get(change)
  if (found) return found
  found = []
  // A created file's `before` is null; undefined on either side means it isn't text.
  if (change.before !== undefined && change.after !== undefined && change.after !== null) {
    const after = splitLines(change.after)
    for (const hunk of diffLines(splitLines(change.before ?? ""), after)) {
      const added = after.slice(hunk.b, hunk.b + hunk.added)
      if (added.length && distinct(added)) found.push(added.join("").replace(/\r?\n$/, ""))
    }
  }
  blocks.set(change, found)
  return found
}

const NAMING_RANK = { effect: 3, content: 3, target: 2, command: 1 } as const

/** At most this many, the newest first, deduplicated by Session. */
function candidates(found: readonly Author[]): Author[] {
  const seen = new Map<string, Author>()
  for (const author of found) seen.set(`${author.thread}\u0000${author.session}`, author)
  return [...seen.values()].slice(0, MAX_CANDIDATES)
}

const PREFERENCE = { call: 0, background: 1, turn: 2 } as const

/**
 * Which of one Thread's intervals a change at `at` is better put on: one
 * still open then over one it only trails, then a call over background work
 * over a turn, then the later.
 */
function closer(interval: Interval, than: Interval, at: number): boolean {
  const open = (item: Interval) => item.end === null || item.end >= at
  if (open(interval) !== open(than)) return open(interval)
  if (PREFERENCE[interval.kind] !== PREFERENCE[than.kind]) return PREFERENCE[interval.kind] < PREFERENCE[than.kind]
  return interval.start > than.start
}

/**
 * The author of `change`, and how sure: Mako's own write, then an effect a
 * call reported (exact when the content proves it), then a call that named
 * the path, then the one Thread running in that checkout. Lost events cap it
 * at `window`: no call can be pinned on a change that could have happened
 * any time in the gap.
 */
export function attribute(change: ObservedChange, evidence: Evidence): Attribution {
  const at = change.changedAt
  const paths = [change.path, ...(change.from ? [change.from] : [])]
  if (!change.lost) {
    for (const write of evidence.makoWrites()) {
      if (!spans(write.start, write.end, at, LEAD_MS, MAKO_TRAIL_MS)) continue
      if (!write.write.paths.some((folder) => paths.some((path) => within(folder, path)))) continue
      return write.write.kind === "editor" ? { certainty: "person", via: "editor" } : { certainty: "mako", operation: write.write.operation }
    }
    // A call whose effect on this path explained an earlier change already: a later change there is someone else's write.
    const spent = (session: string, call: string) => (evidence.provedAt(session, call, change.path) ?? Infinity) < at
    const exact: { author: Author; effect: "create" | "modify" | "write" | "delete" | "rename"; start: number }[] = []
    const named: { author: Author; by: keyof typeof NAMING_RANK; start: number }[] = []
    const uncertain: Author[] = []
    for (const report of evidence.calls()) {
      if (report.status === "refused") continue
      const span = evidence.callSpan(report)
      if (!span || !covers(span, change)) continue
      const author = authorOf(report, report.call)
      const claimed = hashed(report, change) ?? claim(report.effects, change, report.status)
      // A failed tool may have finished some writes. Only matching content or a hook's
      // before and after hashes can distinguish those from somebody else's changes.
      if (claimed?.proven) exact.push({ author, effect: claimed.effect, start: span.start })
      else if (claimed && (report.status === "failed" || claimed.conflict)) uncertain.push(author)
      else if (spent(report.session, report.call)) continue
      else if (claimed) named.push({ author, by: "effect", start: span.start })
      else if (!readOnlyReport(report)) {
        const by = naming(undefined, report, change) ?? echoed(report, change) ?? spelled(report, change, evidence.ranBy(report.session, report.call) ?? [])
        if (by && report.status === "failed") uncertain.push(author)
        else if (by) named.push({ author, by, start: span.start })
      }
    }
    for (const interval of evidence.all()) {
      if (interval.kind === "turn" || interval.readOnly || !covers(evidence.span(interval), change)) continue
      if (interval.kind === "call" && spent(interval.session, interval.id)) continue
      const by = naming(interval, undefined, change)
      if (!by) continue
      const author = authorOf(interval, interval.kind === "call" ? interval.id : undefined, interval.kind === "background" ? interval.id : undefined)
      if (interval.kind === "call" && evidence.reportOf(interval.session, interval.id)?.status === "failed") uncertain.push(author)
      else named.push({ author, by, start: interval.start })
    }
    const threads = (found: readonly { author: Author }[]) => new Set(found.map((item) => item.author.thread))
    if (exact.length) {
      if (threads(exact).size > 1) return { certainty: "ambiguous", candidates: candidates(exact.map((item) => item.author)), reason: "several-threads" }
      const latest = exact.reduce((best, item) => (item.start >= best.start ? item : best))
      return { certainty: "exact", author: latest.author, effect: latest.effect }
    }
    // A target or a nearby call cannot explain bytes that disagree with the report.
    if (uncertain.length) {
      const possible = candidates([...uncertain, ...named.map(item => item.author)])
      return { certainty: "ambiguous", candidates: possible, reason: new Set(possible.map(item => item.thread)).size > 1 ? "several-threads" : "outside-mako" }
    }
    if (named.length) {
      if (threads(named).size > 1) return { certainty: "ambiguous", candidates: candidates(named.map((item) => item.author)), reason: "several-threads" }
      const best = named.reduce((top, item) => NAMING_RANK[item.by] > NAMING_RANK[top.by] || (NAMING_RANK[item.by] === NAMING_RANK[top.by] && item.start >= top.start) ? item : top)
      return { certainty: "named", author: best.author, by: best.by }
    }
  }
  const from = change.lost?.from ?? at
  const to = change.lost?.to ?? at
  const running = new Map<string, Interval>()
  for (const interval of evidence.all()) {
    // A call that only reads leaves its Thread running only as its turn is.
    if (interval.readOnly && !change.lost) continue
    if (!(change.lost ? overlaps(interval.start, interval.end, from, to) : covers(evidence.span(interval), change) && !evidence.between(interval, change))) continue
    const held = running.get(interval.thread)
    if (!held || closer(interval, held, to)) running.set(interval.thread, interval)
  }
  const nobody = (): Attribution => (change.outsider ? { certainty: "ambiguous", candidates: [], reason: "outside-mako" } : { certainty: "person", via: "no-activity" })
  if (!running.size) return nobody()
  const author = (interval: Interval) => authorOf(interval, interval.kind === "call" ? interval.id : undefined, interval.kind === "background" ? interval.id : undefined)
  const reaching = reachingThreads(change, evidence)
  const holding = [...running.values()].filter((interval) => {
    const folder = interval.checkout ?? interval.cwd
    return folder !== undefined && paths.some((path) => within(folder, path))
  })
  // A project folder holds several repositories: a Thread working from it counts for a change in one of them only through work there.
  const root = change.root
  const scoped = change.lost || !root ? holding : holding.filter((interval) => reaching.has(interval.thread) || (interval.checkout !== undefined && within(root, interval.checkout)))
  const inside = scoped.length ? scoped : holding
  if (inside.length === 1) {
    const interval = inside[0]!
    // A failed call can reach a sibling file through its working folder. That alone cannot own the save.
    const failed = interval.kind === "call" && evidence.reportOf(interval.session, interval.id)?.status === "failed"
    if ((change.outsider || failed) && !change.lost) return { certainty: "ambiguous", candidates: [author(interval)], reason: "outside-mako" }
    const window: Extract<Attribution, { certainty: "window" }> = { certainty: "window", author: author(interval), during: interval.kind }
    if (interval.end !== null && to > interval.end) window.trailing = true
    if (interval.standing || (interval.kind === "call" && from - interval.start > STANDING_MS)) window.standing = true
    const reached = evidence.worked.reached(interval.thread, change.path, root)
    if (reached) window.reached = reached
    return window
  }
  if (inside.length > 1 || change.lost) {
    return { certainty: "ambiguous", candidates: candidates((inside.length ? inside : [...running.values()]).map(author)), reason: change.lost ? "lost-events" : "several-threads" }
  }
  // Threads working in other checkouts reach this one only through a call that went there.
  const outside = [...running.values()].filter((interval) => reaching.has(interval.thread))
  if (!outside.length) return nobody()
  return { certainty: "ambiguous", candidates: candidates(outside.map(author)), reason: "outside-checkout" }
}

/**
 * Threads with a call or background work running at the change whose folder or
 * named paths are inside the change's repository, or hold the path itself.
 */
function reachingThreads(change: ObservedChange, evidence: Evidence): Set<string> {
  const reaches = (folder: string) => (change.root !== undefined && within(change.root, folder)) || within(folder, change.path)
  const found = new Set<string>()
  for (const interval of evidence.all()) {
    if (interval.kind === "turn" || interval.readOnly || !covers(evidence.span(interval), change)) continue
    if ([interval.cwd, ...interval.named].some((folder) => folder !== undefined && reaches(folder))) found.add(interval.thread)
  }
  for (const report of evidence.calls()) {
    const span = evidence.callSpan(report)
    if (!span || !covers(span, change) || readOnlyReport(report)) continue
    const folders = report.effects.flatMap((effect) => effect.kind === "command" ? [effect.cwd, ...(effect.named ?? [])] : effect.kind === "rename" ? [effect.from, effect.to] : [effect.path])
    if (folders.some((folder) => folder !== undefined && reaches(folder))) found.add(report.thread)
  }
  return found
}

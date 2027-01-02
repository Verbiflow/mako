import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { decisionWords, FIN_WORD, reportAsk, reportPhase, reportWord, UNFINISHED_WORDS, waitingWords, type Notice, type Report } from "../contracts/agents.js"
import { appendFinReports, FIN_REPORTS_MAX, type FinReportCard } from "../contracts/fin-reports.js"
import { settleCall, type ReportAction } from "../contracts/report-actions.js"
import { FROM_AGENTS } from "../contracts/children.js"
import { collisionLine, FOCUS_MS, HOLD_RESULTS_MS, quietLine, scopeDriftLine, WAKE_COALESCE_MS } from "../contracts/children.js"
import { SessionIdSchema, type Actor } from "../contracts/thread-identity.js"
import { reportedArtifacts } from "./report-artifacts.js"
import { namedUuid } from "./cloud-moves.js"

export { DIGEST_WAITS, FROM_AGENTS, fromAgent, HOLD_RESULTS_MS, WAKE_COALESCE_MS, WAKES_PER_MINUTE } from "../contracts/children.js"

/** A result the Apex waited for goes after this: the Apex asked for it, so only what settles with it joins it. */
export const RESULT_COALESCE_MS = 250
/** The most of one report its wake carries, and of all of them together; `agents_read` gives the rest. */
const RESULT_CHARS = 8_000
const NOTE_CHARS = 24_000

export type { Notice } from "../contracts/agents.js"

/**
 * Why an Apex needs a result now though it waits for all of several and this one only informs: a wait it armed ends with
 * it (`wait` on the Fin, or the last of an all-wait), a start is queued until its Fin is done, or the person is watching
 * the Apex's Thread (`ThreadViewers`). Each is a structured fact, never the words of a reply.
 */
export type ResultNeed = "its wait ends" | "a start waits for it" | "the person is looking"

/** What an Apex's conversation can take now; `paused`: it's a Fin its Apex stopped, which hears its own Fins once resumed. */
export type ParentReady = "steer" | "queue" | "idle" | "paused" | "gone"

/** A digest waiting in an Apex's queue, unsent: its request and the notices it carries (`LiveRequest.digest`). */
interface OpenDigest {
  id: string
  notices: readonly Notice[]
  /** What it carries beside them (`takeLines`), which every rewrite of it keeps. */
  lines?: readonly string[]
  /** Held for the rest of an all-wait (`HOLD_RESULTS_MS`): when its first result was held (`RequestWake.since`). */
  held?: number
}

/** What a host knows of a report beside its words (`AgentWakesDeps.facts`). */
export interface ReportFacts {
  /** Each pull request it names, as last read. */
  pulls: readonly string[]
  next?: string
  /** What `agents_settle` takes for its follow-up, while that's still pending. */
  settles?: Pick<ReportAction, "version" | "target">
}

export interface AgentWakesDeps {
  /** What the Apex's conversation is doing: busy at a step a message joins, busy until its turn's end, idle, stopped, or not here. */
  ready(conversation: string): ParentReady
  /** When the Apex's last digest went to its harness (`LiveRequest.digest.sentAt`), if one has: the next waits out its window from then. */
  lastSent?(conversation: string): number | undefined
  /** Whether a `wait` start is still waiting on this notice's Fin: its answer will carry the result (`withdraw`). */
  awaited?(notice: Notice): boolean
  /** Whether the Apex's conversation is moving to another harness or account for now (a usage limit's move). */
  moving?(conversation: string): boolean
  /** Whether a Fin of the Apex other than `but` is working, starting or queued to start: an all-wait's result waits for those. */
  working?(conversation: string, but?: string): boolean
  /** Whether the turn the Apex runs is its Fins' news alone, a digest's own: an all-wait's result is held through it as while it's idle. */
  onNews?(conversation: string): boolean
  /**
   * Why the Apex needs this result now, if it does (`ResultNeed`): it is then never held for the rest of an all-wait,
   * and frees what was held for them.
   */
  needs?(conversation: string, notice: Notice): ResultNeed | undefined
  /**
   * Whether the Apex waits for this result together with others still to come (an armed `wait` on all of them): it said
   * it goes on once they are all in, so one that only informs is held for the rest, `HOLD_RESULTS_MS` at most. The one
   * reason a result is ever held.
   */
  together?(conversation: string, notice: Notice): boolean
  /** The digests waiting unsent in the Apex's queue, oldest first: the newest is the one a new notice joins. */
  unsent(conversation: string): OpenDigest[]
  /** Whether a digest in the Apex's queue, sent or not, carries this notice: its receipt, read again after a crash. */
  carried(conversation: string, notice: string): boolean
  /**
   * Puts the digest in the Apex's queue under `request`, as the agent `actor`'s words: held until `at` when given (the
   * burst's window, or with `since` the rest of an all-wait), paused when the Apex is a stopped Fin. The minute's budget
   * is the queue's, as it sends. A request taken once already is the same one.
   */
  admit(conversation: string, request: string, text: string, notices: readonly Notice[], actor: Extract<Actor, { kind: "agent" }>, hold: { at: number; since?: number } | "paused" | undefined, lines?: readonly string[]): void
  /**
   * The unsent digest `request` says `text` now, carrying `notices` and `lines`; false when it went meanwhile. `free`:
   * one held for the rest of an all-wait is held no longer, and goes now.
   */
  rewrite(conversation: string, request: string, text: string, notices: readonly Notice[], lines?: readonly string[], free?: boolean): boolean
  /** Joins the digest to the running turn at its next step, resolving whether the harness took it; false when no turn could take one. */
  steer(conversation: string, id: string, text: string): Promise<boolean | "unknown"> | false
  /**
   * Steers the queued digest `request` itself into the running turn (the journal's `steer-queued`), so it's taken from
   * the queue exactly once, in the same write, and one the harness refuses stays where it was queued; false when no turn
   * could take it.
   */
  steerQueued?(conversation: string, id: string, request: string, text: string): Promise<boolean> | false
  /** The request named before it's sent, and the reports marked heard once it was (`ThreadStore`). */
  assign(reports: readonly string[], request: string): void
  delivered(reports: readonly string[], at: number): void
  /** Retire a direct steer that may have arrived, without starting a decision's answer window. */
  unconfirmed(report: string): void
  /** The digest's last line: how the Apex's Fins stand now. */
  counts(conversation: string): string
  /** What the host knows that acting on a report needs: its pull requests as last read, its follow-up's exact version. */
  facts?(notice: Notice): ReportFacts
  /** What rides the next digest and wakes nobody by itself (a Fin's move): handed over once, to go in that digest. */
  takeLines?(conversation: string): string[]
  /** Lines no digest ended up carrying, for the next one. */
  giveLines?(conversation: string, lines: readonly string[]): void
  /** Whether a notice still says how its Fin stands: an end the host inferred for a Fin that works again doesn't. */
  current?(notice: Notice): boolean
  now?(): number
  /** How long a working Apex's turn runs before what waits for its end is steered in once (`FOCUS_MS`); a test shortens it. */
  focusMs?: number
  /** How long an all-wait's results that only inform wait for the rest (`HOLD_RESULTS_MS`); a test shortens it. */
  holdMs?: number
}

/**
 * A notice its Apex can act on at once: a question or decision that is the Apex's to answer, never the person's; work
 * a Fin hands it (`handoff`); a wait a Fin names on the Apex or the person (`awaits`).
 */
function asksApex(notice: Notice): boolean {
  const { status, for: owner, handoff, awaits } = notice.report
  return ((status === "blocked" || status === "needs-input") && owner !== "person") || notice.decision === "lead" || Boolean(handoff) || Boolean(awaits)
}

/** Whether a result leaves its Apex something to do: an action it names, or work to review, merge or build on (a pull request, a commit, a branch). */
function givesWork({ action, followUp, artifacts }: Report): boolean {
  return Boolean(action?.trim()) || followUp !== undefined || (artifacts?.some(({ kind }) => kind === "pull-request" || kind === "commit" || kind === "branch") ?? false)
}

/**
 * A result that only informs its Apex: a done report with no question, no decision and nothing to act on (`givesWork`),
 * which no `wait` start waited for (`settledOnly`). A failure, an end without a result, a question, a handoff, a wait
 * on someone, another Apex's reply and Mako's own notices (a quiet Fin, an unanswered message, two changing one file)
 * are none of them.
 */
function onlyInforms(notice: Notice): boolean {
  const { report } = notice
  return report.status === "done" && !givesWork(report) && !report.question?.trim() && !notice.decision && !notice.settledOnly && !notice.reply && !notice.quiet && !notice.unanswered && !notice.collision && !notice.scopeDrift
}

/** A Fin's own result or question, which ends a turn wait on that Fin; never progress, a reply, or a notice Mako makes itself. */
function endsTurn(notice: Notice): boolean {
  return notice.report.status !== "progress" && !notice.reply && !notice.quiet && !notice.unanswered && !notice.collision && !notice.scopeDrift
}

/**
 * The Apex's side of a report (6.6): a producer into the Apex's own queue,
 * which keeps every digest durably, sends it once and in order, and retries
 * what its harness can't take for now (`delivery-queue.md`, step 2). A notice
 * joins the digest still unsent in the Apex's queue, or starts one. An idle
 * Apex hears the first at once: held two seconds for a burst that never came,
 * a lone report was two seconds its Apex stood idle (`npm run
 * bench:orch-wake-latency`). What follows joins one digest: while the Apex's
 * turn on the first runs, queued for that turn's end; once that turn is over,
 * held until `WAKE_COALESCE_MS` after the last digest went (`RESULT_COALESCE_MS`
 * for a result the Apex waited for, `settledOnly`, which also goes first and in
 * full). So a burst is two wakes, the first report's and everything else's,
 * never one a report. Nothing waits longer to save a turn: a result is held
 * only for an Apex that armed a `wait` on all of several Fins, only when it
 * gives the Apex nothing to act on, and `HOLD_RESULTS_MS` at most
 * (`waitsForOthers`, `release`). Queued for a busy
 * Apex's turn end; steered into the running turn at its next step where the
 * harness takes that, and admitted when it doesn't; paused for a stopped Fin
 * until it's resumed. Past `WAKES_PER_MINUTE` a digest waits for the minute's
 * budget, which the queue keeps as it sends (`LiveDispatch`). Its reports are
 * heard once it's in the queue: the queue, not this, delivers it.
 */
export class AgentWakes {
  private readonly deps: AgentWakesDeps
  private readonly retired = new Set<string>()
  /** Notices a steer carries until the harness answers it: heard if it took them, else admitted. */
  private readonly steering = new Set<string>()
  /** Notices waiting for their Apex's conversation to be read in (`noticeWhen`). */
  private reading = 0
  /** Conversations with a digest admitted, for `pending`. */
  private readonly digests = new Set<string>()
  /** A working Apex's turn's focus timer: when it fires, what waits for the turn's end is steered in once. */
  private readonly focus = new Map<string, ReturnType<typeof setTimeout>>()
  /** Digests being steered into their Apex's turn: none joins or narrows one while it's out (`armFocus`). */
  private readonly focusing = new Set<string>()
  /** Notices of reports a previous host left unheard, until this host first queues them (`leftOver`). */
  private readonly leftOvers = new Set<string>()
  /** Notices whose need was logged (`need`), so each is said once however often it's asked; bounded. */
  private readonly needLogged = new Set<string>()
  private stopped = false

  constructor(deps: AgentWakesDeps) {
    this.deps = deps
  }

  /** A notice for `conversation`, the Apex's; one already heard, waiting or carried changes nothing. */
  notice(conversation: string, notice: Notice): void {
    if (this.stopped || this.retired.has(notice.id) || this.steering.has(notice.id)) return
    // Its receipt: a digest in the queue carries it already (a host that died between the digest and the store's
    // receipt wrote the one and not the other), so it's heard, never sent twice.
    if (this.deps.carried(conversation, notice.id)) {
      this.heardNow([notice])
      return
    }
    hostLog("agents", "notice", { notice: notice.id, report: notice.report.id, status: notice.report.status, conversation, ...(notice.settledOnly && { settledOnly: true }) })
    if (this.deps.current && !this.deps.current(notice)) {
      this.heardNow([notice])
      hostLog("agents", "stale end not reported", { conversation, reports: notice.report.id })
      return
    }
    const ready = this.deps.ready(conversation)
    // Kept unheard in the store: the host that has the Apex sends them on its start.
    if (ready === "gone") return
    // A running turn that takes a message at its next step hears a question it can answer now. The rest waits for the
    // turn's end as one digest, so the Apex isn't steered by each report while it works, unless its turn runs long.
    if (ready === "steer" && !notice.settledOnly && !notice.wake) {
      if (asksApex(notice)) {
        // What was held for the others waits no longer: it goes at this turn's end, or with the ask if the turn refuses it.
        this.release(conversation, "a Fin asks")
        return this.steerIn(conversation, notice)
      }
      this.armFocus(conversation)
    }
    const open = this.open(conversation)
    if (open) return this.join(conversation, open, notice)
    this.start(conversation, [notice], ready)
  }

  /** The newest digest still unsent that a notice may join: not one being steered in (`focusing`). */
  private open(conversation: string): OpenDigest | undefined {
    return this.deps.unsent(conversation).filter((digest) => !this.focusing.has(digest.id)).at(-1)
  }

  /**
   * What the Apex's unsent digests say is read again: a notice no longer current (an end the host inferred for a Fin
   * that works again) leaves each of them, so no digest says a Fin ended while it works. Asked as a Fin's state moves.
   */
  refresh(conversation: string): void {
    let held = false
    for (const open of this.deps.unsent(conversation)) {
      if (this.focusing.has(open.id)) continue
      if (open.held !== undefined) held = true
      if (!this.deps.current) continue
      const rest = open.notices.filter((notice) => this.deps.current!(notice))
      if (rest.length === open.notices.length) continue
      this.narrow(conversation, open, rest)
      hostLog("agents", "stale end not reported", { conversation, reports: open.notices.filter((notice) => !rest.includes(notice)).map((notice) => notice.report.id).join(" ") })
    }
    // Results held for the rest of an all-wait have none to wait for once the last of them stopped working, however it did.
    if (held && !this.deps.working?.(conversation)) this.release(conversation, "none of its Fins is at work")
  }

  /**
   * Whether a result waits for the others, to go with theirs as one digest: its Apex waits for all of them
   * (`together`), it only informs (`onlyInforms`), a Fin of its Apex other than its own is still working, starting or
   * queued, and its Apex doesn't need it now (`needs`). One to act on goes at once, never behind a slow sibling: the
   * wait stays armed for the rest. Its own Fin reads as working until the turn it reported from ends, so it isn't asked
   * about.
   */
  private waitsForOthers(conversation: string, notice: Notice): boolean {
    return onlyInforms(notice) && this.deps.together?.(conversation, notice) === true && this.deps.working?.(conversation, notice.report.child) === true && this.need(conversation, notice) === undefined
  }

  /** Why the Apex needs a result now (`ResultNeed`), asked once a notice: logged where it frees or skips the hold. */
  private need(conversation: string, notice: Notice): ResultNeed | undefined {
    const need = this.deps.needs?.(conversation, notice)
    if (need && !this.needLogged.has(notice.id)) {
      this.needLogged.add(notice.id)
      if (this.needLogged.size > 512) this.needLogged.delete(this.needLogged.values().next().value!)
      hostLog("agents", "result needed now", { conversation, notice: notice.id, why: need })
    }
    return need
  }

  /**
   * Someone began watching the Apex's Thread (`ThreadViewers`): what was held for the rest of an all-wait goes now, as
   * one digest, and what comes while they watch goes within the burst's window.
   */
  watched(conversation: string): void {
    if (this.stopped) return
    this.release(conversation, "the person is looking")
  }

  /**
   * The results held for the rest of an all-wait go now, as one digest said as the tree stands: a Fin asked or failed,
   * none is at work any more, or a turn of the Apex's own ended. The person's message takes them along in the queue
   * (`foldQueued`), and their time (`HOLD_RESULTS_MS` from the first held) is the queue's to keep, across a restart too.
   */
  private release(conversation: string, why: string): void {
    for (const open of this.deps.unsent(conversation)) {
      if (open.held === undefined || this.focusing.has(open.id)) continue
      if (!this.deps.rewrite(conversation, open.id, this.words(conversation, open.notices, open.lines ?? []), open.notices, open.lines, true)) continue
      hostLog("agents", "held results go", { conversation, request: open.id, why, coalesced: open.notices.length, heldMs: this.now() - open.held })
    }
  }

  /**
   * Reports a previous host left unheard, about to be noticed again as this host starts (`Agents.resume`). Their digest
   * waits `WAKE_COALESCE_MS` even when it is an idle Apex's first: one may have reached its Apex already by a way whose
   * receipt this host reads back only as it takes the Apex up (a steer its harness had when that host died), and that
   * receipt takes it back from the digest while it waits, rather than the Apex hearing it twice.
   */
  leftOver(ids: Iterable<string>): void {
    for (const id of ids) this.leftOvers.add(id)
  }

  /**
   * The Apex's turn ended: its queue sends what waits next, said as its Fins stand now (`refresh`). `own`: the turn was
   * one of its own, not its Fins' news alone, so it hears what was held for the others now, where it stopped anyway.
   */
  settled(conversation: string, own = false): void {
    this.refresh(conversation)
    if (own) this.release(conversation, "a turn of its own ended")
  }

  /** Takes back a notice its Apex heard another way (a `wait` start that answers its result), from whichever unsent digest has it; false when none does. */
  withdraw(conversation: string, id: string): boolean {
    let found = false
    for (const open of this.deps.unsent(conversation)) {
      if (this.focusing.has(open.id) || !open.notices.some((notice) => notice.id === id)) continue
      found = true
      this.narrow(conversation, open, open.notices.filter((notice) => notice.id !== id))
    }
    if (found) this.retire(id)
    return found
  }

  /** The digest's words: its notices, then what rides with them, then how the Fins stand. */
  private words(conversation: string, notices: readonly Notice[], lines: readonly string[]): string {
    return digest(notices, [...lines, this.deps.counts(conversation)].join("\n"), this.deps.facts)
  }

  /** `open` keeps only `rest`, and all it carried; with nothing left it's gone, and its lines wait for the next digest. */
  private narrow(conversation: string, open: OpenDigest, rest: readonly Notice[]): void {
    const lines = open.lines ?? []
    const rewritten = this.deps.rewrite(conversation, open.id, rest.length ? this.words(conversation, rest, lines) : "", rest, lines)
    if (rewritten && !rest.length && lines.length) this.deps.giveLines?.(conversation, lines)
  }

  /** Whether a steer carrying this notice hasn't been answered yet. */
  steered(id: string): boolean {
    return this.steering.has(id)
  }

  /** Whether a digest waits unsent in this Apex's queue: a turn of its own is coming. */
  waits(conversation: string): boolean {
    return this.deps.unsent(conversation).length > 0
  }

  /**
   * A notice for an Apex whose conversation is being read in first (`FinReports.noticeOf`): it's under way until `ready`
   * settles, and is noticed then if it says the conversation was read. Counted as pending meanwhile, so nothing that
   * waits for the wakes to settle (a stop, Diagnostics, a test's `settle`) takes the wait for none.
   */
  noticeWhen(ready: Promise<boolean>, conversation: string, notice: Notice): void {
    this.reading += 1
    void ready.then((read) => {
      if (read && !this.stopped) this.notice(conversation, notice)
    }, (error: Error) => hostWarn("agents", "an Apex's conversation couldn't be read in for a notice; it waits unheard", { notice: notice.id, error: errorMessage({ error }) }))
      .finally(() => { this.reading -= 1 })
  }

  /** How many digests wait unsent, every Apex's, and steers unanswered: Diagnostics shows it. */
  pending(): number {
    let count = this.steering.size + this.reading
    for (const conversation of this.digests) {
      const unsent = this.deps.unsent(conversation).length
      if (unsent) count += unsent
      else this.digests.delete(conversation)
    }
    return count
  }

  dispose(): void {
    this.stopped = true
    for (const timer of this.focus.values()) clearTimeout(timer)
    this.focus.clear()
    this.leftOvers.clear()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /**
   * A notice joins the digest still unsent; one that went meanwhile leaves it to start the next. Its three writes (the
   * digest, the store's claim, its receipt) are each idempotent and read again on recovery (`carried`).
   */
  private join(conversation: string, open: OpenDigest, notice: Notice): void {
    // A digest held for the rest of an all-wait stays held only while what joins it waits for them too: any other news
    // frees it, and they go together.
    const free = open.held !== undefined && !this.waitsForOthers(conversation, notice)
    // A digest carries at most `FIN_REPORTS_MAX`; past that the notice starts the next one, held with it or going behind it.
    if (open.notices.length >= FIN_REPORTS_MAX) {
      if (free) this.release(conversation, "a report that isn't held")
      return this.start(conversation, [notice], this.deps.ready(conversation), free ? undefined : open.held)
    }
    const notices = [...open.notices, notice]
    const fresh = this.deps.takeLines?.(conversation) ?? []
    const lines = [...open.lines ?? [], ...fresh]
    const alone = () => {
      if (fresh.length) this.deps.giveLines?.(conversation, fresh)
      this.start(conversation, [notice], this.deps.ready(conversation))
    }
    let text: string
    try {
      text = this.words(conversation, notices, lines)
    } catch (error) {
      hostWarn("agents", "a digest could not be written with this notice; it starts its own", { conversation, error: errorMessage({ error }) })
      return alone()
    }
    if (!this.deps.rewrite(conversation, open.id, text, notices, lines, free)) return alone()
    hostLog("agents", "digest joined", { conversation, request: open.id, notice: notice.id, ...(open.held !== undefined && { held: !free }) })
    this.deps.assign([notice.report.id], open.id)
    hostLog("agents", "digest join assigned", { conversation, request: open.id, notice: notice.id })
    this.heardNow([notice])
    hostLog("agents", "wake", { conversation, request: open.id, how: "joined", coalesced: notices.length })
  }

  /** A digest of its own in the Apex's queue, held for its burst's window; `heldSince`: behind a full one held for the rest of an all-wait, until its time. */
  private start(conversation: string, notices: Notice[], ready: ParentReady, heldSince?: number): void {
    const now = this.now()
    const request = notices[0].wake ?? namedUuid(`wake:${conversation}:${notices.map((notice) => notice.report.id).join("\n")}`)
    const window = notices.some((notice) => notice.settledOnly) ? RESULT_COALESCE_MS : WAKE_COALESCE_MS
    // An idle Apex hears the first at once; the next waits out its window from when the last digest went, so what
    // comes after it while its turn on it runs (queued for that turn's end, `ready`) or soon after is one digest more,
    // not one a report. One that waits unsent and held already (it was full, so this notice starts the next) has the
    // same time, and goes ahead of this one in its queue.
    const last = this.deps.lastSent?.(conversation)
    const leftOver = notices.filter((notice) => this.leftOvers.delete(notice.id)).length > 0
    // A result a `wait` start still waits on is that call's to answer, a moment from now, which takes it back from the
    // digest (`withdraw`): held `RESULT_COALESCE_MS` so it doesn't also wake a Session of the Apex that is idle.
    // What a turn wait ends with is that wait's note's to carry, queued in the same step as the report: it waits for the
    // note, which takes it along the moment it's queued, as one turn. `RESULT_COALESCE_MS` is only the most it waits if
    // no note comes. A failure or a question went ahead of its note before, and the note was a second turn saying it again.
    // After a start's inline wait expires the parent can still arm a separate wait on that Fin.
    const awaited = notices.some((notice) =>
      (notice.settledOnly && this.deps.awaited?.(notice) === true) ||
      (endsTurn(notice) && this.need(conversation, notice) === "its wait ends"))
    // An Apex on its way to another harness, its own run out, hears it there: sent at once, it meets the limit it is
    // leaving, and that knock stops the move.
    const moving = ready === "idle" && this.deps.moving?.(conversation) === true
    // Never past its window from now: a last digest that reads as sent later than now (a clock set back since) holds the
    // next no longer than the window, so a digest held for an idle Apex always goes.
    const due = Math.min(Math.max(last === undefined ? now : last + window, leftOver || moving ? now + WAKE_COALESCE_MS : 0, awaited ? now + RESULT_COALESCE_MS : 0), now + WAKE_COALESCE_MS)
    // What only informs an Apex that waits for all of several Fins is held for the rest, while it's idle or in a turn its
    // Fins' news started. Every other result goes as above: holding what only informs 30 or 60 seconds for the Fins
    // still at work saved 0 and 1 of 526 wakes over a week's 1,033 reports, and made the Apex later for it.
    const bound = this.deps.holdMs ?? HOLD_RESULTS_MS
    const since = heldSince ?? ((ready === "idle" || ((ready === "steer" || ready === "queue") && this.deps.onNews?.(conversation) === true)) &&
      notices.every((notice) => this.waitsForOthers(conversation, notice)) ? now : undefined)
    const hold = ready === "paused" ? "paused" : since !== undefined ? { at: since + bound, since } : ready === "idle" && due > now ? { at: due } : undefined
    const lines = this.deps.takeLines?.(conversation) ?? []
    try {
      if (!notices[0].wake) this.deps.assign(notices.map((notice) => notice.report.id), request)
      hostLog("agents", "digest start assigned", { conversation, request, notices: notices.length })
      this.deps.admit(conversation, request, this.words(conversation, notices, lines), notices, { kind: "agent", session: SessionIdSchema.parse(notices[0].from) }, hold, lines)
    } catch (error) {
      // The Apex's conversation refused it for now (a switch or a move under way): asked again after the window.
      hostWarn("agents", "a digest could not be queued yet; it's asked again", { conversation, error: errorMessage({ error }) })
      if (lines.length) this.deps.giveLines?.(conversation, lines)
      const timer = setTimeout(() => { for (const notice of notices) this.notice(conversation, notice) }, WAKE_COALESCE_MS)
      timer.unref?.()
      return
    }
    hostLog("agents", "digest admitted", { conversation, request })
    this.digests.add(conversation)
    this.heardNow(notices)
    hostLog("agents", "wake", { conversation, request, how: "queued", coalesced: notices.length, ...(hold && { hold: hold === "paused" ? "paused" : new Date(hold.at).toISOString() }) })
  }

  /**
   * Once a turn has run `FOCUS_MS` past the first report it left waiting, what waits for its end is steered in, once, as
   * one digest: an Apex on a long turn still hears its Fins, at most once a stretch. What the harness doesn't take
   * stays for the turn's end.
   */
  private armFocus(conversation: string): void {
    if (this.focus.has(conversation)) return
    const timer = setTimeout(() => {
      this.focus.delete(conversation)
      if (this.stopped || this.deps.ready(conversation) !== "steer" || !this.deps.steerQueued) return
      const open = this.open(conversation)
      // One held for the rest of an all-wait isn't for this turn: what ends its hold sends it.
      if (!open?.notices.length || open.held !== undefined) return
      // The digest itself goes into the turn, taken from the queue in the journal's one write; what arrives meanwhile
      // starts a digest of its own, and one the harness refuses stays queued for the turn's end.
      this.focusing.add(open.id)
      // Said as the tree stands now, and stored so first: the steer takes the queued words exactly as they are, so the
      // digest is rewritten with these before it goes (a Fin that moved since the last notice changed the counts).
      const text = this.words(conversation, open.notices, open.lines ?? [])
      if (!this.deps.rewrite(conversation, open.id, text, open.notices, open.lines ?? [])) {
        this.focusing.delete(open.id)
        return
      }
      const took = this.deps.steerQueued(conversation, namedUuid(`steer:focus:${open.id}`), open.id, text)
      if (!took) {
        this.focusing.delete(open.id)
        return
      }
      void took.then((answered) => {
        this.focusing.delete(open.id)
        if (this.stopped) return
        hostLog("agents", "wake", { conversation, request: open.id, how: answered ? "focus-steer" : "focus-steer refused", coalesced: open.notices.length })
      })
    }, this.deps.focusMs ?? FOCUS_MS)
    timer.unref?.()
    this.focus.set(conversation, timer)
  }

  /** Into the running turn at its next step; what the harness doesn't take goes as a digest of its own. */
  private steerIn(conversation: string, notice: Notice): void {
    const request = namedUuid(`wake:${conversation}:${notice.report.id}`)
    const lines = this.deps.takeLines?.(conversation) ?? []
    const back = () => { if (lines.length) this.deps.giveLines?.(conversation, lines) }
    // A synchronous driver callback can re-enter notice before steer returns its receipt.
    this.steering.add(notice.id)
    let took: ReturnType<AgentWakesDeps["steer"]>
    try {
      took = this.deps.steer(conversation, namedUuid(`steer:${request}`), this.words(conversation, [notice], lines))
    } catch (error) {
      this.steering.delete(notice.id)
      back()
      throw error
    }
    if (!took) {
      this.steering.delete(notice.id)
      back()
      return this.start(conversation, [notice], this.deps.ready(conversation))
    }
    void took.then((answered) => {
      this.steering.delete(notice.id)
      if (this.stopped) return
      if (answered !== false) {
        if (answered === "unknown") {
          this.deps.unconfirmed(notice.report.id)
          this.retire(notice.id)
        } else this.heardNow([notice])
        hostLog("agents", "wake", { conversation, request, how: answered === "unknown" ? "steer unconfirmed" : "steer", coalesced: 1 })
        return
      }
      hostLog("agents", "steer not taken; its notice goes as the next turn", { conversation, request })
      back()
      const open = this.deps.unsent(conversation).at(-1)
      if (open) this.join(conversation, open, notice)
      else this.start(conversation, [notice], this.deps.ready(conversation))
    })
  }

  private heardNow(notices: readonly Notice[]): void {
    this.deps.delivered(notices.map((notice) => notice.report.id), this.now())
    for (const notice of notices) this.retire(notice.id)
  }

  private retire(id: string): void {
    this.retired.add(id)
    this.leftOvers.delete(id)
  }
}

const DECIDES = new Set<Report["status"]>(["blocked", "needs-input"])

/** How much of each text goes when they share `NOTE_CHARS`: all of a short one, and the long ones an equal part of what those leave. */
function roomEach(texts: readonly number[]): number {
  let room = NOTE_CHARS
  let left = texts.length
  for (const length of [...texts].sort((a, b) => a - b)) {
    if (length * left > room) return Math.min(RESULT_CHARS, Math.floor(room / left))
    room -= length
    left -= 1
  }
  return RESULT_CHARS
}

/** Only count a matching summary carried whole in this wake. A read may still need live follow-ups. */
export function summaryInWake(notices: readonly Notice[], child: string, report: string): "whole" | "clipped" | undefined {
  const match = notices.find(item => item.report.child === child && item.report.id === report && !item.reply && !item.quiet && !item.unanswered && !item.collision && !item.scopeDrift)
  if (!match || match.report.status !== "done" || match.report.unfinished || !match.report.summary.trim()) return undefined
  return match.report.summary.trim().length <= summaryRoom(notices) ? "whole" : "clipped"
}

function summaryRoom(notices: readonly Notice[]): number {
  return roomEach(notices.map(notice => notice.report.summary.trim().length))
}

/**
 * The digest in its fixed shape: the results waited for; other Apexes' replies; then decisions; then what finished;
 * then how the rest stand. Each report whole, with what acting on it needs (`facts`), so its Apex acts on the wake
 * alone: reading one back is a model call on its whole context, for less than the report's own words cost here.
 */
export function digest(notices: readonly Notice[], counts: string, facts?: (notice: Notice) => ReportFacts): string {
  const room = summaryRoom(notices)
  let clipped = false
  /** Whether a settle call was written in full; the ones after it only name their action. */
  let settleShown = false
  /** A report's words under its heading, whole when there's room; none when `shown` said all of them. */
  const body = (text: string, shown?: string, source?: Notice): string[] => {
    const said = text.trim()
    if (!said || (shown !== undefined && said.replace(/\s+/g, " ") === shown.replace(/\s+/g, " ").trim())) return []
    const whole = said.length <= room
    if (!whole) clipped = true
    // Only a clipped Fin summary needs a pointer. A newer progress report may be latest by the time it is read.
    const read = !whole && source ? ` ${JSON.stringify({ child: source.fin.name, report: source.report.id })}` : ""
    return (whole ? said : `${said.slice(0, room).trimEnd()}… (+${(said.length - room).toLocaleString("en-US")} chars: agents_read${read})`).split("\n").map((line) => (line.trim() ? `    ${line}` : ""))
  }
  /** An entry and its report's words: on its line when they are one line, else whole under it. */
  const entry = (heading: string, text: string) => {
    const [first, ...more] = body(text)
    if (more.length) lines.push(`${heading}:`, first!, ...more)
    else lines.push(`${heading}:${first ? ` ${first.trim()}` : ""}`)
  }
  /** What a report leaves to do and what the host knows of it: its artifacts, pull requests as last read, and its action with what settles it. */
  const acting = (notice: Notice) => {
    const { report } = notice
    const known = facts?.(notice)
    artifactLines(lines, report)
    for (const pull of known?.pulls ?? []) lines.push(`    ${pull}`)
    if (report.action && !report.question) lines.push(`    action: ${report.action}`)
    if (known?.next) lines.push(`    ${known.next}`)
    if (known?.settles) {
      const settles = { to: notice.fin.name, report: report.id, ...known.settles }
      lines.push(`    once done, ${settleShown ? `agents_settle ${JSON.stringify(settles)}, disposition and clientKey as above` : settleCall(settles)}`)
      settleShown = true
    }
    auditLines(lines, report)
  }
  const results = notices.filter((notice) => notice.settledOnly)
  const replies = notices.filter((notice) => notice.reply)
  const fins = notices.filter((notice) => !notice.settledOnly && !notice.reply && !notice.quiet && !notice.unanswered && !notice.collision && !notice.scopeDrift)
  const quiets = notices.filter((notice) => notice.quiet && !notice.settledOnly && !notice.reply)
  const unanswered = notices.filter((notice) => notice.unanswered && !notice.settledOnly && !notice.reply)
  const collisions = notices.filter((notice) => notice.collision && !notice.settledOnly && !notice.reply)
  const drifts = notices.filter((notice) => notice.scopeDrift && !notice.settledOnly && !notice.reply)
  const asks = fins.filter((notice) => DECIDES.has(notice.report.status))
  const decided = fins.filter((notice) => notice.decision)
  const decisions = [...asks.filter((notice) => notice.report.for !== "person"), ...decided.filter((notice) => notice.decision === "lead")]
  const persons = [...asks.filter((notice) => notice.report.for === "person"), ...decided.filter((notice) => notice.decision === "person")]
  const ended = fins.filter((notice) => !notice.decision && (notice.report.status === "done" || notice.report.status === "failed"))
  // A Fin whose turn ended without a result hasn't finished: said apart, for its Apex to send on or take its reply.
  const finished = ended.filter((notice) => !notice.report.unfinished)
  const unfinished = ended.filter((notice) => notice.report.unfinished)
  const handoffs = fins.filter((notice) => notice.report.status === "progress" && notice.report.handoff)
  const awaiting = fins.filter((notice) => notice.report.status === "progress" && !notice.report.handoff && notice.report.awaits)
  // Progress that answers its Apex's messages (`answers`): the reply it was owed.
  const answering = fins.filter((notice) => notice.report.status === "progress" && !notice.report.handoff && !notice.report.awaits && notice.report.answers?.length)
  const lines = [FROM_AGENTS]
  // Every report's words are said here in full: the harness is sent these without the cards (`withoutFinReports`),
  // which are the person's.
  const cards: FinReportCard[] = []
  if (results.length) {
    lines.push(results.length === 1 ? "The result you waited for:" : `The ${results.length} results you waited for:`)
    for (const notice of results) {
      const { label, report, decision } = notice
      const ended = report.status === "done" ? "It finished." : "It failed."
      lines.push(`  • ${label} ${reportWord(report)}:`, ...body(report.summary.trim() || ended, undefined, notice))
      cards.push(card(notice, opening(report.summary) || ended))
      acting(notice)
      if (decision && report.question) lines.push(`    ${decisionWords({ question: report.question, on: decision, ask: reportAsk(report) })}`)
    }
  }
  if (replies.length) {
    lines.push(replies.length === 1 ? "Another Thread's reply to your message:" : `${replies.length} other Threads' replies to your messages:`)
    for (const notice of replies) {
      const { label, report } = notice
      cards.push(card(notice, opening(report.summary)))
      lines.push(`  • ${label} ${report.status === "done" ? "replied" : "failed"}:`, ...body(report.summary))
    }
    lines.push("  Don't reply to a reply unless it asks you something.")
  }
  if (decisions.length) {
    lines.push(`${decisions.length} ${decisions.length === 1 ? "needs" : "need"} a decision:`)
    for (const notice of decisions) {
      const { label, report } = notice
      if (notice.decision) {
        lines.push(`  • ${label} ${decidedLine(report, "lead")}`)
        cards.push(card(notice, report.question ?? reportPhase(report) ?? "it leaves a decision."))
        lines.push(...body(report.summary, report.question, notice))
        acting(notice)
        lines.push(`    ask: ${report.id}`)
        continue
      }
      const asked = report.question ?? reportPhase(report) ?? "it asks for a decision."
      const waiting = waitingWords(report.waitingOn)
      lines.push(`  • ${label} is ${report.status === "blocked" ? "blocked" : "asking"}: ${asked}${waiting ? ` · ${waiting}` : ""}`)
      cards.push(card(notice, asked))
      // What it said beside the question: why it asks, as a cut turn's what cut it and what it had in flight.
      lines.push(...body(report.summary, asked, notice))
      acting(notice)
      if (report.options?.length)
        lines.push(`    options: ${report.options.map((option, index) => `${option.label}${index === report.recommended ? " (recommended)" : ""}`).join(" · ")}`)
      // The ID agents_answer takes as ask; the harness isn't sent the card that also holds it.
      lines.push(`    ask: ${report.id}`)
    }
    lines.push("  agents_answer {to, answer, clientKey} answers each (with ask, its report's ID, when a Fin asks several), or person: true leaves it to the person.")
    lines.push("  Ordinary agents_send closes it and tells the Fin. An FYI leaves it open to reach the person.")
  }
  if (persons.length) {
    lines.push(`${persons.length} ${persons.length === 1 ? "waits" : "wait"} on the person:`)
    for (const notice of persons) {
      const { label, report } = notice
      if (!notice.decision) {
        const asked = report.question ?? reportPhase(report) ?? "it waits on the person."
        lines.push(`  • ${label}: ${asked}`)
        cards.push(card(notice, asked))
        lines.push(...body(report.summary, asked, notice))
        acting(notice)
        continue
      }
      // An escalated decision is still the Apex's to answer; one the Fin left to the person, or its spawn hears only as a result, is theirs.
      const why = report.told
        ? "Mako asked the person too, since you didn't answer it in time: they can answer it from their Inbox. You may still answer it with agents_answer; the first answer is the one it hears."
        : "It's the person's: they answer it from their Inbox. Don't answer it."
      lines.push(`  • ${label} ${decidedLine(report, "person")}. ${why}`)
      cards.push(card(notice, report.question ?? reportPhase(report) ?? "it leaves a decision."))
      lines.push(...body(report.summary, report.question, notice))
      acting(notice)
    }
  }
  if (finished.length) {
    lines.push(`${finished.length} finished:`)
    for (const notice of finished) {
      const { label, report } = notice
      const heading = `  • ${label} ${reportWord(report)}`
      const result = card(notice, opening(report.summary) || (report.status === "done" ? "It finished." : "It failed."))
      const rest = body(report.summary, result.line, notice)
      // One paragraph stays on its heading's line.
      lines.push(rest.length ? `${heading}:` : `${heading}: ${result.line}`, ...rest)
      cards.push(result)
      acting(notice)
    }
  }
  if (unfinished.length) {
    lines.push(`${unfinished.length} ${UNFINISHED_WORDS} (agents_send sends one on; or take its reply as its result):`)
    for (const notice of unfinished) {
      const { label, report } = notice
      entry(`  • ${label}`, report.summary.trim() || "Its turn ended without a result.")
      if (notice.holds?.length) lines.push(`    Still waiting to start after it: ${notice.holds.join(", ")} (they start once it reports done; agents_stop on it drops them).`)
      cards.push(card(notice, opening(report.summary) || "Its turn ended without a result."))
      acting(notice)
    }
  }
  if (handoffs.length) {
    lines.push(`${handoffs.length} ${handoffs.length === 1 ? "hands" : "hand"} work to another ${FIN_WORD}:`)
    for (const notice of handoffs) {
      const { label, report } = notice
      const handoff = report.handoff!
      entry(`  • ${label} → ${handoff.to}${handoff.text ? " (a message it couldn't send)" : ""}`, handoff.text ?? report.summary)
      cards.push(card(notice, opening(report.summary)))
      acting(notice)
    }
    lines.push(`  agents_send once per Fin. Steer to correct or unblock current work, queue for later.`)
  }
  if (awaiting.length) {
    lines.push(`${awaiting.length} ${awaiting.length === 1 ? "waits" : "wait"} on someone else to act:`)
    for (const notice of awaiting) {
      const { label, report } = notice
      const waiting = waitingWords(report.waitingOn)
      entry(`  • ${label}${waiting ? ` · ${waiting}` : ""}`, report.summary)
      cards.push(card(notice, opening(report.summary) || waiting || "it waits on someone else."))
      acting(notice)
    }
    lines.push("  Nothing wakes it until that happens: ask for the review or tell the person, unless it's already under way.")
  }
  if (answering.length) {
    lines.push(`${answering.length} ${answering.length === 1 ? "answers" : "answer"} your message:`)
    for (const notice of answering) {
      const { label, report } = notice
      entry(`  • ${label}`, report.summary)
      cards.push(card(notice, opening(report.summary) || "It answered your message."))
      acting(notice)
    }
  }
  if (unanswered.length) {
    lines.push(`${unanswered.length} ${unanswered.length === 1 ? "hasn't" : "haven't"} answered your message:`)
    for (const notice of unanswered) {
      const owed = notice.unanswered!
      const words = `your message of ${new Date(owed.at).toISOString().slice(11, 16)} UTC, "${owed.line}", got no reply in ${owed.turns} of its turns, a reminder among them.`
      lines.push(`  • ${notice.label}: ${words}`)
      cards.push(card(notice, words))
    }
    lines.push("  agents_read shows what it said; agents_send asks again, or decide without it.")
  }
  if (quiets.length) {
    lines.push(`${quiets.length} ${quiets.length === 1 ? "has" : "have"} gone quiet while working:`)
    for (const notice of quiets) {
      const words = quietLine(notice.quiet!)
      lines.push(`  • ${notice.label} ${words}`)
      cards.push(card(notice, words))
    }
    lines.push(`  agents_read shows what each is doing. A long command may be fine; otherwise agents_send asks it (deliver: steer reaches the turn it runs, interrupt cuts it), or agents_stop stops it.`)
  }
  if (collisions.length) {
    lines.push(`${collisions.length} ${collisions.length === 1 ? "pair" : "pairs"} changed the same files in one folder:`)
    for (const notice of collisions) {
      const words = collisionLine(notice.collision!)
      lines.push(`  • ${notice.label} ${words}`)
      cards.push(card(notice, words))
    }
    lines.push(`  Neither was told. Keep them apart (a new ${FIN_WORD}'s workspace, or agents_send one to worktree_move) or have one wait for the other; nothing to do if you meant it.`)
  }
  if (drifts.length) {
    lines.push(`${drifts.length} ${drifts.length === 1 ? `${FIN_WORD}` : `${FIN_WORD}s`} edited files outside declared touches that belong to another active ${FIN_WORD}:`)
    for (const notice of drifts) {
      const words = scopeDriftLine(notice.scopeDrift!)
      lines.push(`  • ${notice.label} ${words}`)
      cards.push(card(notice, words))
    }
    lines.push("  Steer or re-scope with agents_send if this wasn't intended.")
  }
  lines.push(counts)
  const reuse = clipped ? "Only clipped summaries need more text. Use agents_read with the report ID where shown. "
    : finished.length || results.length || decisions.length || persons.length ? "Reuse complete summaries. Check live asks or missing evidence separately. " : ""
  lines.push(`${reuse}Reply to the person, continue required work, or end your turn.`)
  return appendFinReports(lines.join("\n"), cards)
}

/** A notice's report as the person's card of it reads, with the line its digest entry gave it. */
function card(notice: Notice, line: string): FinReportCard {
  const { report } = notice
  return {
    report: report.id,
    fin: report.child,
    name: notice.fin.name,
    ...(notice.fin.harness && { harness: notice.fin.harness }),
    ...(notice.reply && { apex: true as const }),
    status: report.status,
    ...(report.unfinished && { unfinished: true as const }),
    line: line.slice(0, 4_000),
    ...(report.options?.length && { options: report.options }),
    ...(report.recommended !== undefined && { recommended: report.recommended }),
    ...(report.artifacts?.length && { artifacts: report.artifacts }),
    ...(report.for === "person" && { forPerson: true as const }),
    ...(notice.decision && { decides: notice.decision }),
    ...(waitingWords(report.waitingOn) && { waiting: waitingWords(report.waitingOn) }),
  }
}

/** A summary's paragraphs, less its headings and rules. */
function paragraphsOf(summary: string): string[] {
  return summary.trim().split(/\n\s*\n/).map((paragraph) => paragraph.split("\n").filter((line) => !/^\s*(#{1,6}\s|[-*_]{3,}\s*$)/.test(line)).join("\n").trim()).filter(Boolean)
}

/** A summary's first paragraph past any heading, on one line, whole. */
function opening(summary: string): string {
  return (paragraphsOf(summary)[0] ?? summary.trim()).replace(/\s+/g, " ")
}

function artifactLines(lines: string[], report: Report): void {
  for (const line of reportedArtifacts(report.artifacts ?? [])) lines.push(`    ${line}`)
}

function auditLines(lines: string[], report: Report): void {
  if (report.outsideTouches?.length) {
    const shown = report.outsideTouches.slice(0, 5).join(", ")
    const more = report.outsideTouches.length - 5
    lines.push(`    also edited ${report.outsideTouches.length} ${report.outsideTouches.length === 1 ? "file" : "files"} outside touches: ${shown}${more > 0 ? ` and ${more} more` : ""}`)
  }
}

/** A done report's decision as its digest line says it (`decisionWords`): "done; decide: Merge #371? (Merge · Leave open, recommends Merge)". */
export function decidedLine(report: Report, on: "lead" | "person"): string {
  const decided = decisionWords({ question: report.question ?? reportPhase(report) ?? "it leaves a decision.", on, ask: reportAsk(report) })
  const waiting = waitingWords(report.waitingOn)
  return waiting ? `${decided} · ${waiting}` : decided
}

/** Words in one line, read the same in a run's public events (`@mako/protocol/digest-line`). */
export { firstParagraph } from "@mako/protocol/digest-line"


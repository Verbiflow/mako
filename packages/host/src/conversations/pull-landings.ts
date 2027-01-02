import { homedir } from "node:os"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { pullKey, pullRef } from "../contracts/agents.js"
import type { MergeMethod } from "../contracts/git-actions.js"
import { droppedFromQueue, outcomeWords, pullOutcome, type PullReading } from "../contracts/pull-waits.js"
import type { ChildLanding } from "../contracts/native-agents.js"
import { settleCall, type DeliveryRequest, type DeliveryOutcome, type Landing, type ReportAction, type ReportActionTarget } from "../contracts/report-actions.js"
import { BaseMovedError, LandWaitError, type LandedPull } from "../git/index.js"
import type { ThreadStore } from "../threads/index.js"
import type { PullUpkeep } from "./pull-upkeep.js"
import type { PullTarget, PullWait } from "./pull-watch.js"

/** A queue's last word can precede the landing by this much: GitHub's clock isn't this host's. */
const QUEUE_CLOCK_MS = 60_000
/** How long a pull request that left its queue, or a merge a stopped host asked for, may go unexplained by GitHub. */
export const LANDING_UNSURE_MS = 5 * 60_000
/** Base merges Mako makes for one landing before its lead hears that the base won't rest long enough for its checks. */
export const LANDING_MERGES_MOST = 5
/** How long a landing whose checks run again on its base's latest keeps later ones from taking that base in too. */
const BASE_TURN_MS = 45 * 60_000
/** How long what a queue says conflicts has to reach the base: the one ahead of it may still be landing. */
const QUEUE_CONFLICT_MS = 30 * 60_000

/** How long a landing waits for a base that has to go in and can't be read or merged in, before its lead hears. */
const BASE_STUCK_MS = 30 * 60_000

type LandingAction = ReportAction & { landing: Landing }

/** Merges on GitHub, and leaves a merge queue (`PullRequestTools`). */
export interface PullLander {
  deliver?(request: DeliveryRequest, authorized: () => boolean): Promise<DeliveryOutcome>
  land(pull: LandedPull, head: string, method?: MergeMethod): Promise<{ queued: boolean }>
  unqueue(pull: LandedPull): Promise<"out" | "queued" | "merged" | "unknown">
}

/** What to do with a landing, from one reading of its pull request. */
export type LandingStep = { do: "wait" } | { do: "merge" } | { do: "base"; dropped?: string } | { do: "queued" } | { do: "landed" } | { do: "return"; why: string }

/** The pull request and head a follow-up's target names, when it's one Mako can land; else why not. */
export function landable(target: ReportActionTarget): { repository: string; number: number; head: string } | { why: string } {
  const pull = pullRef(target.ref)
  if (!pull?.repository) return { why: `its target ${JSON.stringify(target.ref)} isn't a pull request named as owner/name#number or its URL` }
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(target.version)) return { why: `its target's version ${JSON.stringify(target.version)} isn't the pull request's whole head commit` }
  return { repository: pull.repository, number: pull.number, head: target.version }
}

/**
 * What one reading (null once GitHub couldn't be read for long) means for a landing of `head`. It lands only on every
 * check finished and passed, at that head, with nothing asked of it. One that conflicts with its base, or lacks what the
 * repository asks it to have of it, has its base to take in (`base`). Anything else that won't pass by itself goes back
 * to the lead, a commit pushed since above all: it's never the one the lead read.
 */
export function landingStep(landing: Landing, head: string, reading: PullReading | null, now: number): LandingStep {
  const asked = landing.phase === "merging" || landing.phase === "queued"
  // Once GitHub was asked, not being able to read it says nothing of what it did.
  if (!reading) return asked ? { do: "wait" } : { do: "return", why: "GitHub couldn't be read for 15 minutes" }
  if (reading.state === "merged" && !reading.head) return { do: "return", why: "GitHub did not confirm the merged head. Verify it before resolving" }
  if (reading.state === "merged") return reading.head === head ? { do: "landed" } : { do: "return", why: `it merged at another commit, ${reading.head}` }
  if (reading.state === "closed") return { do: "return", why: "it was closed without merging" }
  if (reading.head !== head) return { do: "return", why: reading.head ? `it has a newer commit, ${reading.head}, which you haven't settled` : "GitHub doesn't say which commit it's at" }
  if (reading.mergeQueue?.queued) return landing.phase === "queued" ? { do: "wait" } : { do: "queued" }
  if (reading.draft && (!asked || droppedFromQueue(reading))) return { do: "return", why: "it is a draft. Respect the hold and confirm readiness before landing" }
  if (asked) {
    const removed = droppedFromQueue(reading)
    if (removed?.reason === "merge_conflict" && removed.at >= landing.since - QUEUE_CLOCK_MS && now - removed.at < QUEUE_CONFLICT_MS) return { do: "base", dropped: `it ${outcomeWords({ kind: "dequeued", ...removed })}` }
    if (removed && removed.at >= landing.since - QUEUE_CLOCK_MS) return { do: "return", why: `it ${outcomeWords({ kind: "dequeued", ...removed })}` }
    if (now - landing.at < LANDING_UNSURE_MS) return { do: "wait" }
    return { do: "return", why: landing.phase === "queued"
      ? "it isn't in the merge queue any more, and GitHub doesn't say why"
      : "Mako asked GitHub to merge it and never heard what came of it; it's still open" }
  }
  const standing = new Map(reading.reviews.filter((review) => review.state !== "commented").sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((review) => [review.login, review.state]))
  const asks = [...standing].find(([, state]) => state === "changes")
  if (asks) return { do: "return", why: `${asks[0]} requested changes` }
  if (reading.merge === "conflicts") return { do: "base" }
  const outcome = pullOutcome(reading, "checks", Math.max(landing.since, landing.taken?.at ?? 0), now)
  if (!outcome) return { do: "wait" }
  if (outcome.kind !== "settled" || outcome.failed.length || outcome.cancelled?.length || !outcome.passed) return { do: "return", why: outcomeWords(outcome) }
  return { do: reading.merge === "behind" ? "base" : "merge" }
}

/** The head a landing merges at: the one its lead named, or that one with its base merged in (`Landing.taken`). */
function headOf(action: LandingAction): string {
  return action.landing.taken?.head ?? action.target.version
}

interface PullLandingsDeps {
  store(): Pick<ThreadStore, "landings" | "moveLanding" | "edges"> | undefined
  now(): number
  lander?: PullLander
  reading?(target: PullTarget): Promise<PullReading | null>
  /** The pull requests kept current with their bases, for a landing that needs its own. */
  base?: Pick<PullUpkeep, "bring" | "held" | "onlyBaseSince">
  /** The conversations that say whose merge it is: the lead's first, then the Fin's. */
  conversations(action: ReportAction): { lead?: string; near: string[] }
  /** Why the lead may not merge now, if it may not. */
  barred(action: ReportAction): Promise<string | undefined>
  /** Tells the lead, once by `request`, across restarts; throws when it can't be told now. */
  tell(action: ReportAction, request: string, text: string): Promise<void>
  /** The Fin's row says something else now. */
  changed(child: string): void
  /** Reads the pull request again at once, or at the watch's next minute (`next`), for everything that waits on it. */
  read(pull: string, when: "now" | "next"): void
}

/**
 * The pull requests Mako lands for leads that settled a Fin's follow-up with `land`: watched with every other pull
 * request (`PullWatch`), merged by `pull_request_merge`'s own rules at the head the lead named, and handed back with
 * why the moment it can't land. The state is the action's (`LandingSchema`), so a host that stops takes it up where it was.
 */
export class PullLandings {
  private readonly deps: PullLandingsDeps
  /** Since when a landing's base has had to go in and nothing came of it, by report. */
  private readonly stuck = new Map<string, number>()
  /** Landings a step of this host is on, by report: one at a time. */
  private readonly busy = new Set<string>()
  /** The landings as last read from the store. */
  private held: LandingAction[] | undefined
  /** What came of landings, by the lead's conversation, said once as its next turn starts: it wakes nobody. */
  private readonly riding = new Map<string, string[]>()

  constructor(deps: PullLandingsDeps) {
    this.deps = deps
  }

  /** What the pull request watch reads for them. Those not yet handed back are told again. */
  waits(): PullWait[] {
    if (!this.deps.lander) return []
    return this.all().flatMap((action): PullWait[] => {
      const pull = landable(action.target)
      if ("why" in pull) return []
      if (action.landing.phase === "returned") {
        void this.tellBack(action)
        return []
      }
      const key = pullKey(pull)
      return [{ key: `landing:${action.report}`, child: action.child, report: action.report, pullKey: key, since: action.landing.since, pull: key,
        target: this.target(action), until: "merge", observed: (reading) => void this.observed(action.report, reading) }]
    })
  }

  /** The landing a Fin's row shows. */
  of(child: string): ChildLanding | undefined {
    const action = this.row(child)
    const pull = action && pullRef(action.target.ref)
    return action && pull && action.landing.phase !== "returned" ? { pull: `#${pull.number}`, phase: action.landing.phase } : undefined
  }

  /** The follow-up whose landing that row shows. */
  report(child: string): string | undefined {
    return this.row(child)?.report
  }

  /** From what was last read: a working Fin's row is made with every batch it streams. */
  private row(child: string): LandingAction | undefined {
    if (!this.held) this.all()
    return this.held?.find((each) => each.child === child && each.landing.phase !== "returned")
  }

  /** A lead just said to land it: read at once, for one whose checks passed already. */
  begun(action: ReportAction): void {
    this.all()
    this.deps.changed(action.child)
    const pull = landable(action.target)
    if (!("why" in pull)) this.deps.read(pullKey(pull), "now")
    hostLog("agents", "landing", { report: action.report, pull: action.target.ref, head: action.target.version })
  }

  /** What the lead hasn't heard of its landings, taken by the turn that starts. */
  news(conversation: string): string[] {
    const lines = this.riding.get(conversation) ?? []
    this.riding.delete(conversation)
    return lines
  }

  private ride(action: ReportAction, line: string): void {
    const { lead } = this.deps.conversations(action)
    if (lead) this.riding.set(lead, [...this.riding.get(lead) ?? [], line])
  }

  /** Its Fin reported again, so what the lead read isn't its last word: the action is the lead's again, said with that report. */
  superseded(child: string): void {
    for (const action of this.all()) {
      if (action.child !== child || action.landing.phase !== "waiting" || this.busy.has(action.report) || !this.move(action, null)) continue
      this.ride(action, `Mako stopped landing ${action.target.ref} because its Fin reported again; its action is pending with you.`)
    }
  }

  /**
   * Stops landing `report`, for the person or its lead: at once before GitHub was asked, out of the merge queue when
   * GitHub still lets it. `late` says why it couldn't be stopped, in words for whoever asked.
   */
  async withdraw(report: string, by: "person" | "lead"): Promise<{ stopped: true } | { late: string }> {
    const action = this.all().find((each) => each.report === report)
    if (!action || action.landing.phase === "returned") return { late: "It isn't landing any more." }
    const merging = { late: "GitHub is merging it now, so it's too late to stop it." }
    if (action.landing.phase === "merging" || this.busy.has(report)) return merging
    this.busy.add(report)
    try {
      if (action.landing.phase === "queued") {
        const left = await this.deps.lander?.unqueue(this.landed(action)) ?? "unknown"
        if (left === "merged") {
          const reading = await this.deps.reading?.(this.target(action)).catch(() => null)
          if (reading?.state !== "merged" || reading.head !== headOf(action)) return { late: "GitHub reported a merge. Mako is checking which revision landed." }
          this.finish(action)
          return { late: "It merged before it could be taken out of the queue." }
        }
        if (left === "queued") return { late: "GitHub is already merging its group, so it can't be taken out of the queue." }
        if (left === "unknown") return { late: "GitHub didn't say whether it left the queue. Look at the pull request before trying again." }
      }
      if (by === "lead") return this.move(action, null) ? { stopped: true } : merging
      const words = action.landing.phase === "queued" ? "the person stopped it, and it left the merge queue" : "the person stopped it"
      return this.giveBack(action, words) ? { stopped: true } : merging
    } finally {
      this.busy.delete(report)
    }
  }

  private all(): LandingAction[] {
    this.held = this.deps.store()?.landings() ?? []
    return this.held
  }

  private target(action: ReportAction): PullTarget {
    const { repository, number } = this.landed(action)
    return { key: pullKey({ repository, number }), repository, number, cwd: homedir() }
  }

  private landed(action: ReportAction): LandedPull {
    const pull = pullRef(action.target.ref)
    const { lead, near } = this.deps.conversations(action)
    return { repository: pull?.repository ?? "", number: pull?.number ?? 0, lander: lead ?? action.parent, near }
  }

  private async observed(report: string, reading: PullReading | null): Promise<void> {
    const action = this.all().find((each) => each.report === report)
    if (!action || action.landing.phase === "returned" || this.busy.has(report)) return
    this.busy.add(report)
    try {
      const now = await this.proven(action, reading)
      await this.act(now, landingStep(now.landing, headOf(now), reading, this.deps.now()), reading)
    } catch (error) {
      hostWarn("agents", "a landing's step failed; the next reading takes it up", { report, error: errorMessage({ error }) })
    } finally {
      this.busy.delete(report)
    }
  }

  /** A newer head that is what the lead named with nothing but clean merges of its base since is what it named: it lands at that. */
  private async proven(action: LandingAction, reading: PullReading | null): Promise<LandingAction> {
    const head = reading?.head
    if (action.delivery || !head || !reading.base || head === headOf(action) || !(await this.deps.base?.onlyBaseSince(action.child, this.landed(action), headOf(action), head, reading))) return action
    // Asked for at another head, GitHub merges nothing: what's at this one is asked for once its own checks pass.
    const again = reading.state === "open" && !reading.mergeQueue?.queued
    const { landing } = action
    return this.move(action, { ...landing, ...(again && { phase: "waiting" }), taken: { head, base: reading.base, at: this.deps.now(), merges: landing.taken?.merges ?? 0 } }) ?? action
  }

  private async act(action: LandingAction, step: LandingStep, reading: PullReading | null): Promise<void> {
    if (action.delivery && step.do === "base") return void this.giveBack(action, "the base needs an update. Review the resulting revision before merging")
    if (step.do === "landed") return void this.finish(action)
    if (step.do === "return") return void this.giveBack(action, step.why)
    if (step.do === "queued") return void this.move(action, { ...action.landing, phase: "queued", at: this.deps.now() })
    if (step.do === "base" && reading) return this.takeBase(action, reading, step.dropped)
    this.stuck.delete(action.report)
    if (step.do === "merge") await this.merge(action)
  }

  /**
   * Its base goes in first. Mako merges what merges cleanly and waits for its checks; a conflict is its Fin's, and the
   * landing waits for the Fin's next commit, which is the lead's to read. `dropped`: why the merge queue took it out.
   */
  private async takeBase(action: LandingAction, reading: PullReading, dropped?: string): Promise<void> {
    const { landing } = action
    const base = reading.base ?? "its base"
    if (!this.deps.base) return void this.giveBack(action, dropped ?? (reading.merge === "conflicts" ? `it conflicts with ${base}` : `it needs ${base}'s latest`))
    if ((landing.taken?.merges ?? 0) >= LANDING_MERGES_MOST) return void this.giveBack(action, `${base} moved again each of the ${LANDING_MERGES_MOST} times its checks ran on ${base}'s latest`)
    // One at a time takes a base in: each merge there would send the others' checks round again.
    if (!dropped && reading.merge !== "conflicts" && this.inTurn(action, base)) return
    const brought = await this.deps.base.bring(action.child, this.landed(action), headOf(action), reading, dropped !== undefined)
    if (brought.do !== "wait" || dropped) this.stuck.delete(action.report)
    else {
      const since = this.stuck.get(action.report) ?? this.deps.now()
      this.stuck.set(action.report, since)
      if (this.deps.now() - since >= BASE_STUCK_MS) {
        this.stuck.delete(action.report)
        return void this.giveBack(action, `${base} has to be merged into it first, and Mako couldn't do that for ${BASE_STUCK_MS / 60_000} minutes`)
      }
    }
    if (brought.do === "return") return void this.giveBack(action, brought.why)
    if (brought.do === "pushed") {
      this.move(action, { ...landing, phase: "waiting", at: this.deps.now(), taken: { head: brought.head, base: brought.base, at: this.deps.now(), merges: (landing.taken?.merges ?? 0) + 1 } })
      return this.deps.read(this.target(action).key, "next")
    }
    if (brought.do === "told" && landing.phase !== "waiting") this.move(action, { ...landing, phase: "waiting", at: this.deps.now() })
  }

  /** Whether an older landing took this base in lately and its checks are still to pass. */
  private inTurn(action: LandingAction, base: string): boolean {
    const { repository } = this.landed(action)
    return this.all().some((each) => each.report !== action.report && each.landing.since < action.landing.since && each.landing.phase !== "returned" &&
      each.landing.taken?.base === base && this.deps.now() - each.landing.taken.at < BASE_TURN_MS && this.landed(each).repository === repository && !this.deps.base?.held(this.target(each).key, headOf(each)))
  }

  /** Asks GitHub once. Whatever it answers, what the pull request then is decides; it's never asked again. */
  private async merge(waiting: LandingAction): Promise<void> {
    // GitHub's word can be older than the conflict its Fin was told of.
    if (this.deps.base?.held(this.target(waiting).key, headOf(waiting))) return
    const barred = await this.deps.barred(waiting)
    if (barred) return void this.giveBack(waiting, barred)
    const action = this.move(waiting, { ...waiting.landing, phase: "merging", at: this.deps.now() })
    if (!action) return
    let refused: string | undefined
    let lacksBase = false
    try {
      const { queued } = await this.deps.lander!.land(this.landed(action), headOf(action), action.landing.method)
      if (queued) return void this.move(action, { ...action.landing, phase: "queued", at: this.deps.now() })
    } catch (error) {
      // Another lander has the base: nothing was asked, so its turn comes with a later reading.
      if (error instanceof LandWaitError) {
        this.move(action, waiting.landing)
        return this.deps.read(this.target(action).key, "next")
      }
      refused = errorMessage({ error })
      lacksBase = error instanceof BaseMovedError
    }
    const reading = await this.deps.reading?.(this.target(action)).catch(() => null)
    const now = landingStep(action.landing, headOf(action), reading ?? null, this.deps.now())
    if (now.do === "landed" || now.do === "queued") return this.act(action, now, reading ?? null)
    // Refused for what its base has to do with: nothing was merged, so it waits again with that base in.
    if (!action.delivery && refused !== undefined && this.deps.base && reading?.state === "open" && reading.head === headOf(action) && (lacksBase || reading.merge)) {
      const back = this.move(action, waiting.landing)
      return back && this.takeBase({ ...back, landing: waiting.landing }, reading)
    }
    // Asked and not refused, but not seen merged yet: the next readings say.
    if (refused === undefined) return
    this.giveBack(action, reading ? refused : `${refused} GitHub couldn't be read after that, so check whether it merged before merging it`)
  }

  private move(action: LandingAction, next: Landing | null): LandingAction | undefined {
    const moved = this.deps.store()?.moveLanding(action, next, this.deps.now())
    if (!moved) return undefined
    this.all()
    this.deps.changed(action.child)
    return { ...moved, landing: moved.landing ?? action.landing }
  }

  private finish(action: LandingAction): void {
    const { taken } = action.landing
    const at = `${action.target.version}${taken ? ` with ${taken.base} merged in (${taken.head})` : ""}`
    const evidence = `Mako landed ${action.target.ref} at ${at}.`
    if (!this.deps.store()?.moveLanding(action, { landed: evidence }, this.deps.now())) return
    this.all()
    hostLog("agents", "landed", { report: action.report, pull: action.target.ref, head: headOf(action) })
    this.ride(action, `Mako landed ${action.target.ref} at ${at} and resolved its action.`)
    this.deps.changed(action.child)
    const pull = pullRef(action.target.ref)
    if (pull) this.deps.read(pullKey(pull), "now")
  }

  private giveBack(action: LandingAction, why: string): boolean {
    const returned = this.move(action, { ...action.landing, phase: "returned", at: this.deps.now(), why: why.slice(0, 1_000) })
    if (!returned) return false
    hostLog("agents", "landing handed back", { report: action.report, pull: action.target.ref, why: returned.landing.why })
    void this.tellBack(returned)
    return true
  }

  /** The lead hears why, once, with what settles the action now; until it has, the landing stays to be told. */
  private async tellBack(action: LandingAction): Promise<void> {
    const key = `tell:${action.report}`
    if (this.busy.has(key)) return
    this.busy.add(key)
    try {
      const sentence = (words: string) => words.replace(/[.\s]+$/, "")
      const why = sentence(action.landing.why ?? "it couldn't land")
      const settle = settleCall({ to: this.deps.store()?.edges().of(action.child)?.name ?? action.child, report: action.report, version: action.version, target: action.target }, { kind: "defer", reason: "<blocker>", resume: "<when>" })
      await this.deps.tell(action, `landing:${action.report}:${action.landing.since}`, `Mako: ${action.target.ref} didn't land: ${why}. Its action is pending with you again: ${sentence(action.action)}. Verify the head and queue before acting. For a hold use ${settle}.`)
      this.move(action, null)
    } catch (error) {
      hostLog("agents", "a landing's outcome hasn't reached its lead yet", { report: action.report, why: errorMessage({ error }) })
    } finally {
      this.busy.delete(key)
    }
  }
}

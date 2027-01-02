import { pullKey, pullRef, type Report } from "../contracts/agents.js"
import { settleCall, type ReportAction } from "../contracts/report-actions.js"
import { landable, landingStep } from "./pull-landings.js"
import type { PullReading } from "../contracts/pull-waits.js"
import type { PullTarget } from "../git/index.js"

/** Pull requests kept: the ones Fins waited on lately. */
const KEPT = 128
/** Failed or missing checks named in a line; the rest are counted. */
const NAMED = 4

/**
 * What this host last read of each pull request its Fins or Apexes waited on, for the wake that reports it: most Fins
 * wait on their checks just before they report, so the reading is seconds old. Never read for a wake, which would wait.
 */
export class PullFacts {
  private readonly readings = new Map<string, { reading: PullReading; at: number }>()

  private readonly now: () => number

  constructor(now: () => number) {
    this.now = now
  }

  /** `read`, keeping what each reading says. */
  keeping(read: (target: PullTarget) => Promise<PullReading | null>): (target: PullTarget) => Promise<PullReading | null> {
    return async (target) => {
      const reading = await read(target)
      const ref = reading ? pullRef(reading.url) : undefined
      if (reading && ref?.repository) {
        const key = pullKey(ref)
        this.readings.delete(key)
        this.readings.set(key, { reading, at: this.now() })
        if (this.readings.size > KEPT) this.readings.delete(this.readings.keys().next().value!)
      }
      return reading
    }
  }

  /** A cached reading can flag a blocker, never authorize a merge. The landing checks GitHub again. */
  next(action: ReportAction, to: string, access: "full" | "ask" | "unsupported"): string | undefined {
    const { report, version, target, landing, disposition } = action
    if (action.delivery && !landing && action.delivery.state !== "ready")
      return `${target.ref} at ${target.version} via ${action.delivery.route}: ${action.delivery.state}. ${action.delivery.detail ?? "Verify remotely. Do not repeat the write."}`
    if (target.ref.endsWith(":main")) return `Review ${target.ref} at ${target.version}. Direct push only on the person's explicit request and full access. Never substitute a PR or bypass branch rules.`
    const pull = landable(target)
    if ("why" in pull) return pullRef(target.ref) ? `Before landing, get a new follow-up with the PR URL and full headCommit because ${pull.why}.` : undefined
    const at = landing?.taken?.head ?? target.version
    if (landing?.phase === "returned") return `${target.ref} at ${at} did not land. ${landing.why ?? "Check the PR before acting."}`
    if (landing) return `${target.ref} at ${at} is ${landing.phase}. Mako tracks this landing. Don't retry or resolve it.`
    const exact = { to, report, version, target }
    const reading = this.readings.get(pullKey(pull))?.reading
    const check = `Verify ${target.ref} at ${at} with pull_request_status.`
    if (disposition.kind === "defer") return `Deferred: ${disposition.reason}. Resume: ${disposition.resume}. ${check}`
    if (disposition.kind === "dispatch" || disposition.kind === "handoff") return `Work with ${disposition.to} is pending. ${check}`
    if (reading?.head && reading.head !== at) return `${check} Last seen at ${reading.head}. Review the change and get a new follow-up before landing.`
    if (reading?.state === "merged" || reading?.state === "closed") return `${check} Last seen ${reading.state}. Only after verifying completion, use ${settleCall(exact)}.`
    if (reading?.mergeQueue?.queued) return `${check} Last seen queued, still pending. Use wait until merge. Don't submit again.`
    if (reading?.draft) return `${check} Last seen as a draft. Keep the hold with ${settleCall(exact, { kind: "defer", reason: "<why>", resume: "<when>" })}.`
    if (reading) {
      const now = this.now()
      const step = landingStep({ phase: "waiting", since: now, at: now }, at, reading, now)
      if (step.do === "return") return `${check} Last blocked because ${step.why}. Have the Fin address it first.`
    }
    if (access === "unsupported") return `${check} This host can't land it. Keep it pending until verified.`
    if (access === "ask") return `${check} Only full access can land a Fin's PR. If ready, unqueued and awaiting a decision, ask the person whether to merge this head or hold. Respect existing holds.`
    return `${check} After review on full access, if ready, unqueued and merging is next, use ${settleCall(exact, { kind: "land" })}. Mako waits for checks and tracks the queue. For a hold use defer with reason and resume.`
  }

  /** A line for each pull request `report` names that was read, as it stood then. */
  lines(report: Report): string[] {
    const refs = (report.artifacts ?? []).filter(item => item.kind === "pull-request").map(item => item.ref)
    if (report.followUp) refs.push(report.followUp.ref)
    const seen = new Set<string>()
    return refs.flatMap(ref => {
      const pull = pullRef(ref)
      if (!pull?.repository || seen.has(pullKey(pull))) return []
      seen.add(pullKey(pull))
      const kept = this.readings.get(pullKey(pull))
      return kept ? [`#${pull.number} at ${new Date(kept.at).toISOString().slice(11, 19)} UTC: ${pullStanding(kept.reading)}`] : []
    })
  }
}

function named(names: readonly string[]): string {
  return `${names.slice(0, NAMED).join(", ")}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ""}`
}

/** A reading in one line: its state and exact head, its checks, what its base requires that hasn't run, its reviews and queue. */
export function pullStanding({ state, draft, head, checks, required, reviews, mergeQueue }: PullReading): string {
  const of = (...states: PullReading["checks"][number]["state"][]) => checks.filter((check) => states.includes(check.state)).map((check) => check.name)
  const failed = of("failed", "cancelled")
  const running = of("running", "unknown")
  const missing = (required ?? []).filter((name) => !checks.some((check) => check.name === name))
  // Each reviewer's last word is the one that stands; a comment after it changes nothing.
  const standing = new Map(reviews.filter((review) => review.state !== "commented").sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((review) => [review.login, review.state]))
  const said = (word: string) => [...standing.values()].filter((each) => each === word).length
  const skipped = checks.filter(check => check.skipped).length
  const parts = [
    `${state === "open" && draft ? "draft" : state}${head ? `, head ${head}` : ""}`,
    failed.length ? `failed: ${named(failed)}` : "",
    running.length ? `running: ${named(running)}` : "",
    missing.length ? `required and not run: ${named(missing)}` : "",
    !failed.length && !running.length && !missing.length ? skipped ? `${checks.length - skipped} passed, ${skipped} skipped` : (checks.length ? `all ${checks.length} checks passed` : "no checks") : "",
    said("changes") ? "changes requested" : said("approved") ? "approved" : "",
    mergeQueue?.queued ? "in the merge queue" : mergeQueue?.removed ? `the merge queue took it out${mergeQueue.removed.reason ? ` (${mergeQueue.removed.reason})` : ""}` : "",
    mergeQueue?.blocked?.length ? `blocked: ${named(mergeQueue.blocked)}` : "",
  ]
  return parts.filter(Boolean).join(" · ")
}

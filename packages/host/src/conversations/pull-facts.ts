import { pullKey, pullRef, type Report } from "../contracts/agents.js"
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

  /** A line for each pull request `report` names that was read, as it stood then. */
  lines(report: Report): string[] {
    return (report.artifacts ?? []).flatMap(({ kind, ref }) => {
      const pull = kind === "pull-request" ? pullRef(ref) : undefined
      const kept = pull?.repository ? this.readings.get(pullKey(pull)) : undefined
      return pull && kept ? [`#${pull.number} at ${new Date(kept.at).toISOString().slice(11, 19)} UTC: ${pullStanding(kept.reading)}`] : []
    })
  }
}

function named(names: readonly string[]): string {
  return `${names.slice(0, NAMED).join(", ")}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ""}`
}

/** A reading in one line: its state and exact head, its checks, what its base requires that hasn't run, its reviews and queue. */
export function pullStanding({ state, head, checks, required, reviews, mergeQueue }: PullReading): string {
  const of = (...states: PullReading["checks"][number]["state"][]) => checks.filter((check) => states.includes(check.state)).map((check) => check.name)
  const failed = of("failed", "cancelled")
  const running = of("running", "unknown")
  const missing = (required ?? []).filter((name) => !checks.some((check) => check.name === name))
  // Each reviewer's last word is the one that stands; a comment after it changes nothing.
  const standing = new Map(reviews.filter((review) => review.state !== "commented").sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((review) => [review.login, review.state]))
  const said = (word: string) => [...standing.values()].filter((each) => each === word).length
  const parts = [
    `${state}${head ? `, head ${head}` : ""}`,
    failed.length ? `failed: ${named(failed)}` : "",
    running.length ? `running: ${named(running)}` : "",
    missing.length ? `required and not run: ${named(missing)}` : "",
    !failed.length && !running.length && !missing.length ? (checks.length ? `all ${checks.length} checks passed` : "no checks") : "",
    said("changes") ? "changes requested" : said("approved") ? "approved" : "",
    mergeQueue?.queued ? "in the merge queue" : mergeQueue?.removed ? `the merge queue took it out${mergeQueue.removed.reason ? ` (${mergeQueue.removed.reason})` : ""}` : "",
    mergeQueue?.blocked?.length ? `blocked: ${named(mergeQueue.blocked)}` : "",
  ]
  return parts.filter(Boolean).join(" · ")
}

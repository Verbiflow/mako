import { execFileSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

/**
 * Starts the harness bump (`.github/workflows/harness-versions.yml`) when a vendor has released a build no bump has
 * taken up yet, so a release reaches Mako within about an hour rather than at the next daily run.
 *
 * GitHub's schedule can't be relied on for that here: on 2026-12-11 the bump's daily `17 6 * * *` ran 16 hours late,
 * and the lander's half-hourly schedule fired three times in two days. So `harness-release-watch.yml` runs this on every
 * push to main, which lands many times a day, as well as on its own schedule. It reads every vendor's feed
 * (`bump-harness-versions.ts --json`, the readings the bump itself acts on) and, for each release a bump would take, looks
 * for that release's pull request (`harness-versions/<harness>-<version>`, any state). Only when one has none, and no bump
 * run is already queued or running (that run takes it, or the next push sees it), does it start the bump on main.
 *
 * It starts nothing else: the bump opens the pull request and reruns the drift tools against the scripted model, and the
 * lander lands it, as for the daily run.
 *
 *   node scripts/harness-release-watch.mjs <readings.json>             what the workflow runs (GH_TOKEN, GITHUB_REPOSITORY)
 *   node scripts/harness-release-watch.mjs <readings.json> --dry-run   says what it would start; starts nothing
 */

export const BUMP_WORKFLOW = "harness-versions.yml"

/** The branch the bump opens a release's pull request from, as `harness-versions.yml`'s `find` names it. */
export function branchOf(reading) {
  return `harness-versions/${reading.provider}-${reading.newest}`
}

/** The releases a bump would take whose pull request doesn't exist yet: `pulls` answers whether a branch has had one. */
export function unbumped(readings, pulls) {
  return readings.filter((reading) => reading.bump && reading.newest && !pulls(branchOf(reading)))
}

/** A bump run that will read the feeds again before it opens anything: queued, waiting or running. */
const ACTIVE = new Set(["queued", "waiting", "pending", "requested", "in_progress"])

/**
 * What to do about the releases nobody has taken up: start the bump, leave it to one already going, or nothing.
 * A run in progress read the feeds as it began and may have missed a release since; the next push after it ends asks
 * again, so a release waits at most one bump run.
 */
export function decide(missing, runs) {
  if (!missing.length) return { act: "none" }
  const going = runs.find((run) => ACTIVE.has(run.status))
  return going ? { act: "wait", run: going.html_url } : { act: "dispatch" }
}

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
}

async function main() {
  const [file, ...flags] = process.argv.slice(2)
  if (!file) throw new Error("usage: node scripts/harness-release-watch.mjs <readings.json> [--dry-run]")
  const dryRun = flags.includes("--dry-run")
  const repository = process.env.GITHUB_REPOSITORY ?? "Verbiflow/mako"
  const owner = repository.split("/")[0]
  const readings = JSON.parse(readFileSync(file, "utf8"))
  const missing = unbumped(readings, (branch) =>
    JSON.parse(gh(["api", `repos/${repository}/pulls?state=all&head=${owner}:${branch}&per_page=1`])).length > 0)
  const runs = missing.length
    ? JSON.parse(gh(["api", `repos/${repository}/actions/workflows/${BUMP_WORKFLOW}/runs?per_page=20`])).workflow_runs
    : []
  const decision = decide(missing, runs)
  const named = missing.map((reading) => `${reading.provider} ${reading.newest}`).join(", ")
  const said = decision.act === "none"
    ? "Every vendor release newer than tested has its bump pull request."
    : decision.act === "wait"
      ? `${named} has no bump pull request yet; the bump already going takes it (${decision.run}).`
      : `${named} has no bump pull request yet: ${dryRun ? "would start" : "starting"} ${BUMP_WORKFLOW} on main.`
  console.log(said)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${said}\n`)
  if (decision.act === "dispatch" && !dryRun) gh(["workflow", "run", BUMP_WORKFLOW, "--repo", repository, "--ref", "main"])
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main()

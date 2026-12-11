import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

/**
 * Lands the daily harness bump (`.github/workflows/harness-versions.yml`) by itself. For each open pull request the bot
 * opened on a `harness-versions/*` branch it reads every check run and commit status on the head commit, the bump's own
 * `harness-bump/drift` and `harness-bump/macos` among them, and:
 *
 * - every one succeeded, skipped or neutral, none pending, each required one there, and GitHub says it merges: squash-
 *   merges it with the bot's token, pinned to that head commit, as "Move <harness> to <version> (#n)";
 * - any failed (or was cancelled, timed out, errored): labels it `bump-red` and comments once per head commit naming
 *   what failed, and never merges it. A later head (the bump refreshed on main, or someone's fix) is weighed afresh;
 * - otherwise it waits: a later run (a workflow finishing, or the schedule) weighs it again.
 *
 * The author is read off the pull request, not its commits, so a person's fix pushed to a bot's bump lands it too.
 *
 *   node scripts/harness-bump-land.mjs              what harness-bump-land.yml runs (GH_TOKEN, MERGE_TOKEN, GITHUB_REPOSITORY)
 *   node scripts/harness-bump-land.mjs --dry-run    weighs each and says what it would do; writes nothing
 *   node scripts/harness-bump-land.mjs --report     only the summary of open bumps (the daily run's); writes nothing
 */

/** A check run's conclusions that pass. Anything else completed (failure, cancelled, timed_out, action_required, stale, startup_failure) is red. */
const PASSES = new Set(["success", "skipped", "neutral"])
export const RED_LABEL = "bump-red"
export const BUMP_BRANCH = "harness-versions/"
/** Bases a bump may land on: main, or a scratch base the workflow's proof run cuts so nothing of the proof reaches main. */
export const PROOF_BASE = "harness-bump-proof/"

/** Whether a pull request is a bot's bump this lander may land. */
export function isBump(pull, author) {
  return pull.state === "open" && !pull.draft && pull.head.ref.startsWith(BUMP_BRANCH) && pull.user?.login === author && pull.user?.type === "Bot"
    && (pull.base.ref === "main" || pull.base.ref.startsWith(PROOF_BASE))
    // A fork's branch of the same name is never the bot's.
    && pull.head.repo?.full_name === pull.base.repo?.full_name
}

/**
 * Every result on the head commit, each once: a check run re-run keeps only its newest (the highest id in its suite),
 * and the combined status already holds each context's newest.
 */
export function results(checkRuns, statuses) {
  const newest = new Map()
  for (const run of checkRuns) {
    const key = `${run.check_suite?.id ?? ""}/${run.name}`
    if (!newest.has(key) || newest.get(key).id < run.id) newest.set(key, run)
  }
  // A run cancelled for a newer one of the same name on this head (a workflow that cancels in progress, run again for a
  // pull request's edit after its push) was superseded, not failed; one cancelled with nothing after it still counts.
  const runs = [...newest.values()]
  const superseded = (run) => run.conclusion === "cancelled" && runs.some((other) => other.name === run.name && other.id > run.id)
  return [
    ...runs.filter((run) => !superseded(run)).map((run) => ({
      name: run.name,
      state: run.status !== "completed" ? "pending" : PASSES.has(run.conclusion) ? "passed" : "failed",
      said: run.status !== "completed" ? run.status : run.conclusion,
      url: run.details_url ?? run.html_url,
    })),
    ...statuses.map((status) => ({
      name: status.context,
      state: status.state === "success" ? "passed" : status.state === "pending" ? "pending" : "failed",
      said: status.description || status.state,
      url: status.target_url,
    })),
  ]
}

/**
 * What to do with one bump: `merge`, `red`, `wait` or `conflict`. `required` names the results that must be there
 * before it can merge (the bump's own statuses, which are posted with the push, and the pull request gate, so a run
 * that reads it before CI has queued anything doesn't take no checks for green ones).
 */
export function decide({ checkRuns, statuses, required, mergeable }) {
  const all = results(checkRuns, statuses)
  const failed = all.filter((result) => result.state === "failed")
  const pending = all.filter((result) => result.state === "pending")
  const missing = required.filter((name) => !all.some((result) => result.name === name))
  if (failed.length) return { verdict: "red", failed, pending, missing }
  if (pending.length || missing.length) return { verdict: "wait", failed, pending, missing }
  // GitHub works out `mergeable` after it's asked; null until then.
  if (mergeable === null || mergeable === undefined) return { verdict: "wait", failed, pending, missing, why: "GitHub is still working out whether it merges" }
  if (mergeable === false) return { verdict: "conflict", failed, pending, missing, why: "it conflicts with its base; the next bump run regenerates it on main" }
  return { verdict: "merge", failed, pending, missing }
}

/**
 * The results a head must carry. The bump's own (`harness-bump/*`) are posted on the bot's commit by the run that made
 * it; a head someone pushed (a fix) carries none, and its pull request's own checks decide.
 */
export function requiredFor(required, headAuthor, author) {
  return headAuthor === author ? required : required.filter((name) => !name.startsWith("harness-bump/"))
}

/** The marker that says a red head was already commented on, so each head gets one comment. */
export function redMarker(sha) {
  return `<!-- harness-bump-land red ${sha} -->`
}

export function redComment(pull, decision) {
  const lines = decision.failed.map((result) => `- ${result.url ? `[${result.name}](${result.url})` : result.name}: ${result.said}`)
  return [
    redMarker(pull.head.sha),
    `This bump stays open and won't land: ${decision.failed.length === 1 ? "a check" : `${decision.failed.length} checks`} failed on ${pull.head.sha.slice(0, 9)}.`,
    "",
    ...lines,
    "",
    "Green bumps land themselves (`.github/workflows/harness-bump-land.yml`). This one lands once every check on its head passes: after a fix pushed here, or when the daily bump regenerates it on a newer main.",
  ].join("\n")
}

/**
 * What the lander does to one bump, in order. `labels` are its current label names; `comments` the bodies on it.
 */
export function plan(pull, decision, { labels, comments }) {
  const actions = []
  const labelled = labels.includes(RED_LABEL)
  if (decision.verdict === "red") {
    if (!labelled) actions.push({ kind: "label" })
    if (!comments.some((body) => body.includes(redMarker(pull.head.sha)))) actions.push({ kind: "comment", body: redComment(pull, decision) })
    return actions
  }
  // A head that isn't red any more (a fix, or a regenerated bump still running) carries no red label.
  if (labelled) actions.push({ kind: "unlabel" })
  if (decision.verdict === "merge") actions.push({ kind: "merge", sha: pull.head.sha, title: `${pull.title} (#${pull.number})` })
  return actions
}

/** One line of the summary for a bump. */
export function summaryRow(pull, decision, outcome) {
  const names = (list) => list.map((result) => result.name).join(", ")
  const detail = decision.verdict === "red" ? `failed: ${decision.failed.map((result) => `${result.name} (${result.said})`).join(", ")}`
    : decision.verdict === "wait" ? decision.why ?? [decision.pending.length && `waiting on ${names(decision.pending)}`, decision.missing.length && `not yet reported: ${decision.missing.join(", ")}`].filter(Boolean).join("; ")
    : decision.why ?? ""
  const cell = (text) => String(text).replaceAll("|", "\\|").replaceAll("\n", " ")
  return `| [#${pull.number}](${pull.html_url}) | ${cell(pull.title)} | ${outcome ?? decision.verdict} | ${cell(detail)} |`
}

/* -------------------------------------------------------------------- run */

async function main() {
  const args = new Set(process.argv.slice(2))
  const dry = args.has("--dry-run")
  const report = args.has("--report")
  const repo = process.env.GITHUB_REPOSITORY ?? "Verbiflow/mako"
  const author = process.env.BUMP_AUTHOR ?? "mako-by-verbiflow[bot]"
  const required = (process.env.BUMP_REQUIRED ?? "harness-bump/drift harness-bump/macos pr-gate").split(/\s+/).filter(Boolean)

  const gh = (args, token) => execFileSync("gh", args, {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const pages = (path) => JSON.parse(gh(["api", "--paginate", "--slurp", path]))
  const get = (path) => JSON.parse(gh(["api", path]))

  const pulls = pages(`repos/${repo}/pulls?state=open&per_page=100`).flat().filter((pull) => isBump(pull, author))
  const rows = []
  let merged = 0
  for (const listed of pulls) {
    // The list leaves `mergeable` out; the pull request itself asks GitHub to work it out.
    const pull = get(`repos/${repo}/pulls/${listed.number}`)
    const sha = pull.head.sha
    const checkRuns = pages(`repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=100`).flatMap((page) => page.check_runs)
    const statuses = pages(`repos/${repo}/commits/${sha}/status?per_page=100`).flatMap((page) => page.statuses)
    const headAuthor = get(`repos/${repo}/commits/${sha}`).author?.login
    const decision = decide({ checkRuns, statuses, required: requiredFor(required, headAuthor, author), mergeable: pull.mergeable })
    let outcome
    if (!report) {
      const comments = decision.verdict === "red" ? pages(`repos/${repo}/issues/${pull.number}/comments?per_page=100`).flat().map((comment) => comment.body ?? "") : []
      const actions = plan(pull, decision, { labels: pull.labels.map((label) => label.name), comments })
      for (const action of actions) {
        console.log(`#${pull.number} ${sha.slice(0, 9)} ${decision.verdict}: ${dry ? "would " : ""}${action.kind}`)
        if (dry) continue
        try {
          if (action.kind === "label") gh(["api", "-X", "POST", `repos/${repo}/issues/${pull.number}/labels`, "-f", `labels[]=${RED_LABEL}`])
          else if (action.kind === "unlabel") gh(["api", "-X", "DELETE", `repos/${repo}/issues/${pull.number}/labels/${RED_LABEL}`])
          else if (action.kind === "comment") gh(["api", "-X", "POST", `repos/${repo}/issues/${pull.number}/comments`, "-f", `body=${action.body}`])
          else if (action.kind === "merge") {
            gh(["api", "-X", "PUT", `repos/${repo}/pulls/${pull.number}/merge`, "-f", "merge_method=squash", "-f", `sha=${action.sha}`,
              "-f", `commit_title=${action.title}`,
              "-f", `commit_message=Landed by the harness bump lander (.github/workflows/harness-bump-land.yml): every check on ${action.sha} passed.`],
            process.env.MERGE_TOKEN)
            merged += 1
            outcome = "merged"
          }
        } catch (error) {
          // GitHub refused (the head moved, or a rule it holds the lander doesn't): said here, weighed again next run.
          const said = `${error.stderr ?? error.message}`.trim().split("\n").at(-1)
          console.log(`::warning::#${pull.number}: ${action.kind} failed: ${said}`)
          if (action.kind === "merge") outcome = `merge refused: ${said}`
        }
      }
      if (!actions.length) console.log(`#${pull.number} ${sha.slice(0, 9)} ${decision.verdict}`)
    }
    rows.push(summaryRow(pull, decision, outcome))
  }

  const reds = rows.filter((row) => row.includes("| red |")).length
  const text = [
    `### Harness bumps: ${pulls.length} open${pulls.length ? `, ${reds} red` : ""}${merged ? `, ${merged} merged` : ""}`,
    "",
    ...(rows.length ? ["| Pull request | Title | Verdict | Detail |", "| --- | --- | --- | --- |", ...rows] : ["No bump is open."]),
    "",
  ].join("\n")
  console.log(`\n${text}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `merged=${merged}\nred=${reds}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()

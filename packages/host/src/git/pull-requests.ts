import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { clipTemplate, MERGE_METHODS, pullBaseFor, pullMergeReason, pullSetupReason, type MergeMethod } from "../contracts/git-actions.js"
import { GitHubRateLimitError, GitHubRepositoryLookupError, GitHubSignInLocked } from "./github-reads.js"
import type { CheckSummary, GitHubStatus, PullRequest } from "../contracts/git-workspace-search.js"
import {
  createPull,
  readyDraft,
  writableMain,
  editPull,
  failedRunLog,
  failedRuns,
  jobLog,
  pullSnapshot,
  forgetGitHubReads,
  githubStatus,
  listRemoteBranches,
  mergeMethods,
  mergePull,
  mergeQueueRequired,
  queuePull,
  openReviewThreads,
  pullForBranch,
  rerunFailedJobs,
  type ReviewThread,
} from "./github.js"
import type { DeliveryRequest, DeliveryOutcome } from "../contracts/report-actions.js"
import { GitError, type Git } from "@mako/git"
import { checkoutStatuses } from "./checkout-status.js"
import { authorWords, personTokenRefusal, type GitHubPerson, type PersonTokenProblem, type PullRequestAuthor } from "../contracts/github-person.js"
import { MACHINE_GITHUB_AS } from "../contracts/machine-agent.js"

/*
 * A branch's pull request as the Git sidebar's buttons and the agent's
 * `pull_request_*` tools both work it: one set of rules for its base, the
 * push before it, what's in the way and how it merges.
 */

const LOG_LINES = 80
const LOG_RUNS = 3
const COMMITS_LISTED = 30
const COMMENT_CHARS = 600

export const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`

export interface PullRequestDraft {
  title?: string
  body?: string
  base?: string
  draft?: boolean
  /** On a cloud machine whose person opens pull requests as themselves: open this one as Mako's App, as they chose. */
  as?: "app"
}

/**
 * On a cloud machine: whether its pull requests go as its person (`github-person.ts`), asked of the account before
 * each; undefined on a Mac, where `gh`'s own sign-in is the person already.
 */
export type PersonOf = () => Promise<GitHubPerson | undefined>

/** A pull request that couldn't go as its person: refused before anything else was pushed, never sent as the App instead. */
export class PersonTokenError extends Error {
  readonly problem: PersonTokenProblem

  constructor(problem: PersonTokenProblem, options?: ErrorOptions) {
    super(personTokenRefusal(problem), options)
    this.name = "PersonTokenError"
    this.problem = problem
  }
}

/** Who an action goes as, and the environment that makes Git and `gh` go so: the person, or the App when they're off or chose it. */
type Acting = { author: PullRequestAuthor; env?: Record<string, string>; expiresAt: string | null } | undefined

async function actingAs(personOf: PersonOf | undefined, asApp: boolean, repository: string | undefined, now = Date.now()): Promise<Acting> {
  const person = await personOf?.()
  if (!person) return undefined
  if (person.state === "off") return { author: { as: "app", chosen: false }, expiresAt: null }
  if (asApp) return { author: { as: "app", chosen: true }, env: { [MACHINE_GITHUB_AS]: "app" }, expiresAt: null }
  if (person.state === "unusable" || person.state === "unknown") throw new PersonTokenError({ reason: person.state, said: person.problem, ...repository && { repository } })
  if (person.expiresAt && Date.parse(person.expiresAt) <= now) throw new PersonTokenError({ reason: "expired", login: person.login, expiredAt: person.expiresAt, ...repository && { repository } })
  return { author: { as: "person", login: person.login }, expiresAt: person.expiresAt }
}

/** GitHub refusing the person's token, as Git or `gh` said it: revoked or lapsed, or short of what this repository needs. */
const TOKEN_REFUSED = /HTTP 401|Bad credentials|Authentication failed|Invalid username or (password|token)/i
const TOKEN_SHORT = /HTTP 40[34]|Resource not accessible|Permission to .* denied|returned error: 403|Could not resolve to a Repository|Repository not found|must have (push|write) access/i

/** A failure of a write that went as the person, as the problem it is when GitHub refused their token; undefined for any other. */
function personProblemOf(error: Error, acting: Acting, repository: string | undefined): PersonTokenError | undefined {
  if (acting?.author.as !== "person") return undefined
  const said = error instanceof GitError ? error.stderr || error.message : error.message
  const where = repository ? { repository } : {}
  // Git's helper or `gh` on the machine found the token gone between the ask and the write: still never the App.
  if (/Mako didn't (push|change the pull request)/.test(said)) return new PersonTokenError({ reason: "unusable", login: acting.author.login, said: "Your GitHub token was removed from this machine just now.", ...where }, { cause: error })
  if (TOKEN_REFUSED.test(said)) {
    const lapsed = acting.expiresAt !== null && Date.parse(acting.expiresAt) <= Date.now()
    return new PersonTokenError(lapsed ? { reason: "expired", login: acting.author.login, expiredAt: acting.expiresAt!, ...where } : { reason: "refused", login: acting.author.login, ...where }, { cause: error })
  }
  if (TOKEN_SHORT.test(said) || (error instanceof GitError && error.kind === "auth")) return new PersonTokenError({ reason: "no-access", login: acting.author.login, ...where }, { cause: error })
  return undefined
}

interface PullRequestOpened {
  pull: PullRequest
  /** On a cloud machine, who it went as; undefined on a Mac. */
  author?: PullRequestAuthor
  /** False when it was open already and was brought up to date. */
  opened: boolean
  /** Commits the push sent. */
  pushed: number
  edited: boolean
  /** Files with uncommitted changes, which the push didn't carry. */
  uncommitted: number
}

async function branchOf(git: Git, cwd: string): Promise<string> {
  return git.output(cwd, ["branch", "--show-current"]).catch(() => "")
}

/** `fresh`: what's said as a pull request is opened is read as of then; a status only shown takes the one held. */
async function uncommitted(git: Git, cwd: string, fresh = false): Promise<number> {
  const status = await checkoutStatuses(git).read(cwd, { fresh }).catch(() => "")
  return status ? status.split("\n").length : 0
}

/**
 * The branch's own copy on origin, `origin/<branch>`, once pushed; empty
 * before. Not its upstream: a branch made from `origin/main` may track that,
 * and its pull request's head is the branch of its own name.
 */
async function pushedRef(git: Git, cwd: string, branch: string): Promise<string> {
  const ref = `refs/remotes/origin/${branch}`
  return (await git.succeeds(cwd, ["rev-parse", "--verify", "--quiet", ref])) ? ref : ""
}

async function count(git: Git, cwd: string, range: string): Promise<number | null> {
  return git.output(cwd, ["rev-list", "--count", range]).then(Number, () => null)
}

async function ready(cwd: string) {
  const status = await githubStatus(cwd)
  const reason = pullSetupReason(status)
  if (reason) throw new Error(reason)
  return status
}

const TEMPLATE_NAMES = ["pull_request_template.md", "pull_request_template.txt"]

/** The repository's pull request template, from `.github`, `docs` or the root, in any case; the first of a folder of them. */
export async function pullTemplate(git: Git, cwd: string): Promise<string | null> {
  const root = await git.output(cwd, ["rev-parse", "--show-toplevel"]).catch(() => "")
  if (!root) return null
  for (const folder of [".github", "", "docs"]) {
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])
    const file = entries.find((entry) => entry.isFile() && TEMPLATE_NAMES.includes(entry.name.toLowerCase()))
    if (file) return readFile(join(root, folder, file.name), "utf8").then((text) => clipTemplate(text.trim()), () => null)
    const many = entries.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === "pull_request_template")
    if (many) {
      const inside = (await readdir(join(root, folder, many.name)).catch(() => [])).filter((name) => /\.(md|txt)$/i.test(name)).sort()
      if (inside[0]) return readFile(join(root, folder, many.name, inside[0]), "utf8").then((text) => clipTemplate(text.trim()), () => null)
    }
  }
  return null
}

/** The base a new pull request for this checkout targets, by the shared rule. */
async function baseFor(git: Git, cwd: string, branch: string, startedFrom: string | null | undefined, defaultBranch: string | undefined) {
  const remote = await listRemoteBranches(git, cwd).catch(() => [])
  return pullBaseFor(branch, startedFrom, remote, defaultBranch)
}

/** Why a new pull request from `branch` into `base` can't open, or null. */
async function openingBlocker(git: Git, cwd: string, branch: string, base: string | undefined, defaultBranch: string | undefined): Promise<string | null> {
  if (!base) return `${branch} is the repository's default branch. Pull requests come from another branch: put this work on its own branch first.`
  if (base === branch) return `A pull request can't merge ${branch} into itself. Pick another base.`
  if (branch === defaultBranch) return `${branch} is the repository's default branch. Pull requests come from another branch: put this work on its own branch first.`
  const ahead = await count(git, cwd, `refs/remotes/origin/${base}..HEAD`)
  if (ahead === 0) return `${branch} has no commits that ${base} doesn't. Commit the work first.`
  return null
}

/** This route never chooses another destination or retries a write after losing its reply. */
export async function deliverRevision(git: Git, cwd: string, request: DeliveryRequest, authorized: () => boolean, personOf?: PersonOf): Promise<DeliveryOutcome> {
  const { repository, head } = request
  const blocked: DeliveryOutcome = { state: "blocked", detail: "Verify the checkout, permission, branch protection and exact revision. No alternative route was taken." }
  const uncertain: DeliveryOutcome = { state: "uncertain", detail: "Verify the remote state before settling. Do not resubmit." }
  try {
    const status = await ready(cwd)
    if (status.repo?.toLowerCase() !== repository || !authorized()) return blocked
    const acting = await actingAs(personOf, false, repository)
    if (request.route === "ready-merge") {
      try {
        if (!await readyDraft(cwd, repository, request.number, head, authorized)) return blocked
        return { state: "ready", detail: "Ready at the requested head. Mako tracks checks and the queue." }
      } catch { return uncertain }
    }
    const origin = await git.output(cwd, ["remote", "get-url", "origin"])
    if (!origin || origin !== await git.output(cwd, ["remote", "get-url", "--push", "--all", "origin"])) return blocked
    forgetGitHubReads()
    const base = await writableMain(cwd, repository)
    if (!base || !await git.succeeds(cwd, ["merge-base", "--is-ancestor", base, head])) return blocked
    if (await git.output(cwd, ["rev-parse", "HEAD"]) !== head || !authorized()) return blocked
    try {
      if (base !== head) await git.run({ cwd, args: ["push", "--no-force", "--no-follow-tags", "origin", `${head}:refs/heads/main`], ...acting?.env && { env: acting.env } })
      if ((await git.output(cwd, ["ls-remote", "--refs", "origin", "refs/heads/main"])).split("\t")[0] !== head) return uncertain
      return { state: "delivered", detail: `Verified ${repository}:main at ${head}.` }
    } catch { return uncertain }
  } catch { return blocked }
}

/** Push the branch to its own name on origin, never forcing; a rejection says what to do instead. */
async function push(git: Git, cwd: string, branch: string, acting: Acting, repository: string | undefined): Promise<void> {
  try {
    await git.run({ cwd, args: ["push", "--set-upstream", "origin", `HEAD:refs/heads/${branch}`], ...acting?.env && { env: acting.env } })
  } catch (raw) {
    const problem = raw instanceof Error ? personProblemOf(raw, acting, repository) : undefined
    if (problem) throw problem
    const message = raw instanceof Error ? raw.message : String(raw)
    if (/rejected|non-fast-forward|fetch first/i.test(message))
      throw new Error(`origin/${branch} has commits this branch doesn't. Pull them in first (git pull --no-rebase origin ${branch}), then try again. Mako never force-pushes.`, { cause: raw })
    throw new Error(`Git couldn't push ${branch}: ${message}`, { cause: raw })
  }
}

/**
 * Pushes one commit to a branch of `origin`, never forcing, as whoever this host's pull requests go as. The
 * repository's push hooks aren't run: they look at the checkout, and what's pushed isn't in one.
 */
export async function pushCommit(git: Git, cwd: string, commit: string, branch: string, repository: string, personOf?: PersonOf): Promise<void> {
  const acting = await actingAs(personOf, false, repository)
  try {
    await git.run({ cwd, args: ["push", "--quiet", "--no-verify", "origin", `${commit}:refs/heads/${branch}`], ...acting?.env && { env: acting.env } })
  } catch (raw) {
    throw (raw instanceof Error ? personProblemOf(raw, acting, repository) : undefined) ?? raw
  }
}

/**
 * Push the branch and open its pull request, or bring the open one up to
 * date: push its new commits and, given a title or body, edit them. The base
 * is `draft.base`, else the shared rule. `credit`: an agent's body as it goes, a new pull request's even when it gave
 * none (`CommitAttribution.credit`); the Git sidebar's own go as written.
 */
export async function openPullRequest(git: Git, cwd: string, draft: PullRequestDraft, startedFrom?: string | null, personOf?: PersonOf, credit?: (body: string) => string): Promise<PullRequestOpened> {
  forgetGitHubReads()
  const status = await ready(cwd)
  const branch = await branchOf(git, cwd)
  if (!branch) throw new Error("This checkout isn't on a branch. Check one out or create one first.")
  // Who it goes as is settled before anything is pushed: a person whose token can't be used is told so, never pushed as the App.
  const acting = await actingAs(personOf, draft.as === "app", status.repo)
  const author = acting && { author: acting.author }
  const writing = <T>(work: Promise<T>) => work.catch((error: Error) => { throw personProblemOf(error, acting, status.repo) ?? error })
  const [existing, remote, left] = await Promise.all([pullForBranch(cwd), pushedRef(git, cwd, branch), uncommitted(git, cwd, true)])
  if (existing?.state === "open") {
    const pushed = remote ? (await count(git, cwd, `${remote}..HEAD`)) ?? 0 : 0
    await push(git, cwd, branch, acting, status.repo)
    forgetGitHubReads()
    const edit = { title: draft.title?.trim() || undefined, body: draft.body === undefined ? undefined : (credit?.(draft.body) ?? draft.body).trim() }
    const edited = edit.title !== undefined || edit.body !== undefined
    // The push already happened: a refused edit says so, so nobody pushes again thinking nothing went.
    if (edited) await writing(editPull(cwd, existing.number, edit, acting?.env)).catch((error: Error) => {
      const done = pushed ? `Pushed ${plural(pushed, "commit")} to #${existing.number}` : `#${existing.number} had nothing new to push`
      throw new Error(`${done}, but GitHub didn't change its title or body: ${error.message}`, { cause: error })
    })
    return { pull: (await pullForBranch(cwd)) ?? existing, opened: false, pushed, edited, uncommitted: left, ...author }
  }
  const title = draft.title?.trim()
  if (!title) throw new Error("A new pull request needs a title.")
  const base = draft.base?.trim() || await baseFor(git, cwd, branch, startedFrom, status.defaultBranch)
  const blocked = await openingBlocker(git, cwd, branch, base, status.defaultBranch)
  if (blocked) throw new Error(blocked)
  const pushed = (await count(git, cwd, `${remote || `refs/remotes/origin/${base}`}..HEAD`)) ?? 0
  await push(git, cwd, branch, acting, status.repo)
  await writing(createPull(cwd, { title, body: (credit?.(draft.body ?? "") ?? draft.body ?? "").trim(), base, draft: draft.draft }, acting?.env))
  const pull = await pullForBranch(cwd)
  if (!pull) throw new Error("GitHub opened the pull request but didn't return it. pull_request_status reads it.")
  return { pull, opened: true, pushed, edited: false, uncommitted: left, ...author }
}

/**
 * A merge's turn at its base (`LandLeases`): taken once the pull request is read and may merge, let go once GitHub
 * merged or queued it or refused. `begin` refuses (throws) while another lander holds the base or its land isn't in
 * this branch; `queue`, the base lands through GitHub's merge queue, which lines landers up itself.
 */
export interface Landing {
  begin(pull: PullRequest, repository: string): Promise<{ queue: boolean }>
  end(pull: PullRequest, repository: string, merged: boolean): Promise<void>
}

/**
 * Merge the branch's open pull request on GitHub, only when the shared guard allows, with a method the repository
 * allows. On a cloud machine it goes as the person while they open pull requests as themselves, as opening does.
 * With `landing`, it takes its turn at the base first, or joins the base's merge queue. Either way only the head whose
 * checks were read merges: a push while it waits its turn is refused.
 */
export async function mergePullRequest(cwd: string, method?: MergeMethod, personOf?: PersonOf, asApp = false, landing?: Landing): Promise<{ pull: PullRequest; method: MergeMethod; author?: PullRequestAuthor; queued?: { position?: number; headCommit?: string } }> {
  forgetGitHubReads()
  const status = await ready(cwd)
  const acting = await actingAs(personOf, asApp, status.repo)
  const snapshot = await pullSnapshot(cwd)
  if (snapshot?.pull.state !== "open") throw new Error("This branch has no open pull request. pull_request_open opens one.")
  const { method: chosen, queued } = await mergeRead(cwd, snapshot, status.repo, acting, method, landing)
  // A queue entry confirms this pull. Resolving the branch again could name a different pull or lose that confirmation.
  return { pull: queued ? snapshot.pull : (await pullForBranch(cwd)) ?? snapshot.pull, method: chosen, ...acting && { author: acting.author }, ...queued && { queued: { ...queued, headCommit: snapshot.headRefOid } } }
}

/**
 * Lands an open pull request by its number, only at `head` and by every rule `mergePullRequest` merges by: what Mako
 * does for a lead that settled a Fin's follow-up with `land` (`PullLandings`). `cwd` is any checkout of its repository.
 */
export async function landPullRequest(cwd: string, { number, head, method }: { number: number; head: string; method?: MergeMethod }, landing: Landing, personOf?: PersonOf): Promise<{ queued: boolean }> {
  forgetGitHubReads()
  const status = await ready(cwd)
  const acting = await actingAs(personOf, false, status.repo)
  const snapshot = await pullSnapshot(cwd, number)
  if (!snapshot) throw new Error(`GitHub didn't return #${number}.`)
  if (snapshot.headRefOid !== head) throw new Error(`#${number} has a newer commit than ${head}, the one to land.`)
  try {
    return { queued: (await mergeRead(cwd, snapshot, status.repo, acting, method, landing)).queued !== undefined }
  } finally {
    forgetGitHubReads()
  }
}

function mergeBlocker(pull: PullRequest): string | undefined {
  return pull.draft ? "Draft. Keep any hold until released, then mark ready for review before merging" : pullMergeReason(pull)
}

/** Merges the pull request `read` says, at the head its checks were read on, or adds it to its base's merge queue. */
async function mergeRead(cwd: string, read: NonNullable<Awaited<ReturnType<typeof pullSnapshot>>>, repository: string | undefined, acting: Awaited<ReturnType<typeof actingAs>>, method: MergeMethod | undefined, landing: Landing | undefined): Promise<{ method: MergeMethod; queued?: { position?: number } }> {
  const { pull, id, headRefOid } = read
  const reason = mergeBlocker(pull)
  if (reason) throw new Error(`#${pull.number} can't merge yet. ${reason}.`)
  const allowed = (await mergeMethods(cwd)) ?? [...MERGE_METHODS]
  const chosen = method ?? allowed[0]
  if (!chosen) throw new Error("This repository allows no merge method.")
  if (!allowed.includes(chosen)) throw new Error(`This repository doesn't allow ${chosen} merges. It allows: ${allowed.join(", ")}.`)
  // The person's own merge (the Git sidebar) takes no turn, but a base with a merge queue is joined there too.
  const turn = landing && repository ? await landing.begin(pull, repository) : { queue: Boolean(repository && await mergeQueueRequired(cwd, repository, pull.base)) }
  let merged = false
  let queued: { position?: number } | undefined
  try {
    if (turn.queue) queued = await queuePull(cwd, pull.number, { repository: repository ?? "", base: pull.base, id, headRefOid }, acting?.env).catch((error: Error) => { throw personProblemOf(error, acting, repository) ?? error })
    else await mergePull(cwd, pull.number, chosen, headRefOid, acting?.env).catch((error: Error) => { throw personProblemOf(error, acting, repository) ?? error })
    merged = !turn.queue
  } finally {
    if (landing && repository) await landing.end(pull, repository, merged)
  }
  return { method: chosen, ...queued && { queued } }
}

/** The commit GitHub has for the branch: its copy on origin's, else `HEAD`. */
async function pushedCommit(git: Git, cwd: string, branch: string): Promise<string> {
  return git.output(cwd, ["rev-parse", (await pushedRef(git, cwd, branch)) || "HEAD"])
}

/** Re-run the failed jobs of every GitHub Actions run that failed on the branch's pushed commit; how many runs. */
export async function rerunFailedChecks(git: Git, cwd: string): Promise<number> {
  forgetGitHubReads()
  const branch = await branchOf(git, cwd)
  if (!branch) throw new Error("This checkout isn't on a branch.")
  const runs = await failedRuns(cwd, branch, await pushedCommit(git, cwd, branch))
  for (const run of runs) await rerunFailedJobs(cwd, run.id)
  return runs.length
}

interface StatusIssue {
  github: string
  reason: "setup" | "auth" | "missing-reference" | "rate-limited" | "unavailable"
  next: string
  retryAt?: number
}

function setupIssue(status: GitHubStatus): StatusIssue | undefined {
  const github = pullSetupReason(status)
  if (!github) return
  const reason = status.limited ? "rate-limited" : status.repoLookup ? "unavailable" : status.installed && !status.authenticated ? "auth" : "setup"
  const retryAt = (status.limited ?? status.repoLookup ?? status.locked)?.until
  const next = retryAt
    ? "Retry pull_request_status with the same arguments after the deadline."
    : "Once GitHub access is ready, retry pull_request_status with the same arguments."
  return { github, reason, retryAt, next }
}

/** Only known signals identify a missing reference. Never quote command output in an agent's error. */
export function statusIssue(error: Error | undefined): StatusIssue {
  const cause = error?.cause ?? error
  if (cause instanceof GitHubRateLimitError || cause instanceof GitHubRepositoryLookupError) {
    const reason = cause instanceof GitHubRateLimitError ? "rate-limited" : cause instanceof GitHubSignInLocked ? "auth" : "unavailable"
    return { github: cause.message, reason, retryAt: cause.retryAt, next: "Retry pull_request_status with the same arguments after the deadline." }
  }
  const stderr = cause instanceof Error && "stderr" in cause ? String(cause.stderr) : ""
  if (/HTTP 40[13]|bad credentials|gh auth login|resource not accessible/i.test(stderr)) {
    return { reason: "auth", github: "GitHub refused this read.", next: "Check the GitHub login and repository permissions before retrying pull_request_status." }
  }
  if (/HTTP 404|could not resolve to a PullRequest|no (?:workflow )?run found|no job found/i.test(stderr)) {
    return { reason: "missing-reference", github: "GitHub could not find this reference or it is hidden from this login.", next: "Check the repository, number or log ID and read access before calling pull_request_status again." }
  }
  return { reason: "unavailable", github: "GitHub did not return a usable response.", next: "Check connectivity and retry pull_request_status later with the same arguments." }
}

export interface PullRequestReport extends Partial<StatusIssue> {
  branch: string | null
  uncommittedFiles: number
  pullRequest?: {
    number: number
    title: string
    url: string
    state: "open" | "draft" | "merged" | "closed"
    base: string
    headCommit?: string
    unpushedCommits?: number
    /** Totals and the checks that didn't pass (`compactChecks`); with `checks: "all"`, every check. */
    checks: CompactChecks | { name: string; state: string; url?: string }[] | "none reported"
    review: PullRequest["reviewDecision"]
    reviews?: string[]
    mergeable: PullRequest["mergeable"]
    merge: string
    reviewComments?: { at: string; comments: string[] }[]
    failedLogs?: ({ workflow: string; url: string; log: string; run?: number } & Partial<StatusIssue>)[] | string
  }
  /** With no pull request open: what opening one would do, or what's in the way. */
  opening?: {
    base: string | null
    commits: string[]
    moreCommits?: number
    blocked?: string
    template: string | null
  }
  lastPullRequest?: { number: number; state: "merged" | "closed"; url: string }
}

/** The checks as an agent waiting on CI reads them: a count per state, then each check that didn't pass, one line each. */
interface CompactChecks {
  /** `59 passed, 12 skipped, 2 failed`: only the states some check is in. */
  totals: string
  /** `name: state link`, a matrix family sharing a state as one line: `gate (4, 9, 17): running link-of-the-first`. */
  notPassed?: string[]
}

const CHECK_STATES = ["passed", "skipped", "failed", "running", "cancelled", "unknown"] as const
/** A matrix job's name, `gate (12)` or `checks (eslint)`: its family and its value. */
const MATRIX = /^(.+) \(([^()]+)\)$/

function compactChecks(checks: readonly CheckSummary[]): CompactChecks {
  const counts = new Map<string, number>()
  const families = new Map<string, { family: string | null; state: string; checks: CheckSummary[] }>()
  for (const check of checks) {
    const state = check.skipped ? "skipped" : check.state
    counts.set(state, (counts.get(state) ?? 0) + 1)
    if (state === "passed" || state === "skipped") continue
    const family = MATRIX.exec(check.name)?.[1] ?? null
    const key = family === null ? `\0${check.name}\0${state}` : `${family}\0${state}`
    const group = families.get(key) ?? { family, state, checks: [] }
    group.checks.push(check)
    families.set(key, group)
  }
  const totals = CHECK_STATES.filter((state) => counts.get(state)).map((state) => `${counts.get(state)} ${state}`).join(", ")
  const notPassed = [...families.values()].map(({ family, state, checks: group }) => {
    const name = family !== null && group.length > 1 ? `${family} (${group.map((check) => MATRIX.exec(check.name)![2]).join(", ")})` : group[0]!.name
    const url = group.find((check) => check.url)?.url
    return `${name}: ${state}${url ? ` ${url}` : ""}`
  })
  return notPassed.length ? { totals, notPassed } : { totals }
}

function threadLines(threads: ReviewThread[]) {
  return threads.slice(0, 20).map((thread) => ({
    at: thread.line === null ? thread.path : `${thread.path}:${thread.line}`,
    comments: thread.comments.map(({ author, body }) => `${author}: ${body.length > COMMENT_CHARS ? `${body.slice(0, COMMENT_CHARS)}…` : body}`),
  }))
}

/** The branch's pull request with its checks, reviews and unresolved comments; with none open, what opening one would carry. */
export async function pullRequestReport(git: Git, cwd: string, options: { startedFrom?: string | null; logs?: boolean; checks?: "all" } = {}): Promise<PullRequestReport> {
  const [status, branch, left] = await Promise.all([githubStatus(cwd), branchOf(git, cwd), uncommitted(git, cwd)])
  const report: PullRequestReport = { branch: branch || null, uncommittedFiles: left }
  const issue = setupIssue(status)
  if (issue) return { ...report, ...issue }
  if (!branch) return report
  const snapshot = await pullSnapshot(cwd, undefined, { reportFailures: true })
  const pull = snapshot?.pull
  if (pull?.state === "open") {
    const [remote, threads] = await Promise.all([pushedRef(git, cwd, branch), status.repo ? openReviewThreads(cwd, status.repo, pull.number) : null])
    const unpushed = remote ? await count(git, cwd, `${remote}..HEAD`) : null
    const view = pullView(pull, threads, options.checks)
    if (snapshot?.headRefOid) view.headCommit = snapshot.headRefOid
    if (unpushed) view.unpushedCommits = unpushed
    if (options.logs) view.failedLogs = await failedLogs(cwd, branch, await pushedCommit(git, cwd, branch))
    return { ...report, pullRequest: view }
  }
  if (pull) report.lastPullRequest = { number: pull.number, state: pull.state === "merged" ? "merged" : "closed", url: pull.url }
  const base = await baseFor(git, cwd, branch, options.startedFrom, status.defaultBranch)
  const [subjects, blocked, template] = await Promise.all([
    base ? git.output(cwd, ["log", "--format=%h %s", `refs/remotes/origin/${base}..HEAD`]).catch(() => "") : Promise.resolve(""),
    openingBlocker(git, cwd, branch, base, status.defaultBranch),
    pullTemplate(git, cwd),
  ])
  const commits = subjects ? subjects.split("\n") : []
  report.opening = { base: base ?? null, commits: commits.slice(0, COMMITS_LISTED), template }
  if (commits.length > COMMITS_LISTED) report.opening.moreCommits = commits.length - COMMITS_LISTED
  if (blocked) report.opening.blocked = blocked
  return report
}

type PullView = NonNullable<PullRequestReport["pullRequest"]>

/** A pull request as `pull_request_status` reads it: its checks, reviews and unresolved comments. */
function pullView(pull: PullRequest, threads: ReviewThread[] | null, checks: "all" | undefined): PullView {
  const view: PullView = {
    number: pull.number,
    title: pull.title,
    url: pull.url,
    state: pull.state === "open" ? (pull.draft ? "draft" : "open") : pull.state,
    base: pull.base,
    checks: !pull.checks.length
      ? "none reported"
      : checks === "all"
        ? pull.checks.map(({ name, state, skipped, url }) => ({ name, state: skipped ? "skipped" : state, ...url && { url } }))
        : compactChecks(pull.checks),
    review: pull.reviewDecision,
    mergeable: pull.mergeable,
    merge: pull.state === "open" ? mergeBlocker(pull) ?? "No reported blocker. Merge only when asked or when merging is next on full access. Respect any hold." : `It is ${pull.state}.`,
  }
  if (pull.reviews.length) view.reviews = pull.reviews.map((review) => `${review.login}: ${review.state}`)
  if (threads?.length) view.reviewComments = threadLines(threads)
  return view
}

type LogTarget = { job: number } | { run: number }

interface NamedStatus extends Partial<StatusIssue> {
  pullRequest?: PullView & { head: string }
  log?: LogTarget & ({ log: string } | { state: "running"; next: string })
}

/** A number and a log can be requested together. Check the repository and login once for both. */
export async function namedStatus(cwd: string, options: { number?: number; logs?: boolean; checks?: "all"; log?: LogTarget }): Promise<NamedStatus> {
  const status = await githubStatus(cwd)
  const issue = setupIssue(status)
  if (issue) return issue
  const { number, log } = options
  const snapshot = number === undefined ? null : await pullSnapshot(cwd, number, { reportFailures: true })
  const report: NamedStatus = {}
  if (log) report.log = await namedLog(cwd, log, snapshot?.pull)
  if (!snapshot) return report
  const { pull, headRefOid } = snapshot
  const threads = pull.state === "open" && status.repo ? await openReviewThreads(cwd, status.repo, pull.number) : null
  const view: NonNullable<NamedStatus["pullRequest"]> = { ...pullView(pull, threads, options.checks), head: pull.head }
  if (headRefOid) view.headCommit = headRefOid
  if (options.logs && !log) view.failedLogs = headRefOid ? await failedLogs(cwd, pull.head, headRefOid) : "GitHub didn't say which commit is its head, so its runs can't be matched."
  report.pullRequest = view
  return report
}

/** Only skip a log read when the running check links to this exact job or run. Other checks can finish earlier. */
async function namedLog(cwd: string, target: LogTarget, pull?: PullRequest): Promise<NonNullable<NamedStatus["log"]>> {
  const waiting = {
    ...target,
    state: "running" as const,
    next: (pull ? "" : "If this belongs to a pull request, call wait on that pull request until checks and end your turn. ") +
      "Once it finishes, read the log with pull_request_status using the same repository and ID.",
  }
  if (pull?.checks.some(check => {
    if (check.state !== "running" || !check.url) return false
    const link = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?(?:[?#]|$)/.exec(check.url)
    return link && ("job" in target ? Number(link[2]) === target.job : Number(link[1]) === target.run)
  })) return waiting
  try {
    if ("job" in target) return { ...target, log: await jobLog(cwd, target.job, LOG_LINES) }
    const log = await failedRunLog(cwd, target.run, LOG_LINES)
    return { ...target, log: log || "No job of this run failed, so it has no failed log." }
  } catch (error) {
    if (!(error instanceof Error && /^(?:job|run) \d+ is still in progress\b/i.test(error.message))) throw error
    return waiting
  }
}

async function failedLogs(cwd: string, branch: string, commit: string): Promise<PullView["failedLogs"]> {
  const runs = await failedRuns(cwd, branch, commit, { reportFailures: true })
  if (!runs.length) return "No GitHub Actions run failed on the pushed commit. A failing check from another service has its link in checks."
  return Promise.all(runs.slice(0, LOG_RUNS).map(async ({ id, workflow, url }) => {
    try {
      return { workflow, url, log: await failedRunLog(cwd, id, LOG_LINES) }
    } catch (error) {
      const issue = statusIssue(error instanceof Error ? error : undefined)
      return { workflow, url, run: id, log: issue.github, ...issue }
    }
  }))
}

/** One line for what opening or updating did, as the agent and a toast both say it. */
export function openedSentence({ pull, opened, pushed, edited, author }: PullRequestOpened): string {
  const as = author ? ` ${authorWords(author)}` : ""
  if (opened) return `Opened #${pull.number}${pull.draft ? " as a draft" : ""} into ${pull.base}${as}: ${pull.url}`
  const parts = [pushed ? `pushed ${plural(pushed, "commit")}` : "nothing new to push", edited ? "updated its title and body" : null].filter(Boolean)
  return `#${pull.number} was already open${pull.draft ? " as a draft" : ""}; ${parts.join(" and ")}${as}: ${pull.url}`
}

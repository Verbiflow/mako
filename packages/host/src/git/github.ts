import { mapLimit } from "@mako/protocol/map-limit"
import { hostCommand } from "../base/host-command.js"
import { hostStopping, type HostStopping } from "../base/host-stopping.js"
import { hostFetch } from "../base/host-fetch.js"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GitHubCliMissing, GitHubReads, GitHubRateLimitError, GitHubRepositoryLookupError, GitHubSignInLocked, githubAnonymous, githubRateLimit, githubResource } from "./github-reads.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { isJsonObject, booleanValue, numberValue, stringValue, objectValue } from "../base/json-values.js"
import { findExecutable } from "../base/executable.js"
import { MACHINE_GITHUB_ENV } from "../contracts/machine-agent.js"
import type { PullRequest, GitHubStatus, CheckSummary, ReviewSummary } from "../contracts/git-workspace-search.js"
import type { PullRequestListing } from "../contracts/pull-request-search.js"
import { CI_INCOMPLETE_MS, type PullReading, type QueueRemoval } from "../contracts/pull-waits.js"
import { afterChecksPending } from "../contracts/poll-words.js"
import type { WorktreeBranchPull, WorktreePull } from "../contracts/thread-worktrees.js"
import { MERGE_METHODS, type MergeMethod } from "../contracts/git-actions.js"
import type { BranchPull } from "./pull-request-credit.js"
import { commonDirOf, type Git } from "@mako/git"
import { z } from "zod"
import { present } from "../base/present.js"

const run = hostCommand

/**
 * GitHub, through the `gh` CLI.
 *
 * Not through the REST API with an OAuth flow of our own, and that is a
 * decision rather than a shortcut. Anyone running an agent on a repo already
 * has `gh` authenticated, usually with an SSH protocol preference and an org
 * scope we would otherwise have to ask for again. Building a second login for
 * the same account is asking the user to solve a problem they already solved.
 *
 * The cost is a dependency we do not control, so every call degrades: no `gh`,
 * no auth, or no remote each report themselves plainly rather than failing.
 */

/** Ceilings so a hung `gh` cannot hold a panel open forever. */
const TIMEOUT = 15_000
const MAX_BUFFER = 8 * 1024 * 1024
const RepositoryResponse = z.lazy(() => z.object({
  full_name: z.string().regex(/^[^/]+\/[^/]+$/),
  html_url: z.string().url(),
  default_branch: z.string().nullable().optional(),
  allow_squash_merge: z.boolean().optional(),
  allow_merge_commit: z.boolean().optional(),
  allow_rebase_merge: z.boolean().optional(),
}))
const CommandFailure = z.lazy(() => z.object({ stderr: z.string() }))
async function githubExecutable(): Promise<string> {
  const executable = await findExecutable(process.env.GH_PATH ?? "gh")
  if (!executable) throw new Error("GitHub CLI was not found")
  return executable
}

/** `env`: added to `gh`'s environment, as on a cloud machine to open a pull request as Mako's App (`MACHINE_GITHUB_AS`). */
async function directGh(cwd: string, args: string[], env?: Readonly<Record<string, string>>, now: () => number = Date.now): Promise<string> {
  const repository = args[0] === "repo" && args[1] === "view" && args.includes("--json")
  try {
    const { stdout } = await run(await githubExecutable(), repository ? repositoryArgs(args, now) : args, {
      cwd,
      timeout: TIMEOUT,
      maxBuffer: MAX_BUFFER,
      ...env && { env: { ...process.env, ...env } },
    })
    if (!repository) return stdout
    const value = RepositoryResponse.parse(JSON.parse(stdout))
    return JSON.stringify({
      nameWithOwner: value.full_name,
      url: value.html_url,
      defaultBranchRef: value.default_branch ? { name: value.default_branch } : null,
      squashMergeAllowed: value.allow_squash_merge,
      mergeCommitAllowed: value.allow_merge_commit,
      rebaseMergeAllowed: value.allow_rebase_merge,
    })
  } catch (cause) {
    if (!repository) throw cause
    const limited = githubRateLimit(cause, now(), "core")
    if (limited) throw limited
    // Only gh's local remote-discovery refusal proves missing setup. HTTP/GraphQL/parse/timeout failures do not.
    const failure = CommandFailure.safeParse(cause)
    if (failure.success && /no git remotes found|none of the git remotes.*known GitHub host/i.test(failure.data.stderr)) throw cause
    throw new GitHubRepositoryLookupError(now() + 60_000)
  }
}

/** Keep gh's checkout/remote selection, but fetch repository metadata over REST instead of GraphQL repo view. */
function repositoryArgs(args: string[], now: () => number): string[] {
  const target = args[2]?.startsWith("--") ? undefined : args[2]
  if (!target) return ["api", "repos/{owner}/{repo}"]
  const parts = (target.startsWith("https://") ? target.slice(8) : target).replace(/\/$/, "").split("/")
  const hostname = parts.length === 3 ? parts.shift() : undefined
  if (parts.length !== 2 || parts.some(part => !/^[\w.-]+$/.test(part))) throw new GitHubRepositoryLookupError(now() + 60_000)
  return ["api", `repos/${parts.join("/")}`, ...(hostname ? ["--hostname", hostname] : [])]
}

// Entries belong to the host that owns the key, not to the process; stopping a host releases its reader.
const readers = new WeakMap<HostStopping, GitHubReads>()
function gh(cwd: string, args: string[], env?: Readonly<Record<string, string>>, expectedHead?: string): Promise<string> {
  const host = hostStopping()
  if (!host) return directGh(cwd, args, env).catch(cause => { throw githubRateLimit(cause, Date.now(), githubResource(args) ?? "core") ?? cause })
  host.signal.throwIfAborted()
  let reader = readers.get(host)
  if (!reader) {
    reader = new GitHubReads({
      run: directGh,
      common: async cwd => commonDirOf(cwd),
      branch: async cwd => (await run("git", ["symbolic-ref", "--short", "HEAD"], { cwd, timeout: TIMEOUT })).stdout.trim(),
      exists: present,
      now: Date.now,
      trace: (event, kind, detail) => { if (event !== "cached") hostLog("github", event, { kind, ...detail }) },
    })
    readers.set(host, reader)
  }
  return reader.run(cwd, args, env, expectedHead)
}

/**
 * Until when GitHub holds the pools a pull request needs (REST `core` and `graphql`) for the person's login on this
 * host, or undefined. What was last heard, never a request.
 */
function githubLimitedUntil(resources?: readonly string[]): number | undefined {
  const host = hostStopping()
  return host ? readers.get(host)?.limitedUntil(resources) : undefined
}

/** A write needs a fresh preflight; forgetting readings cannot bypass the login's rate-limit gate. */
export async function forgetGitHubReads(cwd?: string): Promise<void> {
  const host = hostStopping()
  if (!host) return
  const reader = readers.get(host)
  if (cwd) await reader?.forgetRepository(cwd)
  else reader?.forget()
}

type GitHubParser<TResult> = (value: JsonValue) => TResult | null

interface GitHubUser {
  login?: string
  id?: string
}

interface GitHubRepository {
  nameWithOwner?: string
  defaultBranch?: string
}

interface ProcessFailure {
  message: string
}

async function ghJson<TResult>(
  cwd: string,
  args: string[],
  parse: GitHubParser<TResult>,
  options: { expectedHead?: string; reportFailures?: boolean } = {},
): Promise<TResult | null> {
  try {
    const value: JsonValue = JSON.parse(await gh(cwd, args, undefined, options.expectedHead))
    const parsed = parse(value)
    if (options.reportFailures && parsed === null) throw new Error("Invalid GitHub status response")
    return parsed
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError || cause instanceof GitHubRepositoryLookupError) throw cause
    if (options.reportFailures) {
      const failure = CommandFailure.safeParse(cause)
      if (args[0] === "pr" && args[2] === "--json" && failure.success && /^no pull requests found for branch /i.test(failure.data.stderr)) return null
      // The same report can help choose a repository for a write. Keep stderr private there too.
      throw new Error("GitHub could not complete the status read.", { cause })
    }
    return null
  }
}

function parseGitHubUser(value: JsonValue): GitHubUser | null {
  if (!isJsonObject(value)) return null
  return { login: stringValue(value.login), id: Number.isSafeInteger(value.id) ? String(value.id) : undefined }
}

function parseGitHubRepository(value: JsonValue): GitHubRepository | null {
  if (!isJsonObject(value)) return null
  const defaultBranchRef = objectValue(value.defaultBranchRef)
  return {
    nameWithOwner: stringValue(value.nameWithOwner),
    defaultBranch: stringValue(defaultBranchRef?.name),
  }
}

/**
 * On a cloud machine, who its person is on GitHub, from beside the machine's GitHub access (`MACHINE_GITHUB_ENV`).
 * That access is a GitHub App's token for the Thread's repository, which can't ask GitHub who it is (`api user` is
 * for a person's own sign-in), so the person is read from what the machine was given with it. Undefined anywhere
 * else, or while the machine has no access.
 */
/**
 * On a cloud machine, the repository its GitHub access is for (`access.json`'s `repository`), as `{ repo }`: what a
 * machine with no access says, so the desk can offer the fix for that repository.
 */
const OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

async function machineRepository(): Promise<{ repo?: string }> {
  const folder = process.env[MACHINE_GITHUB_ENV]
  if (!folder) return {}
  try {
    const value: JsonValue = JSON.parse(await readFile(join(folder, "access.json"), "utf8"))
    const repo = (isJsonObject(value) ? stringValue(value.repository) : undefined)?.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "")
    return repo && OWNER_NAME.test(repo) ? { repo } : {}
  } catch {
    return {}
  }
}

async function machineUser(): Promise<GitHubUser | undefined> {
  const folder = process.env[MACHINE_GITHUB_ENV]
  if (!folder) return undefined
  try {
    const value: JsonValue = JSON.parse(await readFile(join(folder, "access.json"), "utf8"))
    const user = isJsonObject(value) ? objectValue(value.user) : undefined
    const login = stringValue(user?.login)
    const id = stringValue(user?.id)
    return login ? { login, id: id && /^\d+$/.test(id) ? id : undefined } : undefined
  } catch {
    return undefined
  }
}

const LookupFailure = z.lazy(() => z.object({ code: z.unknown().optional(), stderr: z.string().optional(), message: z.string().optional() }))

/** `gh`'s own words for a login it doesn't have: exit 4, `gh auth login`, GitHub refusing the token, or a GitHub App's token, which names no user. */
const SIGNED_OUT = /gh auth login|HTTP 401|Bad credentials|authentication required|not logged in|Resource not accessible by integration/i

/**
 * Who `gh` is signed in as; null only when `gh` says it isn't. Any other failure (a timeout, GitHub or the network
 * down, a reply that doesn't parse) says nothing about the login, so it's a lookup to try again
 * (`GitHubRepositoryLookupError`), never "Sign in": that sent agents to tell the person to run `gh auth login` while
 * their next push went through.
 */
async function accountUser(cwd: string): Promise<GitHubUser | null> {
  let text: string
  try {
    text = await gh(cwd, ["api", "user"])
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError || cause instanceof GitHubRepositoryLookupError) throw cause
    // Asked with no token: gh's sign-in is there but locked in the Keychain. Said before SIGNED_OUT, which its 401 matches.
    if (githubAnonymous(cause)) throw new GitHubSignInLocked(Date.now() + 60_000)
    const failure = LookupFailure.safeParse(cause)
    if (failure.success && (failure.data.code === 4 || SIGNED_OUT.test(`${failure.data.stderr ?? ""}\n${failure.data.message ?? ""}`))) return null
    hostLog("github", "the account lookup failed")
    throw new GitHubRepositoryLookupError(Date.now() + 60_000)
  }
  try {
    return parseGitHubUser(JSON.parse(text))
  } catch {
    throw new GitHubRepositoryLookupError(Date.now() + 60_000)
  }
}

/**
 * Who is signed in to `gh` here, for lists that say what's the person's own: their login, null when nobody is.
 * Throws `GitHubCliMissing` without `gh`, and a lookup to try again when GitHub didn't say.
 */
export async function githubViewer(cwd: string): Promise<string | null> {
  if (!(await githubInstalled(cwd))) throw new GitHubCliMissing()
  return ((await machineUser()) ?? (await accountUser(cwd)))?.login ?? null
}

/** How long a `gh` that ran answers for: every status asked started one just to hear its version. */
const INSTALLED_FOR_MS = 10 * 60_000
// Per host, as its readings are: the executable that ran, and when.
const installed = new WeakMap<HostStopping, Map<string, number>>()

/** Whether `gh` runs here. One that ran is taken as there for `INSTALLED_FOR_MS`; one that didn't is tried on every ask, so installing it shows at once. */
async function githubInstalled(cwd: string): Promise<boolean> {
  const host = hostStopping()
  let ran = host && installed.get(host)
  if (host && !ran) installed.set(host, ran = new Map())
  try {
    const executable = await githubExecutable()
    if (ran && Date.now() - (ran.get(executable) ?? -Infinity) < INSTALLED_FOR_MS) return true
    await run(executable, ["--version"], { cwd, timeout: TIMEOUT })
    ran?.set(executable, Date.now())
    return true
  } catch {
    return false
  }
}

/**
 * Whether GitHub is usable here, and if not, exactly why.
 *
 * Setup problems stay distinct from transient lookup failures: a rate limit
 * retains the host's deadline instead of becoming a missing login or remote.
 */
export async function githubStatus(cwd: string): Promise<GitHubStatus> {
  if (!(await githubInstalled(cwd))) return { installed: false, authenticated: false }

  let who: GitHubUser | null | undefined
  try {
    who = (await machineUser()) ?? (await accountUser(cwd))
    const login = who?.login
    // A cloud machine has no `gh` login of its own: the account's GitHub access is missing, and the desk fixes it.
    if (!login) return process.env[MACHINE_GITHUB_ENV] ? { installed: true, authenticated: false, cloud: true, ...await machineRepository() } : { installed: true, authenticated: false }

    const repo = await ghJson(
      cwd,
      ["repo", "view", "--json", "nameWithOwner,defaultBranchRef"],
      parseGitHubRepository
    )

    // Kept readings can say who and where while GitHub holds a pool a pull request spends: said as the limit it is,
    // so the desk waits for its deadline instead of asking for the pull request and being refused.
    const until = githubLimitedUntil()
    return {
      installed: true,
      authenticated: true,
      login,
      userId: who?.id,
      repo: repo?.nameWithOwner,
      defaultBranch: repo?.defaultBranch,
      ...(until !== undefined && { limited: { until } }),
    }
  } catch (cause) {
    if (cause instanceof GitHubSignInLocked) return { installed: true, authenticated: false, locked: { until: cause.retryAt } }
    if (cause instanceof GitHubRepositoryLookupError) return {
      installed: true,
      authenticated: Boolean(who?.login),
      ...(who?.login && { login: who.login, userId: who.id }),
      repoLookup: { state: "failed", until: cause.retryAt },
    }
    if (!(cause instanceof GitHubRateLimitError)) throw cause
    return {
      installed: true,
      authenticated: Boolean(who?.login),
      ...(who?.login && { login: who.login, userId: who.id }),
      limited: { until: cause.retryAt },
    }
  }
}

interface RawCheck {
  name?: string
  /** The workflow its run is a job of: two workflows may name a job alike. */
  workflowName?: string
  context?: string
  state?: string
  conclusion?: string
  status?: string
  detailsUrl?: string
  targetUrl?: string
  completedAt?: string
  startedAt?: string
}

interface RawReview {
  state?: string
  author?: GitHubUser
  submittedAt?: string
}

interface RawPull {
  number: number
  title: string
  body?: string
  state: string
  isDraft: boolean
  url: string
  headRefName: string
  baseRefName: string
  additions?: number
  deletions?: number
  changedFiles?: number
  mergeable?: string
  reviewDecision?: string
  createdAt?: string
  updatedAt?: string
  author?: GitHubUser
  statusCheckRollup?: RawCheck[]
  latestReviews?: RawReview[]
}

const PULL_FIELDS = [
  "number",
  "title",
  "body",
  "state",
  "isDraft",
  "url",
  "headRefName",
  "baseRefName",
  "additions",
  "deletions",
  "changedFiles",
  "mergeable",
  "reviewDecision",
  "createdAt",
  "updatedAt",
  "author",
  "statusCheckRollup",
  "latestReviews",
].join(",")

function parseRawCheck(value: JsonValue): RawCheck | null {
  if (!isJsonObject(value)) return null
  return {
    name: stringValue(value.name),
    workflowName: stringValue(value.workflowName),
    context: stringValue(value.context),
    state: stringValue(value.state),
    conclusion: stringValue(value.conclusion),
    status: stringValue(value.status),
    detailsUrl: stringValue(value.detailsUrl),
    targetUrl: stringValue(value.targetUrl),
    completedAt: stringValue(value.completedAt),
    startedAt: stringValue(value.startedAt),
  }
}

function parseRawReview(value: JsonValue): RawReview | null {
  if (!isJsonObject(value)) return null
  const author =
    value.author === undefined ? undefined : parseGitHubUser(value.author)
  return {
    state: stringValue(value.state),
    author: author ?? undefined,
    submittedAt: stringValue(value.submittedAt),
  }
}

function parseRawPull(value: JsonValue): RawPull | null {
  if (!isJsonObject(value)) return null
  const number = numberValue(value.number)
  const title = stringValue(value.title)
  const state = stringValue(value.state)
  const isDraft = booleanValue(value.isDraft)
  const url = stringValue(value.url)
  const headRefName = stringValue(value.headRefName)
  const baseRefName = stringValue(value.baseRefName)
  if (
    number === undefined ||
    title === undefined ||
    state === undefined ||
    isDraft === undefined ||
    url === undefined ||
    headRefName === undefined ||
    baseRefName === undefined
  ) {
    return null
  }

  return {
    number,
    title,
    body: stringValue(value.body),
    state,
    isDraft,
    url,
    headRefName,
    baseRefName,
    additions: numberValue(value.additions),
    deletions: numberValue(value.deletions),
    changedFiles: numberValue(value.changedFiles),
    mergeable: stringValue(value.mergeable),
    reviewDecision: stringValue(value.reviewDecision),
    createdAt: stringValue(value.createdAt),
    updatedAt: stringValue(value.updatedAt),
    author: parseOptionalUser(value.author),
    statusCheckRollup: parseJsonArray(value.statusCheckRollup, parseRawCheck),
    latestReviews: parseJsonArray(value.latestReviews, parseRawReview),
  }
}

function parseRawPullList(value: JsonValue): RawPull[] | null {
  if (!Array.isArray(value)) return null
  const pulls: RawPull[] = []
  for (const entry of value) {
    const pull = parseRawPull(entry)
    if (pull !== null) pulls.push(pull)
  }
  return pulls
}

function parseOptionalUser(
  value: JsonValue | undefined
): GitHubUser | undefined {
  if (value === undefined) return undefined
  return parseGitHubUser(value) ?? undefined
}

function parseJsonArray<TResult>(
  value: JsonValue | undefined,
  parse: GitHubParser<TResult>
): TResult[] | undefined {
  if (!Array.isArray(value)) return undefined
  const entries: TResult[] = []
  for (const item of value) {
    const entry = parse(item)
    if (entry !== null) entries.push(entry)
  }
  return entries
}

/**
 * Normalize a check.
 *
 * GitHub has two check systems with different shapes — the Checks API and the
 * older commit statuses — and `gh` passes both through as they come. Anything
 * downstream of here sees one shape, because "is CI green" should not require
 * the reader to know which system a repo happens to use.
 */
/**
 * A check's runs less those cancelled because another replaced them: a push twice or a retarget runs the same head
 * again and GitHub cancels the older run, which failed nothing. A cancelled run goes when another run of the same check
 * (its workflow and name) didn't end cancelled, or when a later cancelled one did; a lone cancelled run stays, and says
 * so (`toCheck`). Every other run stays as GitHub lists it: gh's rollup doesn't say which event started a run, so a
 * workflow run on both push and pull_request reads as two runs of one check, and neither's outcome may hide the other's.
 */
function withoutSuperseded<Check extends { name?: string; workflowName?: string; context?: string; conclusion?: string; startedAt?: string; completedAt?: string }>(checks: readonly Check[]): Check[] {
  const key = (check: Check) => `${check.workflowName ?? ""}\0${check.name ?? check.context ?? ""}`
  const cancelled = (check: Check) => check.conclusion?.toUpperCase() === "CANCELLED"
  const at = (check: Check) => timeOf(check.startedAt ?? check.completedAt) ?? Number.NEGATIVE_INFINITY
  const groups = new Map<string, Check[]>()
  for (const check of checks) groups.set(key(check), [...(groups.get(key(check)) ?? []), check])
  const kept = new Set<Check>()
  for (const runs of groups.values()) {
    const others = runs.filter((run) => !cancelled(run))
    // Of cancelled runs alone, the latest started (a tie, the one listed later) says the check's cancelled.
    const latest = runs.reduce<Check | undefined>((held, run) => (cancelled(run) && (!held || at(run) >= at(held)) ? run : held), undefined)
    for (const run of others.length ? others : latest ? [latest] : []) kept.add(run)
  }
  return checks.filter((check) => kept.has(check))
}

function toCheck(raw: RawCheck): CheckSummary {
  const name = raw.name ?? raw.context ?? "check"
  const url = raw.detailsUrl ?? raw.targetUrl
  const verdict = (raw.conclusion ?? raw.state ?? "").toUpperCase()
  const running = (raw.status ?? "").toUpperCase()

  if (
    running === "IN_PROGRESS" ||
    running === "QUEUED" ||
    running === "PENDING" ||
    verdict === "PENDING"
  ) {
    return { name, state: "running", url }
  }
  if (verdict === "SKIPPED") return { name, state: "passed", skipped: true, url }
  if (verdict === "SUCCESS" || verdict === "NEUTRAL") {
    return { name, state: "passed", url }
  }
  if (verdict === "FAILURE" || verdict === "ERROR" || verdict === "TIMED_OUT") {
    return { name, state: "failed", url }
  }
  // A cancelled run nothing replaced (`withoutSuperseded` drops one that was): it didn't fail, and didn't pass.
  if (verdict === "CANCELLED") return { name, state: "cancelled", url }
  return { name, state: "unknown", url }
}

function toReviews(raw: RawPull["latestReviews"]): ReviewSummary[] {
  return (raw ?? []).map((review) => ({
    login: review.author?.login ?? "someone",
    state:
      review.state === "APPROVED"
        ? "approved"
        : review.state === "CHANGES_REQUESTED"
          ? "changes"
          : "commented",
  }))
}

function toPull(raw: RawPull): PullRequest {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    state:
      raw.state === "MERGED"
        ? "merged"
        : raw.state === "CLOSED"
          ? "closed"
          : "open",
    draft: Boolean(raw.isDraft),
    url: raw.url,
    head: raw.headRefName,
    base: raw.baseRefName,
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    files: raw.changedFiles ?? 0,
    mergeable:
      raw.mergeable === "MERGEABLE"
        ? "clean"
        : raw.mergeable === "CONFLICTING"
          ? "conflicting"
          : "unknown",
    reviewDecision:
      raw.reviewDecision === "APPROVED"
        ? "approved"
        : raw.reviewDecision === "CHANGES_REQUESTED"
          ? "changes"
          : raw.reviewDecision === "REVIEW_REQUIRED"
            ? "required"
            : "none",
    author: raw.author?.login,
    updatedAt: raw.updatedAt ?? raw.createdAt,
    checks: withoutSuperseded(raw.statusCheckRollup ?? []).map(toCheck),
    reviews: toReviews(raw.latestReviews),
  }
}

/** The pull request for the branch you are on, if there is one. */
export async function pullForBranch(cwd: string): Promise<PullRequest | null> {
  return (await pullSnapshot(cwd))?.pull ?? null
}

/** Read the id and head with the checks. A second lookup after taking a turn could pick up a later push. */
export async function pullSnapshot(cwd: string, number?: number, options: { reportFailures?: boolean } = {}) {
  const selector = number === undefined ? [] : [String(number)]
  return ghJson(cwd, ["pr", "view", ...selector, "--json", `${PULL_FIELDS},id,headRefOid`], value => {
    if (!isJsonObject(value)) return null
    const raw = parseRawPull(value)
    return raw && { pull: toPull(raw), id: stringValue(value.id), headRefOid: stringValue(value.headRefOid) }
  }, options)
}

export async function listPulls(
  cwd: string,
  limit = 20
): Promise<PullRequest[]> {
  const raw = await ghJson(
    cwd,
    ["pr", "list", "--limit", String(limit), "--json", PULL_FIELDS],
    parseRawPullList
  )
  return raw ? raw.map(toPull) : []
}

const BranchPullsResponse = z.lazy(() => z.array(z.object({ number: z.number(), body: z.string().nullable(), created_at: z.string(), updated_at: z.string() })))

/**
 * The open pull requests from `branch` of the folder's repository, read from GitHub now over REST: never a reading
 * kept for a minute, which could predate one an agent opened seconds ago.
 */
export async function openPullsFrom(cwd: string, branch: string): Promise<BranchPull[]> {
  const output = await directGh(cwd, ["api", `repos/{owner}/{repo}/pulls?state=open&head={owner}:${encodeURIComponent(branch)}&per_page=10`])
  return BranchPullsResponse.parse(JSON.parse(output)).map((pull) => ({ number: pull.number, body: pull.body ?? "", createdAt: pull.created_at, updatedAt: pull.updated_at }))
}

/** Runs `gh` with arguments in a folder and returns what it printed; a test hands in its own. */
export type GitHubRunner = (cwd: string, args: string[]) => Promise<string>

/** `gh api`, for what this file has no reading of its own. */
export function githubApi(cwd: string, path: string): Promise<string> {
  return gh(cwd, ["api", path])
}

/** A pull request a Fin waits on, as the watch asks for it: by repository and number, or by number in the Fin's folder. */
export interface PullTarget {
  repository?: string
  number: number
  cwd: string
}

/** Bounded diagnostics only: neither a command's stderr nor its response belongs in a PR wake or host log. */
export class PullReadError extends Error {
  readonly reason: "request" | "response"
  constructor(reason: "request" | "response") {
    super("GitHub could not supply a complete pull request reading.")
    this.reason = reason
  }
}

const READING_FIELDS = "state,url,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,mergeable,mergeStateStatus,author,statusCheckRollup,latestReviews"

/** `owner/name` from a pull request's URL (`https://github.com/owner/name/pull/12`). */
function pullRefRepository(url: string): string | undefined {
  const found = /^https?:\/\/[^/\s]+\/([\w.-]+)\/([\w.-]+)\/pull\/\d+/.exec(url)
  return found ? `${found[1]}/${found[2]}` : undefined
}

/** How long a repository branch's required checks are kept once read; a failed read is tried again sooner. */
const REQUIRED_FRESH_MS = 60 * 60_000
const REQUIRED_RETRY_MS = 10 * 60_000

/** A ruleset rule as REST lists it for a branch; only `required_status_checks` names checks. */
const BranchRulesSchema = z.lazy(() => z.array(z.looseObject({
  type: z.string(),
  parameters: z.looseObject({ required_status_checks: z.array(z.looseObject({ context: z.string() })).optional() }).optional(),
})))
/** A branch protection's required status checks: `contexts`, and `checks` with each one's app. */
const ProtectionChecksSchema = z.lazy(() => z.looseObject({
  contexts: z.array(z.string()).optional(),
  checks: z.array(z.looseObject({ context: z.string() })).optional(),
}))

function requiredNames(output: string, field: "rules" | "protection"): string[] | undefined {
  const value: unknown = JSON.parse(output)
  if (field === "rules") {
    const rules = BranchRulesSchema.safeParse(value)
    return rules.success ? rules.data.flatMap((rule) => rule.type === "required_status_checks" ? rule.parameters?.required_status_checks?.map((check) => check.context) ?? [] : []) : undefined
  }
  const protection = ProtectionChecksSchema.safeParse(value)
  return protection.success ? [...protection.data.contexts ?? [], ...protection.data.checks?.map((check) => check.context) ?? []] : undefined
}

/**
 * The checks a repository's branch requires before a merge, by name: its rulesets
 * (`repos/{repo}/rules/branches/{branch}`) and its branch protection, read over REST once per repository and branch and
 * kept `REQUIRED_FRESH_MS`. Undefined when neither can be read, so a caller settles as it did without them. One per
 * host, made where the host is composed.
 */
export class RequiredChecks {
  private readonly kept = new Map<string, { until: number; value: Promise<BranchRules> }>()
  private readonly runner: GitHubRunner
  private readonly now: () => number

  constructor(runner: GitHubRunner = gh, now: () => number = () => Date.now()) {
    this.runner = runner
    this.now = now
  }

  async read(cwd: string, repository: string, branch: string): Promise<string[] | undefined> {
    return (await this.rules(cwd, repository, branch)).names
  }

  /** Whether the branch lands through GitHub's merge queue (a ruleset's `merge_queue` rule), from the same reading. */
  async queue(cwd: string, repository: string, branch: string): Promise<boolean> {
    return (await this.rules(cwd, repository, branch)).queue
  }

  private rules(cwd: string, repository: string, branch: string): Promise<BranchRules> {
    const key = `${repository.toLowerCase()}@${branch}`
    const kept = this.kept.get(key)
    if (kept && kept.until > this.now()) return kept.value
    const value = this.fetch(cwd, repository, branch)
    const entry = { until: this.now() + REQUIRED_FRESH_MS, value }
    this.kept.set(key, entry)
    void value.then((read) => { if (read.names === undefined) entry.until = this.now() + REQUIRED_RETRY_MS })
    return value
  }

  private async fetch(cwd: string, repository: string, branch: string): Promise<BranchRules> {
    const path = encodeURIComponent(branch)
    const read = async (api: string) => {
      try {
        return await this.runner(cwd, ["api", api])
      } catch {
        return undefined
      }
    }
    const [rulesText, protectionText] = await Promise.all([
      read(`repos/${repository}/rules/branches/${path}`),
      read(`repos/${repository}/branches/${path}/protection/required_status_checks`),
    ])
    const parsed = (text: string | undefined, field: "rules" | "protection") => {
      try {
        return text === undefined ? undefined : requiredNames(text, field)
      } catch {
        return undefined
      }
    }
    const rules = parsed(rulesText, "rules")
    const protection = parsed(protectionText, "protection")
    const queue = rulesText !== undefined && rulesHaveQueue(rulesText)
    // An unprotected branch answers 404 for its protection: what the rulesets say is all there is.
    if (rules === undefined && protection === undefined) return { queue }
    return { names: [...new Set([...(rules ?? []), ...(protection ?? [])])], queue }
  }
}

/** What `RequiredChecks` keeps of a branch: its required checks by name (undefined when unreadable) and whether it has a merge queue. */
interface BranchRules {
  names?: string[]
  queue: boolean
}

/** Whether a branch's ruleset rules (`repos/{repo}/rules/branches/{branch}`) hold a `merge_queue` rule. */
function rulesHaveQueue(output: string): boolean {
  try {
    const rules = BranchRulesSchema.safeParse(JSON.parse(output))
    return rules.success && rules.data.some((rule) => rule.type === "merge_queue")
  } catch {
    return false
  }
}

function timeOf(text: string | undefined): number | undefined {
  const at = text ? Date.parse(text) : Number.NaN
  return Number.isFinite(at) ? at : undefined
}

/**
 * One pull request's state, checks and reviews for the watch (`PullReading`), with the same `gh pr view` and the same
 * normalising of checks and reviews `pull_request_status` reads with. A bounded error when `gh` can't say.
 */
export async function readPull(target: PullTarget, runner: GitHubRunner = gh, required?: RequiredChecks): Promise<PullReading> {
  const args = ["pr", "view", String(target.number), ...(target.repository ? ["--repo", target.repository] : []), "--json", READING_FIELDS]
  let output: string
  try {
    output = await runner(target.cwd, args)
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError || cause instanceof GitHubRepositoryLookupError) throw cause
    throw new PullReadError("request")
  }
  let value: JsonValue
  try { value = JSON.parse(output) }
  catch { throw new PullReadError("response") }
  if (!isJsonObject(value)) throw new PullReadError("response")
  const state = stringValue(value.state)
  const url = stringValue(value.url)
  if (!state || !["OPEN", "CLOSED", "MERGED"].includes(state) || !url) throw new PullReadError("response")
  const rawChecks = parseJsonArray(value.statusCheckRollup, parseRawCheck)
  const rawReviews = parseJsonArray(value.latestReviews, parseRawReview)
  if (state === "OPEN" && value.statusCheckRollup === undefined) throw new PullReadError("response")
  for (const [raw, parsed] of [[value.statusCheckRollup, rawChecks], [value.latestReviews, rawReviews]] as const)
    if (raw !== undefined && raw !== null && (!Array.isArray(raw) || parsed?.length !== raw.length)) throw new PullReadError("response")
  const checks = withoutSuperseded(rawChecks ?? [])
  const reviews = rawReviews ?? []
  const author = parseOptionalUser(value.author)?.login
  const head = stringValue(value.headRefOid)
  const branch = stringValue(value.headRefName)
  const base = stringValue(value.baseRefName)
  const merge = state !== "OPEN" ? undefined : value.mergeable === "CONFLICTING" ? "conflicts" as const : value.mergeStateStatus === "BEHIND" ? "behind" as const : undefined
  const repository = target.repository ?? pullRefRepository(url)
  const requires = required && base && repository ? await required.read(target.cwd, repository, base) : undefined
  const queueEntry = state === "OPEN" && required && base && repository && await required.queue(target.cwd, repository, base)
    ? await readQueueEntry(target.cwd, repository, target.number, runner) ?? await readQueueEvents(target.cwd, repository, target.number, runner)
    : undefined
  // Auto-merge on, out of the queue, and GitHub blocking it with its checks finished: it won't join until something
  // changes. A check still running keeps it quiet (code scanning's analysis decides its alerts), but not one running
  // past `CI_INCOMPLETE_MS`, which may never end.
  const settling = checks.some((raw) => {
    const each = toCheck(raw).state
    const started = timeOf(raw.startedAt)
    return (each === "running" || each === "unknown") && (started === undefined || Date.now() - started < CI_INCOMPLETE_MS)
  })
  const held = queueEntry && !queueEntry.entry.queued && queueEntry.armed && (queueEntry.state === "BLOCKED" || queueEntry.state === "DIRTY") && base && repository && !settling
    ? await mergeBlockers(target.cwd, repository, Number(target.number), { base, ...(queueEntry.mergeable && { mergeable: queueEntry.mergeable }), ...(queueEntry.reviewDecision && { reviewDecision: queueEntry.reviewDecision }), checks: checks.map((raw) => toCheck(raw)), ...(requires && { required: requires }) }, runner)
    : undefined
  const mergeQueue = queueEntry && { ...queueEntry.entry, ...(held && { blocked: held.length ? held : [`GitHub holds it back (${queueEntry.state?.toLowerCase()}) without saying why`] }) }
  const started = checks.flatMap(check => {
    const at = timeOf(check.startedAt)
    return at !== undefined && at > 0 ? [at] : []
  })
  return {
    state: state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "open",
    url,
    ...(head && /^[a-f0-9]{40,64}$/.test(head) && { head }),
    ...(branch && { branch }),
    ...(base && { base }),
    ...(booleanValue(value.isDraft) && { draft: true as const }),
    ...(booleanValue(value.isCrossRepository) && { cross: true as const }),
    ...(merge && { merge }),
    ...(started.length && { headAt: Math.min(...started) }),
    ...(author && { author }),
    ...(requires && { required: requires }),
    ...(mergeQueue && { mergeQueue }),
    checks: checks.map((raw) => {
      const check = toCheck(raw)
      const at = timeOf(raw.completedAt ?? raw.startedAt)
      // Skipped rides beside the state, not as one: the watch's observation cursor keys on name, state and time, so an
      // outcome claimed before this kept it doesn't come round again.
      return { name: check.name, state: check.state, ...(check.skipped && { skipped: true as const }), ...(at !== undefined && { at }) }
    }),
    reviews: reviews.map((raw) => {
      const at = timeOf(raw.submittedAt)
      return { ...toReviews([raw])[0]!, ...(at !== undefined && { at }) }
    }),
  }
}

// The queue's last word on the pull request, added or removed, and for a removal the merge group's checks: its
// `beforeCommit` is the group's head, whose failed checks name what to fix and link the run.
const QUEUE_ENTRY_QUERY = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid isInMergeQueue autoMergeRequest { enabledAt } mergeStateStatus mergeable reviewDecision timelineItems(last: 1, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes { __typename ... on RemovedFromMergeQueueEvent { createdAt reason beforeCommit { statusCheckRollup { contexts(first: 50) { nodes { __typename ... on CheckRun { name conclusion checkSuite { workflowRun { url } } } ... on StatusContext { context state targetUrl } } } } } } } } } } }"

const GroupCheckSchema = z.lazy(() => z.looseObject({
  __typename: z.string().optional(),
  name: z.string().nullish(),
  conclusion: z.string().nullish(),
  checkSuite: z.looseObject({ workflowRun: z.looseObject({ url: z.string().nullish() }).nullish() }).nullish(),
  context: z.string().nullish(),
  state: z.string().nullish(),
  targetUrl: z.string().nullish(),
}))

const QueueEntrySchema = z.lazy(() => z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        isInMergeQueue: z.boolean(),
        headRefOid: z.string().optional(),
        autoMergeRequest: z.looseObject({}).nullish(),
        mergeStateStatus: z.string().nullish(),
        mergeable: z.string().nullish(),
        reviewDecision: z.string().nullish(),
        timelineItems: z.object({ nodes: z.array(z.looseObject({
          __typename: z.string().optional(),
          createdAt: z.string().optional(),
          reason: z.string().nullish(),
          beforeCommit: z.looseObject({ statusCheckRollup: z.looseObject({ contexts: z.looseObject({ nodes: z.array(GroupCheckSchema.nullable()) }) }).nullish() }).nullish(),
        }).nullable()) }),
      }),
    }),
  }),
}))

const FAILED_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "ERROR"])

/** A merge group's failed checks by name, and the first one's run (a workflow run, else its status's link). */
function groupFailures(nodes: readonly (z.infer<typeof GroupCheckSchema> | null)[]): Pick<QueueRemoval, "failed" | "run"> {
  const failed = nodes.flatMap((node) => {
    const verdict = (node?.conclusion ?? node?.state ?? "").toUpperCase()
    const name = node?.name ?? node?.context
    return node && name && FAILED_CONCLUSIONS.has(verdict) ? [{ name, run: node.checkSuite?.workflowRun?.url ?? node.targetUrl ?? undefined }] : []
  })
  const run = failed.find((each) => each.run?.startsWith("https://"))?.run
  return { ...(failed.length && { failed: [...new Set(failed.map((each) => each.name))] }), ...(run && { run }) }
}

/** An open pull request's place with its base's merge queue, as `readQueueEntry` reads it. */
interface QueueEntry {
  entry: NonNullable<PullReading["mergeQueue"]>
  headRefOid?: string
  /** Auto-merge is on: it joins the queue once GitHub lets it, which `gh pr merge` and older Macs rely on. */
  armed: boolean
  /** GraphQL's `mergeStateStatus` (`BLOCKED`, `DIRTY`, `CLEAN` …), `mergeable` and `reviewDecision`, as given. */
  state?: string
  mergeable?: string
  reviewDecision?: string
}

/**
 * Whether an open pull request is in its base's merge queue, the queue's last removal of it (when, why, and the merge
 * group's failed checks and run), and what GitHub says of merging it, over GraphQL: `gh pr view` has none of the
 * queue's. Only waits can fall back to issue events. Events lack the head needed to confirm a submission.
 */
async function readQueueEntry(cwd: string, repository: string, number: number, runner: GitHubRunner): Promise<QueueEntry | undefined> {
  const [owner, name] = repository.split("/")
  if (!owner || !name || !Number.isSafeInteger(number)) return undefined
  let read: ReturnType<typeof QueueEntrySchema.safeParse>
  try {
    read = QueueEntrySchema.safeParse(JSON.parse(await runner(cwd, ["api", "graphql", "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`, "-f", `query=${QUEUE_ENTRY_QUERY}`])))
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError) throw cause
    return undefined
  }
  if (!read.success) return undefined
  const pull = read.data.data.repository.pullRequest
  const last = pull.timelineItems.nodes.at(-1)
  // A node without its type is a removal as builds before the added event read them: only removals were asked for.
  const removal = last && (last.__typename === undefined || last.__typename === "RemovedFromMergeQueueEvent") ? last : undefined
  const at = timeOf(removal?.createdAt)
  const group = removal?.beforeCommit?.statusCheckRollup ? groupFailures(removal.beforeCommit.statusCheckRollup.contexts.nodes) : {}
  return {
    entry: {
      queued: pull.isInMergeQueue,
      ...(pull.autoMergeRequest && { autoMerge: true as const }),
      ...(at !== undefined && { removed: { at, ...(removal?.reason && { reason: removal.reason }), ...group } }),
    },
    armed: Boolean(pull.autoMergeRequest),
    headRefOid: pull.headRefOid,
    ...(pull.mergeStateStatus && { state: pull.mergeStateStatus }),
    ...(pull.mergeable && { mergeable: pull.mergeable }),
    ...(pull.reviewDecision && { reviewDecision: pull.reviewDecision }),
  }
}

const QueueEventsSchema = z.lazy(() => z.array(z.looseObject({ event: z.string(), created_at: z.string().optional() })))

/**
 * The queue's last word on a pull request from its issue's REST events (`added_to_merge_queue`,
 * `removed_from_merge_queue`), when GraphQL couldn't answer: a conditional read, free while nothing changed. It has no
 * reason and nothing of auto-merge. Undefined when it can't say either, or when a long history may hide the latest.
 */
async function readQueueEvents(cwd: string, repository: string, number: number, runner: GitHubRunner): Promise<QueueEntry | undefined> {
  // Said at each such reading: the watch reads an unchanged pull request every eight minutes at most.
  hostLog("github", "the merge queue's GraphQL reading failed; reading the pull request's events instead", { repository, number })
  try {
    const events = QueueEventsSchema.safeParse(JSON.parse(await runner(cwd, ["api", `repos/${repository}/issues/${number}/events?per_page=100`])))
    if (!events.success || events.data.length >= 100) return undefined
    const last = events.data.filter((each) => each.event === "added_to_merge_queue" || each.event === "removed_from_merge_queue").at(-1)
    const at = last?.event === "removed_from_merge_queue" ? timeOf(last.created_at) : undefined
    return { entry: { queued: last?.event === "added_to_merge_queue", ...(at !== undefined && { removed: { at } }) }, armed: false }
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError) throw cause
    return undefined
  }
}

/** What `mergeBlockers` reads of a pull request: its base, GitHub's merge facts, its head's checks and what the base requires. */
interface MergeFacts {
  base: string
  mergeable?: string
  reviewDecision?: string
  checks: readonly { name: string; state: PullReading["checks"][number]["state"] }[]
  required?: readonly string[]
}

/** The code scanning alerts named before "and N more". */
const NAMED_ALERTS = 5

const ScanAlertsSchema = z.lazy(() => z.array(z.looseObject({
  number: z.number().int(),
  rule: z.looseObject({ id: z.string().nullish(), severity: z.string().nullish(), security_severity_level: z.string().nullish() }),
  most_recent_instance: z.looseObject({ location: z.looseObject({ path: z.string().nullish(), start_line: z.number().int().nullish() }).nullish() }).nullish(),
})))
const ScanInstancesSchema = z.lazy(() => z.array(z.looseObject({ ref: z.string().nullish(), state: z.string().nullish() })))

/**
 * The code scanning alerts that hold a pull request back: open on it at the code scanning rule's default thresholds
 * (an error, or a security alert high or critical), and not open on its base too, which the rule doesn't count
 * against it. "code scanning alert #731 (js/bad-code-sanitization) at scripts/x.mjs:136". Empty when GitHub can't say.
 */
async function blockingAlerts(cwd: string, repository: string, number: number, base: string, runner: GitHubRunner): Promise<string[]> {
  let alerts
  try {
    alerts = ScanAlertsSchema.safeParse(JSON.parse(await runner(cwd, ["api", `repos/${repository}/code-scanning/alerts?pr=${number}&state=open&per_page=100`])))
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError) throw cause
    return []
  }
  if (!alerts.success) return []
  const over = alerts.data.filter((alert) => alert.rule.severity === "error" || alert.rule.security_severity_level === "high" || alert.rule.security_severity_level === "critical")
  const own: string[] = []
  for (const alert of over.slice(0, NAMED_ALERTS * 2)) {
    let onBase = false
    try {
      const instances = ScanInstancesSchema.safeParse(JSON.parse(await runner(cwd, ["api", `repos/${repository}/code-scanning/alerts/${alert.number}/instances?ref=${encodeURIComponent(`refs/heads/${base}`)}`])))
      onBase = instances.success && instances.data.some((instance) => instance.state === "open")
    } catch (cause) {
      if (cause instanceof GitHubRateLimitError) throw cause
    }
    if (onBase) continue
    const where = alert.most_recent_instance?.location
    const at = where?.path ? ` at ${where.path}${where.start_line ? `:${where.start_line}` : ""}` : ""
    own.push(`code scanning alert #${alert.number}${alert.rule.id ? ` (${alert.rule.id})` : ""}${at}`)
  }
  return own.length > NAMED_ALERTS ? [...own.slice(0, NAMED_ALERTS), `${own.length - NAMED_ALERTS} more code scanning alerts`] : own
}

/**
 * Why GitHub holds an open pull request back from merging or its base's merge queue, each a short clause an agent acts
 * on: a conflict, a review it needs, a required check missing or failed, the code scanning alerts its change brings.
 * Empty when none of these is so.
 */
export async function mergeBlockers(cwd: string, repository: string, number: number, facts: MergeFacts, runner: GitHubRunner = gh): Promise<string[]> {
  const reasons: string[] = []
  if (facts.mergeable === "CONFLICTING") reasons.push(`it conflicts with ${facts.base}`)
  if (facts.reviewDecision === "REVIEW_REQUIRED") reasons.push("it needs an approving review")
  if (facts.reviewDecision === "CHANGES_REQUESTED") reasons.push("a reviewer requested changes")
  for (const name of facts.required ?? []) {
    const check = facts.checks.find((each) => each.name === name)
    if (!check) reasons.push(`required check ${name} hasn't run on its head`)
    else if (check.state === "failed" || check.state === "cancelled") reasons.push(`required check ${name} ${check.state}`)
  }
  reasons.push(...await blockingAlerts(cwd, repository, number, facts.base, runner))
  return reasons
}

/** A pull request's head's checks by name and state, from `statusCheckRollup` as `gh pr view` prints it. */
function rollupChecks(rollup: JsonValue | undefined): MergeFacts["checks"] {
  return withoutSuperseded(parseJsonArray(rollup, parseRawCheck) ?? []).map((raw) => toCheck(raw))
}

/** What `PullRequestSearch` asks GitHub: the folder's repository, a search of its pull requests, and one by number. */
export interface PullRequestSource {
  /** `owner/name` of the repository `gh` resolves in the folder, null when it names none. Throws `gh`'s own words when it can't answer. */
  repository(cwd: string): Promise<string | null>
  /** Pull requests in every state matching a GitHub search, in its order. Throws `gh`'s own words when it can't answer. */
  search(cwd: string, repository: string, search: string, limit: number): Promise<PullRequestListing[]>
  /** One pull request by number; null when there is none or `gh` can't say. */
  view(cwd: string, repository: string, number: number): Promise<PullRequestListing | null>
}

const LISTING_FIELDS = "number,title,state,isDraft,url,headRefName,baseRefName,author,createdAt,updatedAt"

function toListing(raw: RawPull): PullRequestListing {
  const { number, title, state, draft, url, head, base, author, updatedAt } = toPull(raw)
  return { number, title, state, draft, url, head, base, author, updatedAt }
}

/** Pull requests by search and by number through `gh`, or through `runner` in a test. */
export function githubPullSource(runner: GitHubRunner = gh): PullRequestSource {
  const json = async (cwd: string, args: string[]): Promise<JsonValue> => {
    const stdout = await runner(cwd, args).catch((cause) => { throw ghFailure(cause) })
    return JSON.parse(stdout)
  }
  return {
    async repository(cwd) {
      const repository = parseGitHubRepository(await json(cwd, ["repo", "view", "--json", "nameWithOwner"]))
      return repository?.nameWithOwner ?? null
    },
    async search(cwd, repository, search, limit) {
      const pulls = parseRawPullList(await json(cwd, ["pr", "list", "--repo", repository, "--state", "all", "--limit", String(limit), "--search", search, "--json", LISTING_FIELDS]))
      if (!pulls) throw new Error("GitHub answered the pull request search with something other than a list")
      return pulls.map(toListing)
    },
    async view(cwd, repository, number) {
      try {
        const raw = parseRawPull(await json(cwd, ["pr", "view", String(number), "--repo", repository, "--json", LISTING_FIELDS]))
        return raw ? toListing(raw) : null
      } catch {
        return null
      }
    },
  }
}

/** Open pull requests a new Thread can work on: just what names and finds each branch. Null when `gh` can't answer here. */
export async function listPullHeads(cwd: string): Promise<WorktreePull[] | null> {
  return ghJson(
    cwd,
    ["pr", "list", "--state", "open", "--limit", "50", "--json", "number,title,headRefName,isDraft,author,updatedAt,isCrossRepository"],
    (value) => {
      if (!Array.isArray(value)) return null
      const pulls: WorktreePull[] = []
      for (const entry of value) {
        if (!isJsonObject(entry)) continue
        const number = numberValue(entry.number)
        const title = stringValue(entry.title)
        const branch = stringValue(entry.headRefName)
        if (number === undefined || title === undefined || !branch) continue
        pulls.push({
          number,
          title,
          branch,
          draft: booleanValue(entry.isDraft) ?? false,
          author: parseOptionalUser(entry.author)?.login ?? null,
          updatedAt: stringValue(entry.updatedAt) ?? null,
          cross: booleanValue(entry.isCrossRepository) ?? false,
        })
      }
      return pulls
    }
  )
}

/** Checks that ended, by pull request and head commit, at most this many: what a pull request says of them once it's merged or closed. */
const SETTLED_CHECKS = 512
// Per host, as its readings are.
const settledChecks = new WeakMap<HostStopping, Map<string, "passed" | "failed">>()

/**
 * Recent pull requests in any state, newest first, with the head commit and one word for their checks. Null when `gh`
 * can't answer here. Checks are read only for an open pull request whose head a worktree has out (`liveHeads`).
 */
export async function listBranchPulls(cwd: string, liveHeads: readonly string[] = [], liveBranches: ReadonlyMap<string, string> = new Map(), include?: (pull: WorktreeBranchPull) => boolean): Promise<WorktreeBranchPull[] | null> {
  const listed = await ghJson(
    cwd,
    ["pr", "list", "--state", "all", "--limit", "60", "--json", "number,title,url,headRefName,headRefOid,state,isDraft"],
    (value) => {
      if (!Array.isArray(value)) return null
      const pulls: WorktreeBranchPull[] = []
      for (const entry of value) {
        if (!isJsonObject(entry)) continue
        const number = numberValue(entry.number)
        const title = stringValue(entry.title)
        const url = stringValue(entry.url)
        const branch = stringValue(entry.headRefName)
        const head = stringValue(entry.headRefOid)
        const state = stringValue(entry.state)
        if (number === undefined || title === undefined || url === undefined || !branch || !head || !state) continue
        const checks = withoutSuperseded(parseJsonArray(entry.statusCheckRollup, parseRawCheck) ?? []).map(toCheck)
        pulls.push({
          number,
          title,
          url,
          branch,
          head,
          state: state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : booleanValue(entry.isDraft) ? "draft" : "open",
          checks: checks.length === 0
            ? null
            // A lone cancelled check didn't pass either: the list's mark has no word of its own for it.
            : checks.some((check) => check.state === "failed" || check.state === "cancelled")
              ? "failed"
              : checks.some((check) => check.state === "running")
                ? "running"
                : "passed",
        })
      }
      return pulls
    }
  )
  if (!listed) return null
  const live = new Set(liveHeads)
  const host = hostStopping()
  let settled = host && settledChecks.get(host)
  if (host && !settled) settledChecks.set(host, settled = new Map())
  // The login sends one request at a time. Keep room in its queue for a foreground
  // read even while the dashboard refreshes a repository full of open pull requests.
  return mapLimit(include ? listed.filter(include) : listed, 3, async pull => {
    const expected = liveBranches.get(pull.branch)
    const staleBranch = expected && expected !== pull.head && (pull.state === "open" || pull.state === "draft")
    // A merged or closed pull request's checks are over: a worktree kept after its merge had them asked for every
    // minute. It keeps the word they ended on, when that was read while it was open.
    if (pull.state === "merged" || pull.state === "closed") return { ...pull, checks: settled?.get(`${pull.url}\0${pull.head}`) ?? pull.checks }
    if (!live.has(pull.head) && !staleBranch) return pull
    const reading = await ghJson(cwd, ["pr", "view", String(pull.number), "--json", "number,title,url,headRefName,headRefOid,state,isDraft,statusCheckRollup"], value => {
      if (!isJsonObject(value)) return null
      const head = stringValue(value.headRefOid)
      const checks = withoutSuperseded(parseJsonArray(value.statusCheckRollup, parseRawCheck) ?? []).map(toCheck)
      const number = numberValue(value.number), branch = stringValue(value.headRefName), state = stringValue(value.state)
      return { head, checks, number, branch, state, draft: booleanValue(value.isDraft) }
    }, { expectedHead: expected ?? pull.head })
    if (!reading || reading.number !== pull.number || reading.branch !== pull.branch || reading.head !== (expected ?? pull.head)) return { ...pull, checks: null }
    const checks = reading.checks
    const word = checks.length === 0 ? null : checks.some(check => check.state === "failed" || check.state === "cancelled") ? "failed" as const : checks.some(check => check.state === "running") ? "running" as const : "passed" as const
    if (settled && (word === "passed" || word === "failed")) {
      settled.delete(`${pull.url}\0${reading.head}`)
      settled.set(`${pull.url}\0${reading.head}`, word)
      while (settled.size > SETTLED_CHECKS) settled.delete(settled.keys().next().value!)
    }
    return { ...pull, head: reading.head, state: reading.state === "MERGED" ? "merged" as const : reading.state === "CLOSED" ? "closed" as const : reading.draft ? "draft" as const : "open" as const, checks: word }
  })
}

export async function listRemoteBranches(git: Git, cwd: string): Promise<string[]> {
  const stdout = await git.text({ cwd, args: ["for-each-ref", "--format=%(refname:short)", "refs/remotes/origin"], read: true, timeoutMs: TIMEOUT, maxBytes: MAX_BUFFER })
  return stdout
    .split("\n")
    .map((branch) => branch.trim().replace(/^origin\//, ""))
    .filter((branch) => branch && branch !== "HEAD")
    .filter((branch, index, branches) => branches.indexOf(branch) === index)
    .sort((left, right) => left.localeCompare(right))
}

function parseProcessFailure(cause: unknown): ProcessFailure {
  return { message: cause instanceof Error ? cause.message : String(cause) }
}

export interface CreatePullOptions {
  title: string
  body: string
  base?: string
  draft?: boolean
  /** On a cloud machine whose person opens pull requests as themselves: open this one as Mako's App, as they chose. */
  as?: "app"
}

/** A `gh` failure in its own words: what it printed on stderr, not Node's "Command failed" line. */
function ghFailure(cause: unknown): Error {
  const stderr = cause instanceof Error && "stderr" in cause ? String(cause.stderr ?? "").trim() : ""
  return new Error(stderr || parseProcessFailure(cause).message, { cause })
}

/** Open a pull request for the pushed branch; the push and the rules are `pull-requests.ts`'s. */
export async function createPull(cwd: string, options: CreatePullOptions, env?: Readonly<Record<string, string>>): Promise<void> {
  const args = ["pr", "create", "--title", options.title, "--body", options.body]
  if (options.base) args.push("--base", options.base)
  if (options.draft) args.push("--draft")
  await gh(cwd, args, env).catch((cause) => { throw ghFailure(cause) })
}

/**
 * Change an open pull request's title or body over REST. Not `gh pr edit`: it reads the pull request's classic
 * Projects through GraphQL first, so it fails for any token without `read:project`, which a REST PATCH never needs.
 * The fields go as a JSON file (`--input`), so a long body never rides on the command line.
 */
export async function editPull(cwd: string, number: number, edit: { title?: string; body?: string }, env?: Readonly<Record<string, string>>): Promise<void> {
  const fields = { ...edit.title !== undefined && { title: edit.title }, ...edit.body !== undefined && { body: edit.body } }
  const folder = await mkdtemp(join(tmpdir(), "mako-pull-edit-"))
  try {
    const input = join(folder, "fields.json")
    await writeFile(input, JSON.stringify(fields))
    await gh(cwd, ["api", "-X", "PATCH", `repos/{owner}/{repo}/pulls/${number}`, "--input", input], env).catch((cause) => { throw ghFailure(cause) })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** A whole commit id, as a merge is pinned to. */
const HeadSchema = z.lazy(() => z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/))

/**
 * Merges the pull request at `head`, the commit its checks were read on, and no other: GitHub refuses it when someone
 * pushed in between, so a commit nobody checked never merges.
 */
export async function mergePull(cwd: string, number: number, method: MergeMethod, head: string | undefined, env?: Readonly<Record<string, string>>): Promise<void> {
  const pinned = HeadSchema.safeParse(head)
  if (!pinned.success) throw new Error(`GitHub didn't return a valid head commit for #${number}, so it wasn't merged. Use pull_request_status to read it again.`)
  await gh(cwd, ["pr", "merge", String(number), `--${method}`, "--match-head-commit", pinned.data], env).catch((cause) => {
    const said = ghFailure(cause)
    throw /head branch was modified|head (?:sha|commit).*(?:match|modified)/i.test(said.message)
      ? new Error(`#${number} has a newer commit than ${pinned.data}, whose checks were read, so it wasn't merged. Use pull_request_status to read the new one.`, { cause })
      : said
  })
}

/**
 * Whether `branch` of `repository` lands through GitHub's merge queue (a ruleset's `merge_queue` rule): then a pull
 * request is queued, and the queue lines up landers itself. False when the rules can't be read: the land lease holds.
 */
export async function mergeQueueRequired(cwd: string, repository: string, branch: string, runner: GitHubRunner = gh): Promise<boolean> {
  try {
    return rulesHaveQueue(await runner(cwd, ["api", `repos/${repository}/rules/branches/${encodeURIComponent(branch)}`]))
  } catch {
    return false
  }
}

const ENQUEUE_MUTATION = "mutation($id: ID!, $head: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { mergeQueueEntry { position } } }"

const EnqueuedSchema = z.lazy(() => z.object({ data: z.object({ enqueuePullRequest: z.object({ mergeQueueEntry: z.looseObject({ position: z.number().int().positive().optional() }).nullable() }) }) }))
/** The pull request `queuePull` pins: its node id and the head its checks passed on. */
const QueueTargetSchema = z.lazy(() => z.object({ id: z.string().regex(/^\S+$/), headRefOid: HeadSchema }))

interface QueueTarget {
  repository: string
  base: string
  id: string | undefined
  headRefOid: string | undefined
}

/**
 * Adds the pull request to its base's merge queue, pinned to the head its checks passed on, and says its place in line.
 * GraphQL's `enqueuePullRequest`, not `gh pr merge`, which only turns auto-merge on: a pull request GitHub blocks (a
 * code scanning alert, a review it needs) then sits outside the queue while the call said it joined. Queued only with
 * an entry for the checked head. Only a definite refusal warrants looking for blockers. A lost answer leaves the
 * outcome unknown and must never start another write.
 */
export async function queuePull(cwd: string, number: number, target: QueueTarget, env?: Readonly<Record<string, string>>, runner: GitHubRunner = (at, args) => gh(at, args, env)): Promise<{ position?: number }> {
  const status = `Use pull_request_status with number ${number} in ${target.repository}`
  const pull = QueueTargetSchema.safeParse(target)
  if (!pull.success) {
    const missing = pull.error.issues.map(issue => issue.path[0] === "id" ? "pull request ID" : "head commit").join(" and ")
    throw new Error(`GitHub didn't return a valid ${missing} for #${number}. No queue request was sent. ${status} to verify the head and checks. Queueing requires both fields.`)
  }
  const uncertain = `GitHub didn't confirm whether #${number} joined ${target.base}'s merge queue at ${pull.data.headRefOid}. Do not resubmit. ${status} to see if it merged or the head changed. An open pull request alone doesn't settle the outcome.`
  let output: string
  try {
    output = await runner(cwd, ["api", "graphql", "-f", `id=${pull.data.id}`, "-f", `head=${pull.data.headRefOid}`, "-f", `query=${ENQUEUE_MUTATION}`])
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError) throw cause
    const said = ghFailure(cause).message
    if (!/\(enqueuePullRequest\)|HTTP (?:401|403|404|422)\b/.test(said)) throw new Error(uncertain, { cause })
    throw new Error(await notQueuedWords(cwd, number, target, said, runner), { cause })
  }
  let answer: unknown
  try { answer = JSON.parse(output) } catch { answer = undefined }
  const parsed = EnqueuedSchema.safeParse(answer)
  const entry = parsed.success ? parsed.data.data.enqueuePullRequest.mergeQueueEntry : undefined
  if (entry) return entry.position === undefined ? {} : { position: entry.position }
  // A lost reply can follow a successful write. Only a read can confirm it, and only for the checked head.
  const current = await readQueueEntry(cwd, target.repository, number, runner).catch(cause => {
    // A limit on the read says nothing about the write.
    throw new Error(cause instanceof GitHubRateLimitError ? `${uncertain} ${cause.message}` : uncertain, { cause })
  })
  if (current?.headRefOid !== pull.data.headRefOid) throw new Error(uncertain)
  if (current.entry.queued) return {}
  if (!parsed.success) throw new Error(uncertain)
  throw new Error(await notQueuedWords(cwd, number, target, undefined, runner))
}

const DEQUEUE_MUTATION = "mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { id } } }"

/**
 * Takes an open pull request out of its base's merge queue. What it comes back with is read after asking, since GitHub
 * refuses once it's merging the group: `out`, still `queued`, `merged` meanwhile, or `unknown` when it can't be read.
 */
export async function unqueuePull(cwd: string, repository: string, number: number, env?: Readonly<Record<string, string>>, runner: GitHubRunner = (at, args) => gh(at, args, env)): Promise<"out" | "queued" | "merged" | "unknown"> {
  const read = async () => {
    const value: JsonValue = JSON.parse(await runner(cwd, ["pr", "view", String(number), "--repo", repository, "--json", "id,state"]))
    return isJsonObject(value) ? { id: stringValue(value.id), state: stringValue(value.state) } : {}
  }
  try {
    const { id, state } = await read()
    if (state === "MERGED") return "merged"
    if (id) await runner(cwd, ["api", "graphql", "-f", `id=${id}`, "-f", `query=${DEQUEUE_MUTATION}`]).catch((cause) => { hostWarn("pull-requests", "GitHub kept a pull request in its merge queue", { pull: `${repository}#${number}`, why: ghFailure(cause).message }) })
    forgetGitHubReads()
    if ((await read()).state === "MERGED") return "merged"
    const entry = await readQueueEntry(cwd, repository, number, runner)
    return entry ? entry.entry.queued ? "queued" : "out" : "unknown"
  } catch {
    return "unknown"
  }
}

/** Read the current blockers after a refusal. A refusal alone gives no reason to change the branch. */
async function notQueuedWords(cwd: string, number: number, target: { repository: string; base: string }, said: string | undefined, runner: GitHubRunner): Promise<string> {
  let reasons: string[] = []
  let running = false
  try {
    const value: JsonValue = JSON.parse(await runner(cwd, ["pr", "view", String(number), "--json", "mergeable,reviewDecision,statusCheckRollup"]))
    const facts = isJsonObject(value) ? value : {}
    const checks = rollupChecks(facts.statusCheckRollup)
    running = checks.some(check => check.state === "running")
    const required = await new RequiredChecks(runner).read(cwd, target.repository, target.base)
    reasons = await mergeBlockers(cwd, target.repository, number, {
      base: target.base,
      ...(stringValue(facts.mergeable) && { mergeable: stringValue(facts.mergeable) }),
      ...(stringValue(facts.reviewDecision) && { reviewDecision: stringValue(facts.reviewDecision) }),
      checks,
      ...(required && { required }),
    }, runner)
  } catch (cause) {
    if (cause instanceof GitHubRateLimitError) throw cause
  }
  const why = reasons.length ? reasons.join("; ") : said ? `GitHub said: ${said}` : "GitHub didn't say why"
  const next = running
    ? afterChecksPending(`${target.repository}#${number}`)
    : `Use pull_request_status with number ${number} in ${target.repository}. Only request a merge after ${reasons.length ? "the blockers clear" : "the head, checks, reviews or merge eligibility change"}.`
  return `#${number} isn't in ${target.base}'s merge queue: ${why}. ${next}`
}

/** The ways the repository lets a pull request merge, in the order Mako offers them. */
export async function mergeMethods(cwd: string): Promise<MergeMethod[] | null> {
  return ghJson(cwd, ["repo", "view", "--json", "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"], (value) => {
    if (!isJsonObject(value)) return null
    const allowed = { squash: value.squashMergeAllowed, merge: value.mergeCommitAllowed, rebase: value.rebaseMergeAllowed }
    return MERGE_METHODS.filter((method) => allowed[method] !== false)
  })
}

/** A GitHub Actions run that failed on a commit. */
interface FailedRun {
  id: number
  workflow: string
  url: string
}

/** The GitHub Actions runs on the branch whose head is `commit` and that failed, newest first. */
export async function failedRuns(cwd: string, branch: string, commit: string, options: { reportFailures?: boolean } = {}): Promise<FailedRun[]> {
  const runs = await ghJson(cwd, ["run", "list", "--branch", branch, "--limit", "30", "--json", "databaseId,headSha,conclusion,workflowName,url"], (value) => {
    if (!Array.isArray(value)) return null
    const runs = value.filter(isJsonObject).filter((entry) => stringValue(entry.headSha) === commit)
    // A run cancelled because another of its workflow ran this commit again failed nothing: its checks say so too
    // (`withoutSuperseded`). gh lists runs newest first, so of cancelled runs alone the first is the latest.
    const replaced = (entry: JsonObject, index: number) =>
      stringValue(entry.conclusion) === "cancelled" &&
      runs.some((other, at) => other !== entry && stringValue(other.workflowName) === stringValue(entry.workflowName) && (stringValue(other.conclusion) !== "cancelled" || at < index))
    const failed: FailedRun[] = []
    runs.forEach((entry, index) => {
      const conclusion = stringValue(entry.conclusion)
      const id = numberValue(entry.databaseId)
      if (id === undefined || !conclusion || !["failure", "timed_out", "cancelled", "startup_failure"].includes(conclusion) || replaced(entry, index)) return
      failed.push({ id, workflow: stringValue(entry.workflowName) ?? "workflow", url: stringValue(entry.url) ?? "" })
    })
    return failed
  }, options)
  return runs ?? []
}

/** What a failed run's failed steps printed, as `job  step  line`; the last `lines` only. */
export async function failedRunLog(cwd: string, id: number, lines: number): Promise<string> {
  return logTail(await gh(cwd, ["run", "view", String(id), "--log-failed"]).catch((cause) => { throw ghFailure(cause) }), lines)
}

/** What one job printed, as `job  step  line`: its failed steps, or all of it when none failed; the last `lines` only. */
export async function jobLog(cwd: string, job: number, lines: number): Promise<string> {
  const read = (which: "--log-failed" | "--log") => gh(cwd, ["run", "view", "--job", String(job), which]).catch((cause) => { throw ghFailure(cause) })
  const failed = await read("--log-failed")
  return logTail(failed.trim() ? failed : await read("--log"), lines)
}

function logTail(log: string, lines: number): string {
  // Each line is "job\tstep\ttimestamp text"; the timestamp says nothing a reader needs.
  const rows = log.split("\n").filter(Boolean).map((line) => line.replace(/\t\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, "\t"))
  return rows.slice(-lines).join("\n")
}

/** A review comment thread nobody resolved, on code the branch still has. */
export interface ReviewThread {
  path: string
  line: number | null
  comments: { author: string; body: string }[]
}

const REVIEW_THREADS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 50) {
        nodes { isResolved isOutdated path line comments(first: 5) { nodes { author { login } body } } }
      }
    }
  }
}`

export async function openReviewThreads(cwd: string, repo: string, number: number): Promise<ReviewThread[] | null> {
  const [owner, name] = repo.split("/")
  if (!owner || !name) return null
  return ghJson(cwd, ["api", "graphql", "-f", `query=${REVIEW_THREADS}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`], (value) => {
    const pull = objectValue(objectValue(objectValue(isJsonObject(value) ? value.data : undefined)?.repository)?.pullRequest)
    const nodes = objectValue(pull?.reviewThreads)?.nodes
    if (!Array.isArray(nodes)) return null
    const threads: ReviewThread[] = []
    for (const node of nodes) {
      if (!isJsonObject(node) || node.isResolved === true || node.isOutdated === true) continue
      const comments = objectValue(node.comments)?.nodes
      threads.push({
        path: stringValue(node.path) ?? "",
        line: numberValue(node.line) ?? null,
        comments: (Array.isArray(comments) ? comments : []).filter(isJsonObject).map((comment) => ({
          author: stringValue(objectValue(comment.author)?.login) ?? "someone",
          body: stringValue(comment.body) ?? "",
        })),
      })
    }
    return threads
  })
}

/**
 * A project's avatar, as a data URL: its GitHub owner's public picture, by the
 * owner's name alone (`https://github.com/<owner>.png`), kept per owner.
 *
 * Fetched here and cached to disk rather than pointed at from an `<img>` in
 * the renderer. Two reasons: it works offline after the first look, and the
 * window makes no network request of its own — everything Mako sends to
 * GitHub goes through one file, which is the only way that claim stays
 * checkable.
 *
 * Failure is silent and returns nothing. A missing logo is a monogram; it
 * is not worth a toast, a retry, or a line in a crash report.
 */
export async function repoAvatar(repository: string, dir: string): Promise<string | undefined> {
  // Only the owner leaves the Mac, as GitHub's public avatar address names it: no token, no repository.
  const owner = repository.split("/")[0] ?? ""
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(owner)) return undefined

  const file = join(dir, `${owner}.png`)
  try {
    return `data:image/png;base64,${(await readFile(file)).toString("base64")}`
  } catch {
    // Not cached yet.
  }

  try {
    const response = await hostFetch(`https://github.com/${owner}.png?size=64`)
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return undefined
    const bytes = Buffer.from(await response.arrayBuffer())
    // A logo is a few kilobytes; anything much larger is not one.
    if (bytes.length > 512_000) return undefined
    await mkdir(dir, { recursive: true })
    await writeFile(file, bytes)
    return `data:image/png;base64,${bytes.toString("base64")}`
  } catch {
    return undefined
  }
}

/**
 * The signed-in user's avatar, as a data URL — the identity mark for the
 * titlebar. Same discipline as the repo avatar: fetched here, cached to
 * disk, silent on failure (a missing avatar is a monogram, not a toast),
 * and every request Mako makes to GitHub stays in this one file.
 */
export async function userAvatar(cwd: string, dir: string): Promise<string | undefined> {
  try {
    const login = await ghJson(cwd, ["api", "user"], value => isJsonObject(value) ? stringValue(value.login) ?? null : null)
    if (!login) return undefined
    const file = join(dir, `user-${login.replace(/[^\w.-]/g, "-")}.png`)
    try {
      return `data:image/png;base64,${(await readFile(file)).toString("base64")}`
    } catch {
      // Not cached yet.
    }
    const url = await ghJson(cwd, ["api", "user"], value => isJsonObject(value) ? stringValue(value.avatar_url) ?? null : null)
    if (!url) return undefined
    if (!url.startsWith("https://")) return undefined
    const response = await hostFetch(`${url}${url.includes("?") ? "&" : "?"}s=128`)
    if (!response.ok) return undefined
    const bytes = Buffer.from(await response.arrayBuffer())
    // An avatar is a few kilobytes; anything much larger is not one.
    if (bytes.length > 512_000) return undefined
    await mkdir(dir, { recursive: true })
    await writeFile(file, bytes)
    return `data:image/png;base64,${bytes.toString("base64")}`
  } catch {
    return undefined
  }
}

/** Re-run a run's failed jobs. `gh run rerun` needs the run named when no terminal can ask which. */
export async function rerunFailedJobs(cwd: string, id: number): Promise<void> {
  await gh(cwd, ["run", "rerun", String(id), "--failed"]).catch((cause) => { throw ghFailure(cause) })
}


/** No bypass, including on accounts allowed to ignore protection. Unknown rules never count as permission. */
export async function writableMain(cwd: string, repo: string, runner: GitHubRunner = gh): Promise<string | undefined> {
  const path = `repos/${repo}`
  const permissions = z.object({ permissions: z.object({ push: z.literal(true) }) }).safeParse(JSON.parse(await runner(cwd, ["api", path])))
  if (!permissions.success) return undefined
  const branch = z.object({ protected: z.literal(false), commit: z.object({ sha: HeadSchema }) }).safeParse(JSON.parse(await runner(cwd, ["api", `${path}/branches/main`])))
  if (!branch.success) return undefined
  const rules = z.array(z.unknown()).parse(JSON.parse(await runner(cwd, ["api", `${path}/rules/branches/main`])))
  return rules.length ? undefined : branch.data.commit.sha
}

/** GitHub marks a PR ready by number. Check its revision on both sides of that write. */
export async function readyDraft(cwd: string, repository: string, number: number, head: string, authorized: () => boolean): Promise<boolean> {
  forgetGitHubReads()
  const before = await pullSnapshot(cwd, number)
  if (before?.headRefOid !== head || before.pull.state !== "open" || !before.pull.draft || !authorized()) return false
  await gh(cwd, ["pr", "ready", String(number), "--repo", repository])
  forgetGitHubReads()
  const after = await pullSnapshot(cwd, number)
  if (after?.headRefOid !== head || after.pull.state !== "open" || after.pull.draft) throw new Error("Verify readiness and the head on GitHub.")
  return true
}

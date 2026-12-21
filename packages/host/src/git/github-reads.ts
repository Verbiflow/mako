import { z } from "zod"
import { createHash } from "node:crypto"
import { GITHUB_REPOSITORY_LOOKUP_FAILED, GITHUB_SIGN_IN_LOCKED, githubRateLimitWords } from "../contracts/git-actions.js"

/** A cheap repository list; checks belong to individual PRs whose heads a caller is actually using. */
const LIST_FIELDS = "number,title,url,headRefName,headRefOid,state,isDraft,author,updatedAt,isCrossRepository"
// Explicit API calls expose rate-limit headers that `gh pr list/view` hide.
const PULL_SELECTION = `id number title body state isDraft url headRefName headRefOid baseRefName additions deletions changedFiles mergeable mergeStateStatus reviewDecision createdAt updatedAt isCrossRepository author { login }
 latestReviews(first:100) { pageInfo { hasNextPage } nodes { author { login } state submittedAt } }
 commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:100) { pageInfo { hasNextPage } nodes {
  __typename ... on StatusContext { context state targetUrl }
  ... on CheckRun { name status conclusion detailsUrl startedAt completedAt checkSuite { workflowRun { workflow { name } } } }
 } } } } } }`
const PULL_LIST_QUERY = `query($owner:String!,$name:String!) { repository(owner:$owner,name:$name) { pullRequests(first:60,states:[OPEN,CLOSED,MERGED],orderBy:{field:CREATED_AT,direction:DESC}) { nodes { number title url headRefName headRefOid state isDraft updatedAt isCrossRepository author { login } } } } }`
const PULL_QUERY = `query($owner:String!,$name:String!,$number:Int!) { repository(owner:$owner,name:$name) { pullRequest(number:$number) { ${PULL_SELECTION} } } }`
const CHECK_QUERY = `query($owner:String!,$name:String!,$number:Int!) { repository(owner:$owner,name:$name) { pullRequest(number:$number) { number title url isDraft headRefName state headRefOid
 commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:100) { pageInfo { hasNextPage } nodes {
 __typename ... on StatusContext { context state targetUrl }
 ... on CheckRun { name status conclusion detailsUrl startedAt completedAt checkSuite { workflowRun { workflow { name } } } }
 } } } } } } } } }`
const GraphPull = z.lazy(() => z.looseObject({
  number: z.number(), headRefName: z.string(), state: z.string(),
  latestReviews: z.object({ pageInfo: z.object({ hasNextPage: z.literal(false) }), nodes: z.array(z.unknown()) }).nullable().optional(),
  commits: z.object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ contexts: z.object({ pageInfo: z.object({ hasNextPage: z.literal(false) }), nodes: z.array(z.looseObject({
    checkSuite: z.object({ workflowRun: z.object({ workflow: z.object({ name: z.string() }).nullable() }).nullable() }).nullable().optional(),
  })) }) }).nullable() }) })) }).optional(),
}))
function graphPull(output: string): string {
  const response = z.object({ errors: z.never().optional(), data: z.object({ repository: z.object({ pullRequest: GraphPull }) }) }).parse(JSON.parse(output))
  const pull = response.data.repository.pullRequest
  return JSON.stringify({
    ...pull,
    latestReviews: pull.latestReviews?.nodes ?? [],
    statusCheckRollup: (pull.commits?.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []).map(check => ({ ...check, workflowName: check.checkSuite?.workflowRun?.workflow?.name })),
  })
}
const RepositoryIdentity = z.lazy(() => z.object({ nameWithOwner: z.string().regex(/^[^/]+\/[^/]+$/), url: z.string().url() }))
type RepositoryIdentity = z.infer<typeof RepositoryIdentity>
const REPO_FIELDS = "url,nameWithOwner,defaultBranchRef,squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"
const FRESH_MS = 60_000
/**
 * Who a checkout's repository is on GitHub and how it merges. It changes when the person renames the repository or
 * changes its settings on GitHub, never as work happens, and a summaries' pass asks it of every checkout: kept five
 * minutes, 54 checkouts were a request every six seconds at rest.
 */
const REPOSITORY_FRESH_MS = 30 * 60_000
/** A pull request's checks once every one of them ended: only a re-run or a late workflow changes them at that head. */
const ENDED_CHECKS_FRESH_MS = 15 * 60_000
/**
 * A checkout `gh` refused before asking GitHub (no remote on a GitHub host). Only the person adding a remote changes
 * that; asked again each minute, every such checkout started a `gh` a minute while a window was open.
 */
const REFUSED_HERE_MS = 10 * 60_000
const REFUSED_HERE = /no git remotes found|none of the git remotes.*known GitHub host/i
const CommandOutput = z.lazy(() => z.object({ stdout: z.string() }))
const CommandFailure = z.lazy(() => z.object({ stderr: z.string() }))
const EndedChecks = z.lazy(() => z.object({ data: z.object({ repository: z.object({ pullRequest: z.object({ commits: z.object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ contexts: z.object({
  nodes: z.array(z.looseObject({ status: z.string().nullish(), state: z.string().nullish() })),
}) }).nullable() }) })) }) }) }) }) }))

/** A checks reading whose every check ended stands `ENDED_CHECKS_FRESH_MS`; one with none, or one still going, a minute. */
function checksHeld(output: string): number | undefined {
  let value: unknown
  try { value = JSON.parse(output) } catch { return undefined }
  const parsed = EndedChecks.safeParse(value)
  const checks = parsed.success ? parsed.data.data.repository.pullRequest.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [] : []
  const ended = (check: { status?: string | null; state?: string | null }) => check.status !== undefined && check.status !== null
    ? check.status === "COMPLETED"
    : ["SUCCESS", "FAILURE", "ERROR"].includes(check.state ?? "")
  return checks.length > 0 && checks.every(ended) ? ENDED_CHECKS_FRESH_MS : undefined
}
const MAX_READS = 512
/**
 * What the conditional reads' kept answers (`validators`) hold together, in characters: past it the least recently
 * answered go, and their next read is sent whole. Held by count alone, the person's host kept 110 commits' check runs
 * at about 250 KB each, 27 MB of answers to heads nobody would ask about again (2026-12-06).
 */
export const VALIDATOR_CHARS = 8 * 1024 * 1024

type Runner = (cwd: string, args: string[], env: Readonly<Record<string, string>> | undefined, now: () => number) => Promise<string>
interface Entry { until: number; value: Promise<string>; repository?: true; repositoryFailed?: true; limited?: true }
interface Deps {
  run: Runner
  common(cwd: string): Promise<string>
  branch(cwd: string): Promise<string>
  /** Whether the folder is there: a read that names its repository by the folder's remote isn't sent for one that's gone. */
  exists?(cwd: string): Promise<boolean>
  now(): number
  /** Fixed labels and counters only: never arguments, query text, output, authentication or repository names. */
  trace?(event: "request" | "cached" | "limited" | "lifted" | "anonymous" | "unchanged", kind: string, detail?: Readonly<Record<string, string | number>>): void
}

/**
 * The rate-limit pool a `gh` call spends, as GitHub names it in `x-ratelimit-resource`: REST spends `core` (`search`
 * and `code_search` for its searches), and every `gh pr`, `gh issue` and `gh repo` command is GraphQL. Undefined for
 * `api rate_limit`, which spends nothing. GitHub keeps each pool apart, so a spent one stops only the calls that spend it.
 */
export function githubResource(args: readonly string[]): string | undefined {
  if (args[0] === "api") {
    // The endpoint, not a flag's value (`-H "Accept: …"`, `-X GET`).
    const path = args.slice(1).find(arg => /^\/?[a-z_]+(\/|$)/.test(arg))?.replace(/^\//, "") ?? ""
    if (path === "rate_limit") return undefined
    if (path === "graphql") return "graphql"
    if (path.startsWith("search/code")) return "code_search"
    return path.startsWith("search/") ? "search" : "core"
  }
  // `repo view --json` is read over REST (`repositoryArgs` in github.ts); runs, workflows and releases are REST too.
  if (args[0] === "repo" && args[1] === "view" && args.includes("--json")) return "core"
  return ["run", "workflow", "release", "cache", "secret", "variable", "gist", "ssh-key", "gpg-key"].includes(args[0] ?? "") ? "core" : "graphql"
}

/** How often a block GitHub can be asked about is checked against `GET /rate_limit`, which costs nothing of the limit. */
export const LIMIT_CHECK_EVERY_MS = 60_000
/** The longest a secondary limit with no `Retry-After` waits after GitHub refused it again and again. */
const SECONDARY_MOST_MS = 16 * 60_000
const RateLimits = z.lazy(() => z.object({ resources: z.record(z.string(), z.object({ remaining: z.number(), reset: z.number() })) }))
interface Block { until: number; secondary: boolean; checkedAt: number; strikes: number }

/**
 * A transport refusal carries the original deadline through cached reads and tool preflights. `resource` is the pool
 * GitHub said was spent. `secondary`: a limit `GET /rate_limit` can't see (a secondary limit, or any answer with
 * `Retry-After`), so it lasts as long as GitHub said.
 */
export class GitHubRateLimitError extends Error {
  readonly retryAt: number
  readonly resource: string
  readonly secondary: boolean
  constructor(retryAt: number, resource = "core", secondary = false) {
    super(githubRateLimitWords(retryAt))
    this.name = "GitHubRateLimitError"
    this.retryAt = retryAt
    this.resource = resource
    this.secondary = secondary
  }
}

/** A repository's brief outage cooldown survives refresh/preflight invalidation, without blocking other repositories. */
export class GitHubRepositoryLookupError extends Error {
  readonly retryAt: number
  constructor(retryAt: number) {
    super(GITHUB_REPOSITORY_LOOKUP_FAILED)
    this.name = "GitHubRepositoryLookupError"
    this.retryAt = retryAt
  }
}

/**
 * `gh` has a sign-in but sent GitHub no token: it couldn't read it from the login Keychain, which is locked. A lookup
 * to try again, never "Sign in", which an agent relayed to the person while their sign-in was fine (2026-12-11).
 */
export class GitHubSignInLocked extends GitHubRepositoryLookupError {
  constructor(retryAt: number) {
    super(retryAt)
    this.name = "GitHubSignInLocked"
    this.message = GITHUB_SIGN_IN_LOCKED
  }
}

/**
 * The folder a read would find its repository from is gone (a Thread's worktree whose checkout was deleted): nothing
 * is asked of `gh`, which could only fail. A summaries' pass asked it every minute of each such checkout.
 */
export class GitHubFolderGone extends Error {
  constructor() {
    super("This folder is gone, so it has no GitHub repository to read")
    this.name = "GitHubFolderGone"
  }
}

/** `gh` isn't installed here. */
export class GitHubCliMissing extends Error {
  constructor() {
    super("The GitHub CLI was not found")
    this.name = "GitHubCliMissing"
  }
}

/**
 * What GitHub answers a request that reached it with no token, as `gh` sends when its token can't be read (a locked
 * macOS Keychain): GraphQL says 403 with `x-ratelimit-limit: 0` and a reset an hour out, REST limits the address, and
 * a REST call that needs a login says 401 "Requires authentication" (a token GitHub refused says "Bad credentials").
 * A `gh` with no sign-in at all never asks: it exits 4.
 * Neither is this login's limit. Read as one, a locked Keychain at 08:05 held every pull request for an hour
 * (2026-12-11) while the login had 4,998 of 5,000 left.
 */
/** What a failed `gh` left: its standard error, and with `--include`, GitHub's response on standard output. */
const GhFailure = z.lazy(() => z.object({ stderr: z.string().optional(), stdout: z.string().optional() }))
const ANONYMOUS = /Authenticated requests get a higher rate limit|rate limit exceeded for [\d.:a-f]+[.\s]|Requires authentication/i

/** Whether a failure is GitHub answering a request that carried no token. */
export function githubAnonymous(cause: unknown): boolean {
  const failure = GhFailure.safeParse(cause)
  if (!failure.success) return false
  const response = ghAnswer(failure.data.stdout ?? "")
  return response.headers.get("x-ratelimit-limit") === "0" || ANONYMOUS.test(`${failure.data.stderr ?? ""}\n${response.body}`)
}

/**
 * Normalise only rate-limit facts; arbitrary gh output is never a user-facing error. The deadline is GitHub's own:
 * `Retry-After` when it sends one, the spent pool's `x-ratelimit-reset` for a primary limit, and only when it says
 * neither, `fallbackMs` (a minute, longer for a secondary limit GitHub keeps refusing, as its documentation asks).
 * `resource`: the pool the request spends, for an answer that doesn't name it.
 */
export function githubRateLimit(cause: unknown, now: number, resource = "core", fallbackMs = 60_000): GitHubRateLimitError | undefined {
  if (cause instanceof GitHubRateLimitError) return cause
  const failure = GhFailure.safeParse(cause)
  const stderr = failure.success ? failure.data.stderr ?? "" : ""
  const response = ghAnswer(failure.success ? failure.data.stdout ?? "" : "")
  const { headers } = response
  if (githubAnonymous(cause)) return undefined
  const said = `${stderr}\n${response.body}`
  const retryAfter = headers.get("retry-after")
  const secondary = /secondary rate|abuse detection/i.test(said) || response.status === 429 || /HTTP 429/.test(stderr)
  const spent = headers.get("x-ratelimit-remaining") === "0"
  if (!secondary && !spent && retryAfter === undefined && !/rate limit/i.test(stderr)) return undefined
  const pool = headers.get("x-ratelimit-resource") ?? resource
  const retry = retryAfter === undefined ? NaN : /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now
  if (Number.isFinite(retry)) return new GitHubRateLimitError(now + Math.max(retry, 1000), pool, true)
  const reset = Number(headers.get("x-ratelimit-reset")) * 1000
  if (spent && !secondary && Number.isFinite(reset) && reset > 0) return new GitHubRateLimitError(Math.max(reset, now + 1000), pool, false)
  return new GitHubRateLimitError(now + fallbackMs, pool, secondary)
}

/** The login's transport is serial even across repositories; a limit stops admission, including queued work. */
export class GitHubReads {
  private readonly entries = new Map<string, Entry>()
  private readonly scopes = new Map<string, Promise<string>>()
  private readonly repositories = new Map<string, Set<string>>()
  /**
   * The last answer of each conditional REST read, by key, kept when its reading is forgotten: a read after a write
   * still sends `If-None-Match`, and an unchanged answer (304) costs nothing of the login's limit.
   */
  private readonly validators = new Map<string, { etag: string; body: string }>()
  private validatorChars = 0
  private tail: Promise<unknown> = Promise.resolve()
  /**
   * What GitHub refused, by login and pool (`authOf:resource`): a spent `graphql` holds GraphQL calls and nothing
   * else. Kept past its deadline until a call of that pool goes through, to count a secondary limit's repeats.
   */
  private readonly blocks = new Map<string, Block>()

  private readonly deps: Deps

  constructor(deps: Deps) { this.deps = deps }

  async run(cwd: string, args: string[], env?: Readonly<Record<string, string>>, expectedHead?: string): Promise<string> {
    const auth = authOf(env)
    const explicit = args.indexOf("--repo")
    const common = await this.scope(cwd)
    const scope = explicit >= 0 ? args[explicit + 1]! : common
    const byFolder = explicit < 0 && (args[0] === "pr" || (args[0] === "repo" && args[1] === "view" && (args[2] === undefined || args[2].startsWith("--"))) || (args[0] === "api" && args.some(arg => arg.includes("{owner}"))))
    if (byFolder && this.deps.exists && !(await this.deps.exists(cwd))) throw new GitHubFolderGone()
    const prefix = `${auth}:${scope}:`
    const fields = args.indexOf("--json")
    if (args[0] === "pr" && ["view", "list"].includes(args[1]!) && fields >= 0 && !args.includes("--search")) {
      // One repository snapshot feeds all the usual lists and views. A PR outside the bounded list gets its own read.
      const repository = RepositoryIdentity.parse(JSON.parse(await this.read(`${prefix}repo`, cwd, ["repo", "view", ...(explicit >= 0 ? [scope] : []), "--json", REPO_FIELDS], env, REPOSITORY_FRESH_MS)))
      const repo = repository.nameWithOwner.toLowerCase()
      const hostname = new URL(repository.url).hostname
      if (!repo) throw new Error("GitHub did not name this repository")
      const [owner, name] = repo.split("/")
      if (explicit < 0) this.rememberRepository(common, auth, repository)
      const list = await this.read(`${auth}:${hostname}/${repo}:pulls`, cwd, ["api", "graphql", "--hostname", hostname, "-f", `query=${PULL_LIST_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`], env, 5 * FRESH_MS)
      const response = z.object({ errors: z.never().optional(), data: z.object({ repository: z.object({ pullRequests: z.object({ nodes: z.array(z.looseObject({ number: z.number(), headRefName: z.string(), state: z.string(), isCrossRepository: z.boolean().optional() })) }) }) }) }).parse(JSON.parse(list))
      const pulls = response.data.repository.pullRequests.nodes
      if (args[1] === "list") {
        const stateAt = args.indexOf("--state"), limitAt = args.indexOf("--limit")
        const state = stateAt < 0 ? "open" : args[stateAt + 1]
        const limit = limitAt < 0 ? 30 : Number(args[limitAt + 1])
        const matching = pulls.filter(pull => state === "all" || pull.state.toLowerCase() === state)
        const cheap = args[fields + 1]!.split(",").every(field => LIST_FIELDS.split(",").includes(field))
        if (cheap && limit <= 60 && (state === "all" || pulls.length < 60 || matching.length >= limit)) return JSON.stringify(matching.slice(0, limit))
      } else {
        const selected = args[2]?.startsWith("--") ? await this.deps.branch(cwd) : args[2]!
        const candidates = pulls.filter(pull => pull.headRefName === selected && pull.state === "OPEN" && !pull.isCrossRepository)
        const number = /^\d+$/.test(selected) ? Number(selected) : candidates.length === 1 ? candidates[0]!.number : undefined
        if (number !== undefined) {
          const checksOnly = args[fields + 1]!.split(",").every(field => ["number", "title", "url", "isDraft", "headRefName", "headRefOid", "state", "statusCheckRollup"].includes(field))
          const key = `${auth}:${hostname}/${repo}:pull:${number}`
          const full = this.entries.get(key)
          if (checksOnly && full && full.until > this.deps.now()) {
            const value = graphPull(await full.value)
            const head = z.object({ headRefOid: z.string() }).safeParse(JSON.parse(value))
            if (!expectedHead || head.success && head.data.headRefOid === expectedHead) return value
          }
          return graphPull(await this.read(`${key}${checksOnly ? `:checks:${expectedHead ?? "remote"}` : ""}`, cwd, ["api", "graphql", "--hostname", hostname, "-f", `query=${checksOnly ? CHECK_QUERY : PULL_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`], env, FRESH_MS, checksOnly ? checksHeld : undefined))
        }
        // Ambiguous fork/branch selection keeps gh's own upstream resolution, never a same-name guess.
        return this.read(`${auth}:${hostname}/${repo}:branch:${selected}`, cwd, args, env)
      }
    }
    const graphRead = args[0] === "api" && args[1] === "graphql" && args.some(arg => /^query=\s*query[\s({]/.test(arg))
    const read = graphRead || (args[0] === "repo" && args[1] === "view") || (args[0] === "pr" && args[1] === "list") || (args[0] === "run" && ["view", "list"].includes(args[1]!)) || args[0] === "api" && !args.includes("--method") && !args.includes("-X") && !args.includes("-f") && !args.includes("-F")
    if (args[0] === "repo" && args[1] === "view" && args[2] === "--json") return this.read(`${prefix}repo`, cwd, ["repo", "view", "--json", REPO_FIELDS], env, REPOSITORY_FRESH_MS).then(output => {
      this.rememberRepository(common, auth, RepositoryIdentity.parse(JSON.parse(output)))
      return output
    })
    if (read) return this.read(`${args[0] === "api" && !args[1]?.includes("{") ? `${auth}:api:` : prefix}${JSON.stringify(args)}`, cwd, args, env)
    // No mutation is cached, joined or retried. A write might have succeeded despite a lost response, so forget reads even then.
    try { return await this.send(cwd, args, env) }
    finally { this.forget() }
  }

  /**
   * Until when GitHub holds any of `resources` for this login (`env` as a call would pass it), or undefined when it
   * holds none. Reads no more than what was last heard; a call of the pool checks GitHub again.
   */
  limitedUntil(resources: readonly string[] = ["core", "graphql"], env?: Readonly<Record<string, string>>): number | undefined {
    const auth = authOf(env), now = this.deps.now()
    let until: number | undefined
    for (const resource of resources) {
      const block = this.blocks.get(`${auth}:${resource}`)
      if (block && block.until > now) until = Math.max(until ?? 0, block.until)
    }
    return until
  }

  /** Explicit writes re-read successful preflights and invalidate the pushed head; outage backoff is never reset. */
  forget(): void {
    for (const [key, entry] of this.entries) if (!this.keepRepositoryRead(entry)) this.entries.delete(key)
  }

  /**
   * A repository's record outlives `forget`: one being read, one that answered (who the repository is on GitHub and
   * how it merges doesn't change when a ref moves or a pull request is written), and a failed lookup's cooldown.
   * Forgotten with the rest, it was asked for again after every push, fetch and mutation: 1.15 requests a minute
   * where its five minutes would allow 0.4.
   */
  private keepRepositoryRead(entry: Entry): boolean {
    return entry.repository === true && (entry.until === Infinity || entry.until > this.deps.now())
  }

  private rememberRepository(common: string, auth: string, repository: RepositoryIdentity): void {
    let identities = this.repositories.get(common)
    if (!identities) {
      if (this.repositories.size >= MAX_READS) { this.repositories.clear(); this.forget() }
      this.repositories.set(common, identities = new Set())
    }
    identities.add(`${auth}:${new URL(repository.url).hostname}/${repository.nameWithOwner.toLowerCase()}:`)
  }

  /** A local ref event forgets this repository across all aliases, never another repo or the login's cooldown. */
  async forgetRepository(cwd: string): Promise<void> {
    const common = await this.scope(cwd)
    const identities = this.repositories.get(common)
    if (!identities) return
    const prefixes = [...identities]
    for (const [key, entry] of this.entries) if (prefixes.some(prefix => key.startsWith(prefix)) && !this.keepRepositoryRead(entry)) this.entries.delete(key)
  }

  private scope(cwd: string): Promise<string> {
    let found = this.scopes.get(cwd)
    if (!found) {
      found = this.deps.common(cwd).catch(() => cwd)
      if (this.scopes.size >= MAX_READS) this.scopes.clear()
      this.scopes.set(cwd, found)
    }
    return found
  }

  /** `held`: how long this answer stands instead of `freshMs`, decided by what it says; undefined keeps `freshMs`. */
  private read(key: string, cwd: string, args: string[], env?: Readonly<Record<string, string>>, freshMs = FRESH_MS, held?: (output: string) => number | undefined): Promise<string> {
    const prior = this.entries.get(key)
    if (prior && prior.until > this.deps.now()) {
      this.deps.trace?.("cached", args[0]!)
      return prior.value
    }
    // An answer past its time is asked for again, by its kept ETag (`validators`) where it has one: left here, it held
    // its whole body until the next write forgot it.
    for (const [old, value] of this.entries) if (value.until <= this.deps.now() && !this.keepRepositoryRead(value)) this.entries.delete(old)
    if (this.entries.size >= MAX_READS && !this.entries.has(key)) {
      for (const [old, value] of this.entries) if (value.until !== Infinity && !this.keepRepositoryRead(value)) this.entries.delete(old)
      if (this.entries.size >= MAX_READS) throw new Error("GitHub has too many readings waiting. Try again later.")
    }
    const entry: Entry = { until: Infinity, value: Promise.resolve(""), ...(args[0] === "repo" && args[1] === "view" && { repository: true }) }
    // Only plain REST GETs: jq output cannot be reused as an HTTP body, and GraphQL has no ETag contract.
    const conditional = args[0] === "api" && args.length === 2 && args[1] !== "graphql"
    const include = args[0] === "api" && !args.includes("--include")
    const validator = conditional ? this.validators.get(key) : undefined
    entry.value = this.send(cwd, include ? [...args, "--include", ...(validator ? ["-H", `If-None-Match: ${validator.etag}`] : [])] : args, env).catch((cause: unknown) => {
      // `gh api` exits 1 on a 304, its response on standard output: that's the unchanged answer, not a failure.
      const failed = CommandOutput.safeParse(cause)
      if (validator && failed.success && ghAnswer(failed.data.stdout).status === 304) return failed.data.stdout
      throw cause
    }).then(output => {
      if (include) {
        const response = ghAnswer(output)
        if (response.status === 304) {
          if (validator === undefined) throw new Error("GitHub returned an unowned conditional response")
          // An unchanged answer costs nothing of the login's limit; said apart so a budget can be read from the log.
          this.deps.trace?.("unchanged", args[0]!)
          output = validator.body
        } else output = response.body
        const etag = response.status === 304 ? validator!.etag : response.headers.get("etag")
        if (conditional && etag !== undefined) this.keepValidator(key, etag, output)
      }
      entry.until = this.deps.now() + (held?.(output) ?? freshMs)
      return output
    }).catch(cause => {
      // Negative readings are shared for one minute too, a refusal that never left this Mac longer. Never serve old
      // checks after a failed refresh.
      const stderr = CommandFailure.safeParse(cause)
      entry.until = cause instanceof GitHubRepositoryLookupError ? cause.retryAt : this.deps.now() + (stderr.success && REFUSED_HERE.test(stderr.data.stderr) ? REFUSED_HERE_MS : FRESH_MS)
      if (cause instanceof GitHubRepositoryLookupError) entry.repositoryFailed = true
      // A refusal for a limit goes when the limit does: GitHub lifting it early is heard by the next call.
      if (cause instanceof GitHubRateLimitError) {
        entry.until = Math.min(entry.until, cause.retryAt)
        entry.limited = true
      }
      throw cause
    })
    this.entries.set(key, entry)
    return entry.value
  }

  /** Keeps `key`'s last answer as its newest, letting the least recently answered go past `MAX_READS` or `VALIDATOR_CHARS`. */
  private keepValidator(key: string, etag: string, body: string): void {
    const prior = this.validators.get(key)
    if (prior) {
      this.validators.delete(key)
      this.validatorChars -= prior.body.length
    }
    if (body.length > VALIDATOR_CHARS) return
    this.validators.set(key, { etag, body })
    this.validatorChars += body.length
    for (const [old, kept] of this.validators) {
      if (this.validators.size <= MAX_READS && this.validatorChars <= VALIDATOR_CHARS) break
      this.validators.delete(old)
      this.validatorChars -= kept.body.length
    }
  }

  private send(cwd: string, args: string[], env?: Readonly<Record<string, string>>): Promise<string> {
    const resource = githubResource(args)
    const auth = authOf(env)
    const request = this.tail.catch(() => {}).then(async () => {
      if (resource) await this.admit(`${auth}:${resource}`, resource, cwd, env)
      this.deps.trace?.("request", args[0]!)
      try {
        const output = await this.deps.run(cwd, args, env, () => this.deps.now())
        if (resource && (this.blocks.get(`${auth}:${resource}`)?.until ?? Infinity) <= this.deps.now()) this.blocks.delete(`${auth}:${resource}`)
        return output
      } catch (cause) {
        const strikes = resource ? this.blocks.get(`${auth}:${resource}`)?.strikes ?? 0 : 0
        const limited = githubRateLimit(cause, this.deps.now(), resource ?? "core", Math.min(60_000 * 2 ** strikes, SECONDARY_MOST_MS))
        if (limited && resource) {
          const key = `${auth}:${limited.resource}`
          const prior = this.blocks.get(key)
          this.blocks.set(key, { until: limited.retryAt, secondary: limited.secondary, checkedAt: this.deps.now(), strikes: limited.secondary ? (prior?.strikes ?? 0) + 1 : 0 })
          this.deps.trace?.("limited", args[0]!, { resource: limited.resource, why: limited.secondary ? "secondary" : "primary", forMs: limited.retryAt - this.deps.now() })
          throw limited
        }
        if (githubAnonymous(cause)) this.deps.trace?.("anonymous", args[0]!, { resource: resource ?? "none" })
        throw cause
      }
    })
    this.tail = request
    return request
  }

  /**
   * Lets a call of `resource` go, or refuses it with GitHub's deadline. A primary limit is checked against
   * `GET /rate_limit` (free) at most every `LIMIT_CHECK_EVERY_MS`, and only when a call wants the pool: GitHub's
   * window may have reset, or the block may have come from an answer that wasn't the login's, and either lifts it.
   * The check never moves the deadline past what GitHub says.
   */
  private async admit(key: string, resource: string, cwd: string, env?: Readonly<Record<string, string>>): Promise<void> {
    const block = this.blocks.get(key)
    if (!block || block.until <= this.deps.now()) return
    if (!block.secondary && this.deps.now() - block.checkedAt >= LIMIT_CHECK_EVERY_MS) {
      block.checkedAt = this.deps.now()
      const pool = await this.deps.run(cwd, ["api", "rate_limit"], env, () => this.deps.now())
        .then(output => RateLimits.parse(JSON.parse(output)).resources[resource], () => undefined)
      if (pool && pool.remaining > 0) {
        this.blocks.delete(key)
        for (const [old, entry] of this.entries) if (entry.limited) this.entries.delete(old)
        this.deps.trace?.("lifted", "api", { resource, earlyMs: block.until - this.deps.now() })
        return
      }
      if (pool && pool.reset * 1000 > this.deps.now()) block.until = Math.min(block.until, pool.reset * 1000)
    }
    if (block.until > this.deps.now()) throw new GitHubRateLimitError(block.until, resource, block.secondary)
  }
}

/** Which login a call is made as: an App's override never shares the person's readings or limits. Hashes stay in memory, never in logs. */
function authOf(env?: Readonly<Record<string, string>>): string {
  return createHash("sha256").update(JSON.stringify([process.env.GH_HOST, process.env.GH_REPO, process.env.GH_CONFIG_DIR, process.env.HOME, process.env.GH_TOKEN, process.env.GITHUB_TOKEN, process.env.GH_ENTERPRISE_TOKEN, process.env.GITHUB_ENTERPRISE_TOKEN, env])).digest("hex")
}

/** `gh api --include`'s answer: its HTTP status and headers, apart from the body every consumer parses. */
export interface GitHubAnswer {
  status: number
  headers: ReadonlyMap<string, string>
  body: string
}

/** `gh api --include`'s status line and headers, kept out of every consumer's JSON. */
export function ghAnswer(output: string): GitHubAnswer {
  const end = output.search(/\r?\n\r?\n/)
  const head = end >= 0 ? output.slice(0, end) : ""
  const headers = new Map<string, string>()
  for (const line of head.split(/\r?\n/).slice(1)) {
    const at = line.indexOf(":")
    if (at > 0) headers.set(line.slice(0, at).toLowerCase(), line.slice(at + 1).trim())
  }
  return { status: Number(/^HTTP\/\S+ (\d+)/.exec(head)?.[1] ?? 0), headers, body: end < 0 ? output : output.slice(end).replace(/^\r?\n\r?\n/, "") }
}

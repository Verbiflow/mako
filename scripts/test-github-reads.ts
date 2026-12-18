import assert from "node:assert/strict"
import { GitHubReads, GitHubRepositoryLookupError, VALIDATOR_CHARS } from "@mako/host/git/github-reads"

let now = 0
const calls: string[][] = []
let active = 0, peak = 0
let version = 1
let fail: Error | undefined
const pull = () => ({ number: 7, headRefName: "fix", state: "OPEN", headRefOid: String(version).repeat(40), statusCheckRollup: [], latestReviews: [] })
const reader = new GitHubReads({
  now: () => now,
  common: async () => "/shared/git",
  branch: async () => "fix",
  run: async (_cwd, args) => {
    calls.push(args)
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    if (fail) throw fail
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "fixture/project", url: "https://github.com/fixture/project" })
    if (args[1] === "graphql") return "HTTP/2.0 200 OK\n\n" + JSON.stringify({ data: { repository: args.some(arg => arg.startsWith("number=")) ? { pullRequest: { ...pull(), latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] } } } : { pullRequests: { nodes: [pull()] } } } })
    if (args[0] === "pr") return JSON.stringify(args[1] === "list" ? [pull()] : pull())
    return "{}"
  },
})
const list = ["pr", "list", "--state", "all", "--limit", "60", "--json", "number,state"]
const view = ["pr", "view", "7", "--repo", "fixture/project", "--json", "statusCheckRollup"]

// Outage refreshes and write preflights share the failed repository's original brief cooldown.
let outageNow = 0, outageCalls = 0, unavailable = true
const outage = new GitHubReads({ now: () => outageNow, common: async cwd => cwd.startsWith("/same/") ? "/same/git" : cwd, branch: async () => "fix", run: async (cwd, _args, _env, clock) => {
  outageCalls++
  assert.equal(clock(), outageNow, "the transport receives the reader's clock, not a separate wall clock")
  if (unavailable && cwd.startsWith("/same/")) throw new GitHubRepositoryLookupError(clock() + 60_000)
  return JSON.stringify({ nameWithOwner: "fixture/project", url: "https://github.com/fixture/project" })
} })
const repoArgs = ["repo", "view", "--json", "nameWithOwner"]
await assert.rejects(outage.run("/same/first", repoArgs), error => error instanceof GitHubRepositoryLookupError && error.retryAt === 60_000)
outage.forget()
await outage.forgetRepository("/same/second")
await assert.rejects(outage.run("/same/second", repoArgs), error => error instanceof GitHubRepositoryLookupError && error.retryAt === 60_000)
assert.equal(outageCalls, 1, "refresh, alias and write-preflight invalidation cannot immediately retry an outage")
await outage.run("/other", repoArgs)
assert.equal(outageCalls, 2, "another repository remains available")
outageNow = 59_999
await assert.rejects(outage.run("/same/first", repoArgs))
assert.equal(outageCalls, 2)
outageNow = 60_000; unavailable = false
assert.equal(JSON.parse(await outage.run("/same/second", repoArgs)).nameWithOwner, "fixture/project")
assert.equal(outageCalls, 3, "the next read after expiry can recover")
let started!: () => void, refuse!: (cause: Error) => void, pendingCalls = 0
const entered = new Promise<void>(resolve => { started = resolve })
const inFlight = new GitHubReads({ now: () => 0, common: async () => "/same/git", branch: async () => "fix", run: async () => {
  pendingCalls++
  started()
  return new Promise<string>((_resolve, reject) => { refuse = reject })
} })
const firstPending = inFlight.run("/same/first", repoArgs)
await entered
inFlight.forget()
const nextPending = inFlight.run("/same/second", repoArgs)
refuse(new GitHubRepositoryLookupError(60_000))
assert.ok((await Promise.allSettled([firstPending, nextPending])).every(result => result.status === "rejected"))
assert.equal(pendingCalls, 1, "a refresh during the first outage lookup joins it instead of queuing an immediate second attempt")
await Promise.all(Array.from({ length: 80 }, (_, i) => reader.run(`/checkout/${i}`, i % 2 ? view : list)))
assert.equal(calls.filter(args => args[1] === "graphql" && !args.some(arg => arg.startsWith("number="))).length, 1, "all consumers join the same repository snapshot")
assert.equal(peak, 1, "GitHub requests are serial across consumers and repositories")
const first = JSON.parse(await reader.run("/checkout/one", view))
assert.equal(first.headRefOid, "1".repeat(40))
now = 60_001; version = 2
assert.equal(JSON.parse(await reader.run("/checkout/two", view)).headRefOid, "2".repeat(40), "expiry reads a new head")
await reader.run("/checkout/two", ["pr", "edit", "7", "--title", "Fixture"])
const beforeRefresh = calls.length
await reader.run("/checkout/two", view)
assert.ok(calls.length > beforeRefresh, "writes invalidate readings")
// A search is distinct from the recent repository list; an old PR is looked up by number.
await reader.run("/checkout/two", ["pr", "view", "900", "--json", "state"])
assert.ok(calls.some(args => args.includes("number=900")))
const beforeAuth = calls.length
await reader.run("/checkout/two", view, { GH_TOKEN: "ephemeral-fixture-only" })
assert.ok(calls.length > beforeAuth, "App credentials cannot reuse a person's data")

// A queued request rechecks the shared deadline when it reaches transport, not when it was enqueued.
now += 60_001
fail = Object.assign(new Error("fixture"), { stderr: "HTTP 403: secondary rate limit", stdout: "HTTP/2.0 403 Forbidden\r\nRetry-After: 180\r\n\r\n{}" })
const beforeLimit = calls.length
await Promise.allSettled([reader.run("/one", ["api", "repos/fixture/one"]), reader.run("/two", ["api", "repos/fixture/two"])])
assert.equal(calls.length - beforeLimit, 1)
fail = undefined
now += 179_999
await assert.rejects(reader.run("/three", ["api", "repos/fixture/three"]), /rate limiting/)
assert.equal(calls.length - beforeLimit, 1, "no immediate retry or cross-repository escape")
now += 60_001
await reader.run("/four", ["api", "repos/fixture/four"])

// Conditional REST reads retain the exact body on 304 and do not expose headers as JSON.
let request = 0
const rest = new GitHubReads({ now: () => now, common: async cwd => cwd, branch: async () => "fix", run: async (_cwd, args) => {
  request++
  if (request === 1) { assert.ok(!args.includes("If-None-Match: fixture-etag")); return "HTTP/2.0 200 OK\nETag: fixture-etag\n\n{\"id\":7}" }
  assert.ok(args.includes("If-None-Match: fixture-etag"))
  // As `gh api` answers a 304: it exits 1, with the response on standard output.
  throw Object.assign(new Error("Command failed: gh api user"), { code: 1, stdout: "HTTP/2.0 304 Not Modified\nETag: fixture-etag\n\n", stderr: "gh: HTTP 304" })
} })
assert.equal(await rest.run("/one", ["api", "user"]), '{"id":7}')
assert.equal(await rest.run("/other", ["api", "user"]), '{"id":7}')
assert.equal(request, 1, "identity reads are shared across repository folders")
now += 60_001
assert.equal(await rest.run("/one", ["api", "user"]), '{"id":7}')
assert.equal(request, 2)

// Kept answers are held to VALIDATOR_CHARS: a commit's check runs (a quarter of a megabyte each on the person's host)
// let the least recently answered go, which is then read whole; the newest still sends its ETag.
const big = "x".repeat(VALIDATOR_CHARS / 8)
const conditional: string[] = []
const heavy = new GitHubReads({ now: () => now, common: async cwd => cwd, branch: async () => "fix", run: async (_cwd, args) => {
  const tag = args.find(arg => arg.startsWith("If-None-Match: "))
  conditional.push(tag ?? "")
  const sha = /commits\/(\w+)\//.exec(args[1]!)![1]!
  if (tag) throw Object.assign(new Error("Command failed: gh api"), { code: 1, stdout: `HTTP/2.0 304 Not Modified\nETag: ${sha}\n\n`, stderr: "gh: HTTP 304" })
  return `HTTP/2.0 200 OK\nETag: ${sha}\n\n${big}`
} })
const runs = (sha: number) => ["api", `repos/fixture/project/commits/${sha}/check-runs?per_page=100`]
for (let sha = 0; sha < 20; sha += 1) assert.equal((await heavy.run("/repo", runs(sha))).length, big.length)
now += 60_001
assert.equal((await heavy.run("/repo", runs(19))).length, big.length, "the newest answer is kept")
assert.equal(conditional.at(-1), "If-None-Match: 19", "and asked for again by its ETag")
assert.equal((await heavy.run("/repo", runs(0))).length, big.length)
assert.equal(conditional.at(-1), "", "the oldest past the budget is read whole")
now += 60_001
await heavy.run("/repo", runs(0))
assert.equal(conditional.at(-1), "If-None-Match: 0", "and kept again as the newest")

// Filtering a full snapshot must not hide older open PRs, and explicit large lists keep their contract.
const fullCalls: string[][] = []
const full = new GitHubReads({ now: () => now, common: async () => "/repo", branch: async () => "fix", run: async (_cwd, args) => {
  fullCalls.push(args)
  const pulls = Array.from({ length: 60 }, (_, i) => ({ number: i, headRefName: `closed-${i}`, state: "CLOSED" }))
  return args[1] === "graphql" ? "HTTP/2.0 200 OK\n\n" + JSON.stringify({ data: { repository: { pullRequests: { nodes: pulls } } } }) : JSON.stringify(args[0] === "repo" ? { nameWithOwner: "fixture/project", url: "https://github.com/fixture/project" } : pulls)
} })
await full.run("/repo", ["pr", "list", "--limit", "20", "--json", "number"])
assert.ok(fullCalls.some(args => args.includes("20")), "a short filtered snapshot falls back to the full requested query")
await full.run("/repo", ["pr", "list", "--state", "all", "--limit", "100", "--json", "number"])
assert.ok(fullCalls.some(args => args.includes("100")))
console.log("GitHub reader: shared snapshots, serial admission, invalidation, credential isolation, backoff, ETags and their byte budget passed")

// A failed refresh never falls back to an old passing check, and a denied write is not retried.
now += 60_001
fail = Object.assign(new Error("fixture"), { stderr: "HTTP 502: fixture failure" })
await assert.rejects(reader.run("/checkout/two", view))
const failedAt = calls.length
await assert.rejects(reader.run("/checkout/two", view))
assert.equal(calls.length, failedAt, "negative results are deduplicated too")
await assert.rejects(reader.run("/checkout/two", ["pr", "merge", "7", "--merge"]))
assert.equal(calls.length, failedAt + 1, "a failed write runs exactly once")
fail = undefined

// Only a matching repository can supply a PR; repo aliases and current branch changes stay separate facts.
let branch = "first"
const selectedCalls: string[][] = []
const selected = new GitHubReads({ now: () => now, common: async () => "/shared", branch: async () => branch, run: async (_cwd, args) => {
  selectedCalls.push(args)
  if (args[0] === "repo") return JSON.stringify({ nameWithOwner: args[2]?.includes("/") ? args[2] : "fixture/first", url: "https://github.com/fixture/project" })
  if (args[1] === "graphql") {
    const number = Number(args.find(arg => arg.startsWith("number="))?.slice(7))
    return "HTTP/2.0 200 OK\n\n" + JSON.stringify({ data: { repository: number ? { pullRequest: { number, headRefName: number === 7 ? "first" : "second", state: "OPEN" } } : { pullRequests: { nodes: [{ number: 7, headRefName: "first", state: "OPEN" }, { number: 8, headRefName: "second", state: "OPEN" }] } } } })
  }
  return "{}"
} })
assert.equal(JSON.parse(await selected.run("/one", ["pr", "view", "--json", "number"])).number, 7)
branch = "second"
assert.equal(JSON.parse(await selected.run("/one", ["pr", "view", "--json", "number"])).number, 8)
await selected.run("/one", ["pr", "view", "7", "--repo", "fixture/other", "--json", "number"])
assert.equal(selectedCalls.filter(args => args[1] === "graphql" && !args.some(arg => arg.startsWith("number="))).length, 2)

// Repository lists stand for five minutes; an explicit push/PR event forgets them immediately.
let listClock = 0, listReads = 0
const cadence = new GitHubReads({ now: () => listClock, common: async () => "/cadence", branch: async () => "fix", run: async (_cwd, args) => {
  if (args[0] === "repo") return '{"nameWithOwner":"fixture/project","url":"https://github.com/fixture/project"}'
  listReads++
  assert.ok(!args.some(arg => arg.includes("statusCheckRollup")), "the list carries no checks")
  return 'HTTP/2.0 200 OK\n\n{"data":{"repository":{"pullRequests":{"nodes":[]}}}}'
} })
await cadence.run("/cadence", list)
listClock = 299_999
await cadence.run("/cadence", list)
assert.equal(listReads, 1)
listClock++
await cadence.run("/cadence", list)
assert.equal(listReads, 2)
cadence.forget()
await cadence.run("/cadence", list)
assert.equal(listReads, 3)
console.log("GitHub list: no rollups, five-minute freshness, explicit event invalidation passed")

// A ref event forgets canonical readings across checkout aliases, while unrelated and explicitly foreign repos stay cached.
const scopedQueries: string[] = []
const scoped = new GitHubReads({ now: () => 0, common: async cwd => cwd.startsWith("/one") ? "/shared/one" : "/shared/two", branch: async () => "fix", run: async (cwd, args) => {
  if (args[0] === "repo") return JSON.stringify({ nameWithOwner: args[2]?.includes("/") ? args[2] : `fixture/${cwd.startsWith("/one") ? "one" : "two"}`, url: "https://github.com/fixture/project" })
  const name = args.find(arg => arg.startsWith("name="))!.slice(5)
  scopedQueries.push(name)
  const number = Number(args.find(arg => arg.startsWith("number="))?.slice(7))
  return "HTTP/2.0 200 OK\n\n" + JSON.stringify({ data: { repository: number ? { pullRequest: { number, headRefName: "fix", state: "OPEN" } } : { pullRequests: { nodes: [] } } } })
} })
await scoped.run("/one/main", list)
await scoped.run("/two/main", list)
const foreign = ["pr", "view", "7", "--repo", "fixture/foreign", "--json", "state"]
await scoped.run("/one/main", foreign)
const beforeScope = scopedQueries.length
await scoped.forgetRepository("/one/alias")
await scoped.run("/two/main", list)
await scoped.run("/one/main", foreign)
assert.equal(scopedQueries.length, beforeScope, "neither another repo nor a foreign wait is invalidated by this checkout")
await scoped.run("/one/other-alias", list)
assert.equal(scopedQueries.length, beforeScope + 1)
assert.equal(scopedQueries.at(-1), "one")
console.log("GitHub ref invalidation: canonical aliases share eviction; other repositories and foreign waits retain their readings")

// At rest, what can't have changed isn't asked again: a repository's identity for half an hour, a pull request's
// checks once all ended for a quarter of an hour (a minute while any runs), a checkout `gh` refused before asking
// GitHub for ten minutes, and nothing at all for a folder that's gone.
{
  let clock = 0, running = true, gone = false
  const asked: string[] = []
  const rest = new GitHubReads({ now: () => clock, common: async cwd => cwd, branch: async () => "fix", exists: async () => !gone, run: async (cwd, args) => {
    asked.push(args[0] === "repo" ? `repo ${cwd}` : args.some(arg => arg.startsWith("number=")) ? "checks" : "list")
    if (cwd === "/local") throw Object.assign(new Error("Command failed: gh"), { stderr: "none of the git remotes configured for this repository point to a known GitHub host" })
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "fixture/project", url: "https://github.com/fixture/project" })
    if (!args.some(arg => arg.startsWith("number="))) return "HTTP/2.0 200 OK\n\n" + JSON.stringify({ data: { repository: { pullRequests: { nodes: [pull()] } } } })
    const check = running ? { __typename: "CheckRun", name: "build", status: "IN_PROGRESS" } : { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" }
    return "HTTP/2.0 200 OK\n\n" + JSON.stringify({ data: { repository: { pullRequest: { ...pull(), latestReviews: null, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [check] } } } }] } } } } })
  } })
  const checks = ["pr", "view", "7", "--json", "number,headRefOid,statusCheckRollup"]
  const count = (what: string) => asked.filter(each => each === what).length
  for (let minute = 0; minute < 30; minute++, clock += 60_000) {
    if (minute === 3) running = false
    await rest.run("/repo", checks)
    await rest.run("/local", list).catch(() => {})
  }
  assert.equal(count("repo /repo"), 1, "a repository's identity stands half an hour")
  assert.equal(count("repo /local"), 3, "a checkout refused here is asked again every ten minutes, not every minute")
  assert.equal(count("checks"), 4 + 1, "checks are read each minute while one runs, then each quarter hour once all ended")
  await rest.forgetRepository("/repo")
  await rest.run("/repo", checks)
  assert.equal(count("checks"), 6, "a push to the repository reads its checks again at once")
  gone = true
  const before = asked.length
  await assert.rejects(rest.run("/repo", list), (error: Error) => error.name === "GitHubFolderGone")
  await assert.rejects(rest.run("/repo", ["api", "repos/{owner}/{repo}/pulls"]), (error: Error) => error.name === "GitHubFolderGone")
  assert.equal(asked.length, before, "a folder that's gone starts no gh")
  await rest.run("/repo", ["api", "repos/fixture/project/issues/1"])
  assert.equal(asked.length, before + 1, "a read naming its repository doesn't need the folder")
  console.log("GitHub at rest: identity, ended checks and refusals held; gone folders ask nothing")
}

// Rate limits are per pool and as long as GitHub says, never the login's for an hour on a guess.
{
  let clock = 1_000_000_000
  const sent: string[] = [], traced: string[] = []
  let answer: (args: string[]) => string = () => "HTTP/2.0 200 OK\n\n{}"
  let rateLimit: (() => string) | undefined
  const refused = (head: string, body: string, stderr: string) => Object.assign(new Error("Command failed: gh"), { code: 1, stdout: `${head}\r\n\r\n${body}`, stderr })
  const reads = new GitHubReads({ now: () => clock, common: async cwd => cwd, branch: async () => "fix", trace: (event, _kind, detail) => traced.push(`${event}${detail?.resource ? ` ${detail.resource}` : ""}`), run: async (_cwd, args) => {
    const what = args[1] === "rate_limit" ? "rate_limit" : args[1] === "graphql" ? "graphql" : `core ${args[1]}`
    sent.push(what)
    if (what === "rate_limit") {
      if (!rateLimit) throw new Error("no answer")
      return rateLimit()
    }
    return answer(args)
  } })
  const graph = (n: number) => ["api", "graphql", "-f", `query=query { viewer { login${" ".repeat(n)} } }`]
  const rest = (n: number) => ["api", `repos/fixture/project/issues/${n}`]
  const at = (seconds: number) => Math.floor(clock / 1000) + seconds

  // 08:05:57Z, replayed: `gh` couldn't read its token (a locked Keychain) and sent a GraphQL query with none. GitHub
  // answered 403 with x-ratelimit-limit 0 and a reset an hour out, which Mako took as the login's limit for an hour.
  answer = () => { throw refused(`HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Limit: 0\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Used: 0\r\nX-Ratelimit-Resource: graphql\r\nX-Ratelimit-Reset: ${at(3600)}`, `{"message":"API rate limit exceeded for 192.0.2.7. (But here's the good news: Authenticated requests get a higher rate limit. Check out the documentation for more details.)"}`, "gh: API rate limit exceeded for 192.0.2.7. (But here's the good news: Authenticated requests get a higher rate limit. Check out the documentation for more details.) (HTTP 403)") }
  await assert.rejects(reads.run("/repo", graph(1)), (error: Error) => error.name !== "GitHubRateLimitError")
  assert.equal(reads.limitedUntil(["core", "graphql"]), undefined, "a request that carried no token says nothing of the login's limit")
  assert.deepEqual(traced, ["request", "anonymous graphql"], "and is said apart in the log")
  answer = () => "HTTP/2.0 200 OK\n\n{}"
  clock += 1000
  await reads.run("/repo", graph(2))
  assert.equal(sent.at(-1), "graphql", "the next GraphQL call goes out")

  // A spent GraphQL pool holds GraphQL calls until its reset, and nothing else.
  const reset = at(40 * 60)
  answer = () => { throw refused(`HTTP/2.0 200 OK\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Resource: graphql\r\nX-Ratelimit-Reset: ${reset}`, `{"errors":[{"type":"RATE_LIMITED","message":"API rate limit exceeded for user ID 7."}]}`, "gh: API rate limit exceeded for user ID 7.") }
  await assert.rejects(reads.run("/repo", graph(3)), (error: Error & { retryAt?: number; resource?: string }) => error.name === "GitHubRateLimitError" && error.retryAt === reset * 1000 && error.resource === "graphql")
  answer = () => "HTTP/2.0 200 OK\n\n{}"
  const before = sent.length
  await assert.rejects(reads.run("/repo", graph(4)), /rate limiting this login/)
  assert.equal(sent.length, before, "a GraphQL call is refused here, without asking GitHub")
  await reads.run("/repo", rest(1))
  assert.equal(sent.at(-1), "core repos/fixture/project/issues/1", "REST, a pool GitHub didn't refuse, goes out")
  assert.equal(reads.limitedUntil(["core"]), undefined)
  assert.equal(reads.limitedUntil(["core", "graphql"]), reset * 1000)

  // Asked again before a minute: no check. After it, one free GET /rate_limit; GitHub says the pool is still spent but
  // resets sooner, and the block follows it, never later.
  clock += 30_000
  await assert.rejects(reads.run("/repo", graph(5)))
  assert.equal(sent.filter(what => what === "rate_limit").length, 0)
  clock += 30_000
  const sooner = at(20 * 60)
  rateLimit = () => JSON.stringify({ resources: { core: { remaining: 4990, reset: at(3600) }, graphql: { remaining: 0, reset: sooner } } })
  await assert.rejects(reads.run("/repo", graph(6)), (error: Error & { retryAt?: number }) => error.retryAt === sooner * 1000)
  assert.equal(sent.filter(what => what === "rate_limit").length, 1)
  clock += 60_000
  rateLimit = () => JSON.stringify({ resources: { graphql: { remaining: 0, reset: at(2 * 3600) } } })
  await assert.rejects(reads.run("/repo", graph(7)), (error: Error & { retryAt?: number }) => error.retryAt === sooner * 1000, "a check never holds the pool past what GitHub said first")
  // GitHub lifts it early (its window reset, or the answer wasn't the login's): the next call after a minute goes out.
  clock += 60_000
  rateLimit = () => JSON.stringify({ resources: { graphql: { remaining: 4999, reset: at(3600) } } })
  assert.equal(await reads.run("/repo", graph(8)), "{}")
  assert.deepEqual(sent.slice(-2), ["rate_limit", "graphql"], "lifted early, the call that asked goes out at once")
  assert.equal(reads.limitedUntil(["graphql"]), undefined)
  assert.ok(traced.includes("lifted graphql"))

  // A secondary limit with Retry-After holds its pool exactly that long; GET /rate_limit can't see it, so it isn't asked.
  answer = () => { throw refused("HTTP/2.0 403 Forbidden\r\nRetry-After: 300\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Resource: core", `{"message":"You have exceeded a secondary rate limit."}`, "gh: You have exceeded a secondary rate limit. (HTTP 403)") }
  const limitedAt = clock
  await assert.rejects(reads.run("/repo", rest(2)), (error: Error & { retryAt?: number; secondary?: boolean; resource?: string }) => error.retryAt === limitedAt + 300_000 && error.secondary === true && error.resource === "core")
  answer = () => "HTTP/2.0 200 OK\n\n{}"
  const checks = sent.filter(what => what === "rate_limit").length
  clock += 299_000
  await assert.rejects(reads.run("/repo", rest(3)), /rate limiting/)
  assert.equal(sent.filter(what => what === "rate_limit").length, checks, "a secondary limit is never checked early")
  assert.equal(await reads.run("/repo", graph(9)), "{}", "GraphQL wasn't refused, so it goes")
  clock += 1000
  assert.equal(await reads.run("/repo", rest(4)), "{}", "at Retry-After, REST goes again")

  // A secondary limit with no Retry-After: a minute, then twice that if GitHub refuses again, as its documentation asks.
  answer = () => { throw refused("HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Resource: core", `{"message":"You have exceeded a secondary rate limit."}`, "gh: You have exceeded a secondary rate limit. (HTTP 403)") }
  let first = clock
  await assert.rejects(reads.run("/repo", rest(5)), (error: Error & { retryAt?: number }) => error.retryAt === first + 60_000)
  clock += 60_000
  first = clock
  await assert.rejects(reads.run("/repo", rest(6)), (error: Error & { retryAt?: number }) => error.retryAt === first + 120_000)
  answer = () => "HTTP/2.0 200 OK\n\n{}"
  clock += 120_000
  await reads.run("/repo", rest(7))
  answer = () => { throw refused("HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Resource: core", "{}", "gh: You have exceeded a secondary rate limit. (HTTP 403)") }
  first = clock
  await assert.rejects(reads.run("/repo", rest(8)), (error: Error & { retryAt?: number }) => error.retryAt === first + 60_000, "a call that went through starts the count again")
  console.log("GitHub limits: per pool, GitHub's own deadline, a token-less answer isn't the login's, secondary Retry-After, early lift")
}

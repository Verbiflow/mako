import assert from "node:assert/strict"
import { githubIssueSource, type IssueSource } from "@mako/host/git/github-issues"
import { IssueSearch } from "@mako/host/git/issue-search"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { issueScore, issueSearchText, matchIssues, rankIssues, type IssueListing } from "@mako/host/contracts/issue-search"

/*
 * Finding any issue by number or words for the composer's `#`: the REST reads the source makes (never GraphQL), the
 * GitHub search a query becomes, the ranking, and the 30-second cache with its shared in-flight answers, against a
 * stub transport and a clock the test moves.
 */

const issue = (number: number, title: string, labels: string[], author: string, updatedAt: string, state: IssueListing["state"] = "open"): IssueListing => ({
  number, title, state, url: `https://github.com/o/r/issues/${number}`, author, labels, updatedAt,
})

// The query a search runs: words in titles, in this repository, issues only.
assert.equal(issueSearchText("o/r", "login"), `"login" in:title repo:o/r is:issue sort:updated-desc`)
assert.equal(issueSearchText("o/r", `fix "login"  bug`), `"fix login bug" in:title repo:o/r is:issue sort:updated-desc`)
assert.equal(issueSearchText("o/r", ""), "repo:o/r is:issue sort:updated-desc")

// Ranking: exact number, title start, title contains, number contains, label, author, then the newest.
const rows = [
  issue(7, "Retry webhooks", ["login"], "ada", "2026-10-01T00:00:00Z"),
  issue(8, "Login form polish", [], "grace", "2026-10-02T00:00:00Z"),
  issue(9, "Fix the login redirect", [], "linus", "2026-10-03T00:00:00Z"),
  issue(10, "Docs", [], "login-bot", "2026-10-04T00:00:00Z"),
  issue(11, "Unrelated", [], "ada", "2026-10-05T00:00:00Z", "closed"),
]
assert.equal(issueScore(rows[1]!, "LOGIN"), 90)
assert.equal(issueScore(rows[2]!, "login"), 80)
assert.equal(issueScore(rows[0]!, "login"), 60, "a label")
assert.equal(issueScore(rows[3]!, "login"), 50)
assert.equal(issueScore(rows[4]!, "login"), 0)
assert.equal(issueScore(rows[4]!, "#11"), 100)
assert.deepEqual(rankIssues(rows, "login").map((row) => row.number), [8, 9, 7, 10, 11], "an unmatched row GitHub returned stays, last")
assert.deepEqual(matchIssues(rows, "login").map((row) => row.number), [8, 9, 7, 10])
assert.deepEqual(rankIssues(rows, "").map((row) => row.number), [11, 10, 9, 8, 7], "no query is newest first")

// The source: plain REST GETs (`gh api <path>`, each conditional in the host's reader), pull requests left out.
{
  const paths: string[] = []
  const answers = new Map<string, string | Error>()
  const api = async (cwd: string, path: string) => {
    paths.push(`${cwd} ${path}`)
    const answer = [...answers].find(([key]) => path === key || (key.endsWith("?") && path.startsWith(key)))?.[1]
    if (answer instanceof Error) throw answer
    return answer ?? "null"
  }
  const source = githubIssueSource(api, async () => "o/r")
  const raw = (number: number, extra: { state?: string; user?: null; pull_request?: object } = {}) => ({
    number, title: `Issue ${number}`, html_url: `https://github.com/o/r/issues/${number}`, state: "open", user: { login: "ada" },
    labels: [{ name: "bug" }, "triage", { color: "fff" }], updated_at: "2026-10-04T00:00:00Z", ...extra,
  })
  answers.set("repos/o/r/issues?", JSON.stringify([raw(4), raw(3, { state: "closed", user: null }), raw(2, { pull_request: { url: "x" } })]))
  assert.deepEqual(await source.recent("/work", "o/r"), [
    { number: 4, title: "Issue 4", state: "open", url: "https://github.com/o/r/issues/4", author: "ada", labels: ["bug", "triage"], updatedAt: "2026-10-04T00:00:00Z" },
    { number: 3, title: "Issue 3", state: "closed", url: "https://github.com/o/r/issues/3", labels: ["bug", "triage"], updatedAt: "2026-10-04T00:00:00Z" },
  ], "a pull request the issues API lists is none, a label without a name is dropped")
  assert.equal(paths.at(-1), "/work repos/o/r/issues?state=all&sort=updated&direction=desc&per_page=100")

  answers.set("search/issues?", JSON.stringify({ total_count: 1, items: [raw(5)] }))
  assert.deepEqual((await source.search("/work", "o/r", issueSearchText("o/r", "login"), 10)).map((row) => row.number), [5])
  assert.equal(paths.at(-1), `/work search/issues?q=${encodeURIComponent(issueSearchText("o/r", "login"))}&per_page=10`)

  answers.set("repos/o/r/issues/9", JSON.stringify(raw(9)))
  assert.equal((await source.view("/work", "o/r", 9))?.number, 9)
  answers.set("repos/o/r/issues/12", JSON.stringify(raw(12, { pull_request: {} })))
  assert.equal(await source.view("/work", "o/r", 12), null, "a pull request's number is no issue")
  answers.set("repos/o/r/issues/999", Object.assign(new Error("Command failed"), { stderr: "HTTP 404: Not Found" }))
  assert.equal(await source.view("/work", "o/r", 999), null, "a number GitHub doesn't have is no row")
  assert.ok(paths.every((line) => !line.includes("graphql")), "never GraphQL")
}

// The search: what it asks, how it ranks, and what it keeps.
{
  let now = 1_000_000
  const asked: string[] = []
  let recent: IssueListing[] = []
  const searched = new Map<string, IssueListing[]>()
  const views = new Map<number, IssueListing>()
  let failNext: Error | null = null
  let repository: string | null = "o/r"
  const source: IssueSource = {
    async repository(cwd) { asked.push(`repository ${cwd}`); return repository },
    async recent(_cwd, repo) { asked.push(`recent ${repo}`); return recent },
    async search(_cwd, repo, search, limit) {
      asked.push(`search ${repo} ${limit} ${search}`)
      if (failNext) {
        const failure = failNext
        failNext = null
        throw failure
      }
      return searched.get(search) ?? []
    },
    async view(_cwd, repo, number) { asked.push(`view ${repo} ${number}`); return views.get(number) ?? null },
  }
  const search = new IssueSearch({ source, now: () => now })
  recent = Array.from({ length: 40 }, (_, index) => issue(140 - index, "Routine", [], "ada", new Date(Date.UTC(2026, 9, 1) - index * 60_000).toISOString(), index % 3 === 0 ? "closed" : "open"))

  const opened = await search.search("/work", {})
  assert.ok(opened.status === "ready")
  assert.equal(opened.repository, "o/r")
  assert.equal(opened.issues.length, 30, "the default limit")
  assert.equal(opened.issues[0]!.number, 140)
  assert.deepEqual(asked, ["repository /work", "recent o/r"])

  asked.length = 0
  now += 29_000
  await search.search("/work", { limit: 5 })
  assert.equal(asked.length, 0, "the recent list and the repository are kept")

  const thirteen = await search.search("/work", { query: "#13" })
  assert.ok(thirteen.status === "ready")
  assert.deepEqual(thirteen.issues.map((row) => row.number), [139, 138, 137, 136, 135, 134, 133, 132, 131, 130, 113])
  assert.deepEqual(asked, ["view o/r 13"], "13 isn't among the recent, so it is looked up")

  views.set(7, issue(7, "Ancient", [], "linus", "2020-01-01T00:00:00Z", "closed"))
  const old = await search.search("/work", { query: "7" })
  assert.ok(old.status === "ready")
  assert.equal(old.issues[0]!.number, 7, "a number older than the recent list is looked up and leads")

  asked.length = 0
  searched.set(issueSearchText("o/r", "login"), [issue(50, "Fix the login redirect", [], "linus", "2026-10-09T00:00:00Z"), issue(52, "Login form polish", [], "grace", "2026-10-01T00:00:00Z")])
  const words = await search.search("/work", { query: "login", limit: 10 })
  assert.ok(words.status === "ready")
  assert.deepEqual(words.issues.map((row) => row.number), [52, 50])
  assert.deepEqual(asked, [`search o/r 10 ${issueSearchText("o/r", "login")}`])

  asked.length = 0
  failNext = new Error("error connecting to api.github.com")
  assert.deepEqual(await search.search("/work", { query: "flaky" }), { status: "unavailable", reason: "failed", message: "error connecting to api.github.com" })
  assert.equal((await search.search("/work", { query: "flaky" })).status, "ready")
  assert.equal(asked.filter((line) => line.startsWith("search")).length, 2, "the failure wasn't kept")

  repository = null
  assert.deepEqual(await search.search("/elsewhere", { query: "x" }), { status: "unavailable", reason: "no-repository" })
}

// The wire: the call is a read, and its argument is checked.
assert.equal(hostCallReplay("mako:issue-search"), "read")
assert.deepEqual(hostCallSchema("mako:issue-search").parse([{ query: "12", limit: 5 }]), [{ query: "12", limit: 5 }])
assert.throws(() => hostCallSchema("mako:issue-search").parse([{ query: 12 }]))

console.log("issue search: ok")

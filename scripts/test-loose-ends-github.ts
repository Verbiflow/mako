import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import { ghAnswer, type GitHubAnswer } from "@mako/host/git/github-reads"
import { ghLooseEndsGitHub, GRAPHQL_FLOOR, readPullWaits, type LooseEndsGitHub } from "@mako/host/workspaces/loose-ends-github"
import { printedLooseEnds, readLooseEnds } from "@mako/host/workspaces/loose-ends"

/**
 * Loose ends' read of GitHub (`loose-ends-github.ts`): review comments nobody on the pull request's side answered,
 * changes requested with nothing pushed since, and merge conflicts, read conditionally within a day's budget, with a
 * 429's pause kept across runs. Part of `npm run test:automations`.
 */

const scratch = await mkdtemp(join(tmpdir(), "mako-loose-ends-github-"))
const MINUTE = 60_000
const HOUR = 60 * MINUTE
let passed = 0
async function test(name: string, run: () => Promise<void> | void) {
  await run()
  passed += 1
  console.log(`ok ${name}`)
}

const Blocked = z.object({ blockedUntil: z.number(), failures: z.number().optional() })

interface FakePull {
  number: number
  updatedAt: string
  head: string
  author: string
  mergeable: boolean | null
  /** Each thread's last comment. */
  threads: Array<{ resolved?: boolean; outdated?: boolean; by: string; at: string; id: number }>
  reviews: Array<{ id: number; state: string; by: string; at: string; commit: string }>
}

/** A stand-in GitHub: ETags follow each pull request's body, so an unchanged one answers 304. */
function fakeGitHub(pulls: Map<number, FakePull>, viewer = "someone") {
  const calls: Array<{ kind: "get" | "graphql"; status: number; path?: string }> = []
  let refuse: GitHubAnswer | undefined
  let graphRemaining = 4000
  const headers = (more: Record<string, string> = {}) => new Map(Object.entries({ "x-ratelimit-remaining": "4900", "x-ratelimit-reset": String(Math.floor(Date.parse("2026-12-10T10:00:00Z") / 1000)), ...more }))
  const body = (pull: FakePull) => JSON.stringify({ number: pull.number, state: "open", updated_at: pull.updatedAt, mergeable: pull.mergeable, head: { sha: pull.head }, user: { login: pull.author } })
  const etagOf = (text: string) => `W/"${createHash("sha1").update(text).digest("hex")}"`
  const github: LooseEndsGitHub = {
    get: async (_host, path, etag) => {
      if (refuse) {
        calls.push({ kind: "get", status: refuse.status, path })
        return refuse
      }
      const number = Number(/pulls\/(\d+)$/.exec(path)?.[1])
      const pull = pulls.get(number)
      if (!pull) {
        calls.push({ kind: "get", status: 404, path })
        return { status: 404, headers: headers(), body: "{}" }
      }
      const text = body(pull)
      const tag = etagOf(text)
      const status = etag === tag ? 304 : 200
      calls.push({ kind: "get", status, path })
      return { status, headers: headers({ etag: tag }), body: status === 304 ? "" : text }
    },
    graphql: async (_host, query, variables) => {
      if (refuse) {
        calls.push({ kind: "graphql", status: refuse.status })
        return refuse
      }
      calls.push({ kind: "graphql", status: 200 })
      graphRemaining -= 1
      const numbers = variables.filter((variable) => variable.int).map((variable) => Number(variable.text))
      const pulled = Object.fromEntries(numbers.map((number, at) => {
        const pull = pulls.get(number)
        return [`p${at}`, pull ? { pullRequest: {
          reviewThreads: { nodes: pull.threads.map((thread) => ({ isResolved: thread.resolved ?? false, isOutdated: thread.outdated ?? false, comments: { nodes: [{ databaseId: thread.id, author: { login: thread.by }, createdAt: thread.at, url: `https://github.com/acme/app/pull/${pull.number}#discussion_r${thread.id}` }] } })) },
          latestOpinionatedReviews: { nodes: pull.reviews.map((review) => ({ databaseId: review.id, state: review.state, author: { login: review.by }, submittedAt: review.at, commit: { oid: review.commit } })) },
        } } : null]
      }))
      const data = { viewer: { login: viewer }, ...pulled }
      assert.match(query, /viewer \{ login \}/)
      return { status: 200, headers: headers({ "x-ratelimit-remaining": String(graphRemaining) }), body: JSON.stringify({ data }) }
    },
  }
  return {
    github,
    calls,
    refuse(answer: GitHubAnswer | undefined) {
      refuse = answer
    },
    setGraphRemaining(value: number) {
      graphRemaining = value
    },
  }
}

const now = Date.parse("2026-12-10T08:30:00Z")
const url = (number: number) => `https://github.com/acme/app/pull/${number}`

function world(): Map<number, FakePull> {
  return new Map<number, FakePull>([
    // A reviewer's comment nobody answered, one the author answered, a resolved one and an outdated one.
    [1, { number: 1, updatedAt: "2026-12-09T20:00:00Z", head: "a".repeat(40), author: "someone", mergeable: true, reviews: [], threads: [
      { by: "reviewer", at: "2026-12-09T19:00:00Z", id: 101 },
      { by: "someone", at: "2026-12-09T19:30:00Z", id: 102 },
      { by: "reviewer", at: "2026-12-09T18:00:00Z", id: 103, resolved: true },
      { by: "reviewer", at: "2026-12-09T18:00:00Z", id: 104, outdated: true },
    ] }],
    // A conflict with its base.
    [2, { number: 2, updatedAt: "2026-12-09T10:00:00Z", head: "b".repeat(40), author: "someone", mergeable: false, threads: [], reviews: [] }],
    // Changes requested at the head as it is, and an older request someone pushed past.
    [3, { number: 3, updatedAt: "2026-12-09T11:00:00Z", head: "c".repeat(40), author: "mako-app[bot]", mergeable: true, threads: [
      // The Thread speaks as the person's login, not the pull request's author: its answer is the pull request's side.
      { by: "someone", at: "2026-12-09T10:30:00Z", id: 301 },
    ], reviews: [
      { id: 31, state: "CHANGES_REQUESTED", by: "lead-reviewer", at: "2026-12-09T10:45:00Z", commit: "c".repeat(40) },
      { id: 32, state: "CHANGES_REQUESTED", by: "other", at: "2026-12-08T10:45:00Z", commit: "d".repeat(40) },
    ] }],
    // Nothing waiting.
    [4, { number: 4, updatedAt: "2026-12-09T12:00:00Z", head: "e".repeat(40), author: "someone", mergeable: true, threads: [], reviews: [{ id: 41, state: "APPROVED", by: "reviewer", at: "2026-12-09T12:00:00Z", commit: "e".repeat(40) }] }],
  ])
}
const candidates = [1, 2, 3, 4].map((number) => ({ url: url(number), number }))

await test("a first read lists waiting comments, requested changes and conflicts, with one GraphQL query", async () => {
  const path = join(scratch, "first.json")
  const fake = fakeGitHub(world())
  const read = await readPullWaits({ pulls: candidates, github: fake.github, path, now })
  assert.deepEqual(read.waits.map((wait) => [wait.kind, wait.number]).sort(), [["pull-changes", 3], ["pull-comments", 1], ["pull-conflict", 2]])
  const comments = read.waits.find((wait) => wait.kind === "pull-comments")!
  assert.equal(comments.mark, "101", "the waiting comment, not the answered, resolved or outdated ones")
  assert.match(comments.detail, /1 review comment waiting on an answer, from reviewer/)
  assert.match(read.waits.find((wait) => wait.kind === "pull-changes")!.detail, /^lead-reviewer requested changes on #3/)
  assert.deepEqual(read.asked, { counted: 4, unchanged: 0, graphql: 1, kept: 0 })
  assert.deepEqual(fake.calls.filter((call) => call.kind === "graphql").length, 1, "every changed pull request's reviews in one query")
  assert.deepEqual(read.unread, [])
})

await test("a second read with nothing changed is all 304s: no counted read, no GraphQL, the same waits", async () => {
  const path = join(scratch, "second.json")
  const fake = fakeGitHub(world())
  const first = await readPullWaits({ pulls: candidates, github: fake.github, path, now })
  fake.calls.length = 0
  const again = await readPullWaits({ pulls: candidates, github: fake.github, path, now: now + HOUR })
  assert.deepEqual(fake.calls.map((call) => call.status), [304, 304, 304, 304])
  assert.deepEqual(again.asked, { counted: 0, unchanged: 4, graphql: 0, kept: 0 })
  assert.deepEqual(again.waits.map((wait) => `${wait.kind}:${wait.mark}`).sort(), first.waits.map((wait) => `${wait.kind}:${wait.mark}`).sort())
})

await test("a pull request that changed is read again, and only it goes to GraphQL", async () => {
  const path = join(scratch, "changed.json")
  const pulls = world()
  const fake = fakeGitHub(pulls)
  await readPullWaits({ pulls: candidates, github: fake.github, path, now })
  // The author answered #1's reviewer: updated_at moves.
  const one = pulls.get(1)!
  one.threads[0] = { by: "someone", at: "2026-12-10T08:00:00Z", id: 105 }
  one.updatedAt = "2026-12-10T08:00:00Z"
  fake.calls.length = 0
  const again = await readPullWaits({ pulls: candidates, github: fake.github, path, now: now + HOUR })
  assert.deepEqual(fake.calls.map((call) => `${call.kind}:${call.status}`).sort(), ["get:200", "get:304", "get:304", "get:304", "graphql:200"])
  assert.ok(!again.waits.some((wait) => wait.kind === "pull-comments"), "an answered comment no longer waits")
})

await test("the day's budget: past it, pull requests are answered from what was kept and it says so; a new day reads again", async () => {
  const path = join(scratch, "budget.json")
  const pulls = world()
  const fake = fakeGitHub(pulls)
  // Two reads a day: #1 and #2 are read, the rest wait, and no GraphQL query fits.
  const first = await readPullWaits({ pulls: candidates, github: fake.github, path, now, readsADay: 2 })
  assert.equal(fake.calls.length, 2)
  assert.deepEqual(first.asked, { counted: 2, unchanged: 0, graphql: 0, kept: 0 })
  assert.match(first.unread.join("\n"), /2 GitHub reads for today are spent/)
  assert.deepEqual(first.waits.map((wait) => wait.kind), ["pull-conflict"], "what was read still counts")
  fake.calls.length = 0
  const later = await readPullWaits({ pulls: candidates, github: fake.github, path, now: now + HOUR, readsADay: 2 })
  assert.equal(fake.calls.length, 0, "spent for today: nothing more is asked")
  assert.deepEqual(later.waits.map((wait) => wait.kind), ["pull-conflict"])
  const tomorrow = await readPullWaits({ pulls: candidates, github: fake.github, path, now: now + 24 * HOUR, readsADay: 2 })
  assert.equal(tomorrow.asked.counted, 2, "the budget resets with the day")
  // Spent on unread pull requests first: #3 and #4 this time, least recently read first.
  assert.deepEqual(fake.calls.map((call) => call.path), ["repos/acme/app/pulls/3", "repos/acme/app/pulls/4"])
})

await test("a 429 stops every read until GitHub's retry-after, kept across runs; a 403 backs off too", async () => {
  const path = join(scratch, "limited.json")
  const fake = fakeGitHub(world())
  fake.refuse({ status: 429, headers: new Map([["retry-after", "3600"]]), body: "{}" })
  const limited = await readPullWaits({ pulls: candidates, github: fake.github, path, now })
  assert.equal(fake.calls.length, 1, "the first refusal stops the run")
  assert.match(limited.unread.join("\n"), /GitHub refused a read \(429\)/)
  const kept = Blocked.parse(JSON.parse(await readFile(path, "utf8")))
  assert.equal(kept.blockedUntil, now + 3_600_000)
  fake.refuse(undefined)
  fake.calls.length = 0
  const paused = await readPullWaits({ pulls: candidates, github: fake.github, path, now: now + 30 * MINUTE })
  assert.equal(fake.calls.length, 0, "within the pause, GitHub isn't asked")
  assert.match(paused.unread.join("\n"), /GitHub asked for a pause/)
  const after = await readPullWaits({ pulls: candidates, github: fake.github, path, now: now + 2 * HOUR })
  assert.equal(after.asked.counted, 4)

  const forbidden = join(scratch, "forbidden.json")
  fake.refuse({ status: 403, headers: new Map([["x-ratelimit-remaining", "0"], ["x-ratelimit-reset", String(Math.floor((now + 20 * MINUTE) / 1000))]]), body: "{}" })
  await readPullWaits({ pulls: candidates, github: fake.github, path: forbidden, now })
  const backoff = Blocked.parse(JSON.parse(await readFile(forbidden, "utf8")))
  assert.equal(backoff.blockedUntil, now + 20 * MINUTE, "past the 15 minutes' backoff, GitHub's reset")
})

await test("mergeability GitHub hasn't worked out yet is asked again; low GraphQL room sends no query", async () => {
  const path = join(scratch, "mergeable.json")
  const pulls = world()
  pulls.get(2)!.mergeable = null
  const fake = fakeGitHub(pulls)
  let slept = 0
  const read = await readPullWaits({ pulls: [{ url: url(2), number: 2 }], github: fake.github, path, now, sleep: async () => {
    slept += 1
    pulls.get(2)!.mergeable = false
  } })
  assert.equal(slept, 1)
  assert.deepEqual(read.waits.map((wait) => wait.kind), ["pull-conflict"])

  const low = join(scratch, "low.json")
  const quiet = fakeGitHub(world())
  quiet.setGraphRemaining(GRAPHQL_FLOOR - 1)
  await readPullWaits({ pulls: candidates.slice(0, 1), github: quiet.github, path: low, now })
  // #4 changed, but GitHub said the login's GraphQL room is low: no query until it resets.
  quiet.calls.length = 0
  await readPullWaits({ pulls: candidates, github: quiet.github, path: low, now: now + MINUTE })
  assert.ok(!quiet.calls.some((call) => call.kind === "graphql"), "no GraphQL query below the floor")
})

await test("gh's answers: a 304 or a refusal on exit 1 is an answer, headers apart from the body", async () => {
  const answer = ghAnswer('HTTP/2.0 304 Not Modified\r\nEtag: W/"abc"\r\nX-Ratelimit-Remaining: 4999\r\n\r\n')
  assert.deepEqual([answer.status, answer.headers.get("etag"), answer.headers.get("x-ratelimit-remaining"), answer.body], [304, 'W/"abc"', "4999", ""])
  const asked: string[][] = []
  const github = ghLooseEndsGitHub(async (args) => {
    asked.push([...args])
    throw Object.assign(new Error("exit 1"), { stdout: 'HTTP/2.0 304 Not Modified\r\nEtag: W/"abc"\r\n\r\n' })
  })
  const unchanged = await github.get("github.com", "repos/acme/app/pulls/1", 'W/"abc"')
  assert.equal(unchanged.status, 304)
  assert.deepEqual(asked[0], ["api", "--hostname", "github.com", "--include", "-H", 'If-None-Match: W/"abc"', "repos/acme/app/pulls/1"])
  await github.graphql("github.com", "query { viewer { login } }", [{ name: "o0", text: "acme" }, { name: "k0", text: "3", int: true }])
  assert.deepEqual(asked[1]!.slice(-4), ["-f", "o0=acme", "-F", "k0=3"])
})

await test("the gate lists the Threads' pull requests that wait, with Open Thread and Open PR, and asks nothing offline", async () => {
  const root = await mkdtemp(join(scratch, "gate-"))
  const userRoot = join(root, "user")
  const dataRoot = join(root, "data")
  await mkdir(join(dataRoot, "conversations"), { recursive: true })
  await mkdir(join(dataRoot, "automations"), { recursive: true })
  const db = new DatabaseSync(join(await mkdir(join(userRoot, "worktrees"), { recursive: true }).then(() => userRoot), "threads.sqlite"))
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, merged_into TEXT);
    CREATE TABLE journals (conversation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL);
    CREATE TABLE memberships (session_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL);
    CREATE TABLE thread_worktrees (path TEXT PRIMARY KEY, thread_id TEXT NOT NULL, branch TEXT NOT NULL, created_at INTEGER NOT NULL);`)
  const summaries = new Map<string, { summary: { path: string; into: string; ahead: number; changes: number; landing: { kind: string; into: string; commits: number }; pull: { number: number; url: string; state: string; checks: string; title: string; branch: string; head: string }; behind: null } }>()
  for (const number of [1, 2, 4]) {
    const worktree = join(userRoot, "worktrees", `w${number}`)
    await mkdir(worktree, { recursive: true })
    db.prepare("INSERT INTO threads VALUES (?, ?, NULL)").run(`t${number}`, `Thread ${number}`)
    db.prepare("INSERT INTO journals VALUES (?, ?)").run(`00000000-0000-4000-8000-00000000000${number}`, `s${number}`)
    db.prepare("INSERT INTO memberships VALUES (?, ?)").run(`s${number}`, `t${number}`)
    db.prepare("INSERT INTO thread_worktrees VALUES (?, ?, ?, ?)").run(worktree, `t${number}`, `b${number}`, now - HOUR)
    summaries.set(worktree, { summary: { path: worktree, into: "main", ahead: 1, changes: 0, landing: { kind: "open", into: "main", commits: 1 }, pull: { number, url: url(number), state: "open", checks: "passed", title: "x", branch: `b${number}`, head: "x" }, behind: null } })
  }
  db.close()
  await writeFile(join(userRoot, "worktrees", "summaries.json"), JSON.stringify({ version: 1, worktrees: Object.fromEntries(summaries) }))
  const offline = await readLooseEnds({ userRoot, dataRoot, now })
  assert.deepEqual(offline.items, [], "no GitHub given: nothing asked, nothing found")
  const fake = fakeGitHub(world())
  const reading = await readLooseEnds({ userRoot, dataRoot, now, github: fake.github })
  assert.deepEqual(reading.items.map((item) => [item.kind, item.title, item.actions.join(",")]).sort(), [["pull-comments", "Thread 1", "continue,open-pull"], ["pull-conflict", "Thread 2", "continue,open-pull"]])
  const printed = printedLooseEnds(reading)
  assert.deepEqual(printed.items.find((item) => item.kind === "pull-conflict")?.pull, { url: url(2), number: 2 })
  assert.deepEqual(printed.github, { counted: 3, unchanged: 0, graphql: 1, kept: 0 })
  assert.match(reading.items[0]!.key, /^pull-(comments|conflict):\d:t\d:/)
  // Reported once, memory names them: the next morning is silent, its GitHub reads all 304s.
  fake.calls.length = 0
  const memory = reading.items.map((item) => `${item.key} reported 2026-12-10`).join("\n")
  const silent = await readLooseEnds({ userRoot, dataRoot, now: now + HOUR, github: fake.github, memory })
  assert.deepEqual([silent.items.length, silent.remembered], [0, 2])
  assert.deepEqual(fake.calls.map((call) => call.status), [304, 304, 304])
  // A worktree whose branch existed before its Thread may be anyone's pull request: not read.
  fake.calls.length = 0
  await readLooseEnds({ userRoot, dataRoot, now, github: fake.github, githubKept: join(root, "other.json"), ownPulls: new Set([join(userRoot, "worktrees", "w2")]) })
  assert.deepEqual(fake.calls.filter((call) => call.kind === "get").map((call) => call.path), ["repos/acme/app/pulls/2"])
})

await rm(scratch, { recursive: true, force: true })
console.log(`${passed} passed`)

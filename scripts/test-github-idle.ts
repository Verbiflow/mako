import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { followHostLog } from "@mako/host/base/host-log"
import { HostStopping } from "@mako/host/base/host-stopping"
import { listBranchPulls } from "@mako/host/git/github"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"

/**
 * What GitHub hears from a host at rest with a window open: the summaries' pass, once a minute, over a world like the
 * person's (two GitHub repositories with open pull requests whose checks ended and one whose checks still run, a
 * checkout with no GitHub remote, and Threads' worktrees whose repository was deleted). `gh` is an offline stand-in
 * that answers as GitHub's API does (an ETag on REST, a 304 that costs nothing for an unchanged answer), so the count
 * is what a real login would be charged. `--report` prints the minute's numbers without holding them to budgets.
 */
const report = process.argv.includes("--report")
const MINUTES = 30
const root = await mkdtemp(join(tmpdir(), "mako-github-idle-"))
const log = join(root, "requests"), binary = join(root, "gh-fixture"), pullsFile = join(root, "pulls.json")
const previous = process.env.GH_PATH, originalNow = Date.now
const git = new Git(), host = new HostStopping(), store = new ThreadStore(join(root, "threads.sqlite"))
let now = Date.now()
const service = new ThreadWorktreeService(git, join(root, "worktrees"), store, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => true)
const command = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
const reads: Promise<unknown>[] = []
// What the host's log says it asked: every `gh` it ran for GitHub, the ones that never reached it included.
let logged = 0
const unfollow = followHostLog(line => { if (line.scope === "github" && line.message === "request") logged++ })
const pulls: typeof listBranchPulls = (cwd, heads, branches) => {
  const read = listBranchPulls(cwd, heads, branches)
  reads.push(read)
  return read
}

// The stand-in. Its repository is the checkout's `origin`, as gh resolves `{owner}/{repo}`; a checkout without one is
// refused as gh refuses it, before any request.
const fixture = `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
const a = process.argv.slice(2), say = row => appendFileSync(${JSON.stringify(log)}, JSON.stringify(row) + "\\n")
let origin = ""
try { origin = execFileSync("git", ["config", "--get", "remote.origin.url"], { encoding: "utf8" }).trim() } catch {}
const repo = /github\\.com[/:]([^/]+\\/[^/.]+)/.exec(origin)?.[1]
const path = a[0] === "api" && a[1] !== "graphql" ? a[1] : undefined
const local = path?.includes("{owner}") || a[0] === "repo" || (a[0] === "pr" && !a.includes("--repo"))
if (local && !repo) { say({ kind: a[0], status: "refused here" }); console.error("none of the git remotes configured for this repository point to a known GitHub host"); process.exit(1) }
const target = path ? path.replace("{owner}/{repo}", repo) : ""
const name = path ? target.split("/").slice(1, 3).join("/") : repo
const state = JSON.parse(readFileSync(${JSON.stringify(pullsFile)}, "utf8"))
const pulls = state[name] ?? []
let body, kind
const number = Number((a.find(x => x.startsWith("number=")) || "").slice(7))
if (path && /^repos\\/[^/]+\\/[^/]+$/.test(target)) { kind = "repository"; body = { full_name: name, html_url: "https://github.com/" + name, default_branch: "main" } }
else if (path && /\\/pulls\\?/.test(target)) { kind = "list"; body = pulls.map(p => ({ number: p.number, title: p.title, html_url: p.url, state: p.state === "OPEN" ? "open" : "closed", merged_at: p.state === "MERGED" ? "2026-12-01T00:00:00Z" : null, draft: false, updated_at: "2026-12-01T00:00:00Z", user: { login: "fixture" }, head: { ref: p.headRefName, sha: p.headRefOid, repo: { full_name: name } }, base: { repo: { full_name: name } } })) }
else if (a[1] === "graphql") {
  const p = pulls.find(p => p.number === number)
  kind = number ? "pull" : "list (GraphQL)"
  body = { data: { repository: number ? { pullRequest: { ...p, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: p.checks.map(c => ({ __typename: "CheckRun", name: c, status: p.running ? "IN_PROGRESS" : "COMPLETED", conclusion: p.running ? null : "SUCCESS" })) } } } }] } } } : { pullRequests: { nodes: pulls } } } }
} else { kind = "other"; body = {} }
const text = JSON.stringify(body)
const etag = '"' + createHash("sha1").update(text).digest("hex") + '"'
const conditional = a.includes("--include") && path !== undefined
const asked = a.find(x => x.startsWith("If-None-Match: "))?.slice(15)
if (conditional && asked === etag) { say({ kind, status: 304 }); console.log("HTTP/2.0 304 Not Modified\\nETag: " + etag + "\\n"); process.exit(1) }
say({ kind, status: 200 })
console.log(a.includes("--include") ? "HTTP/2.0 200 OK\\n" + (path ? "ETag: " + etag + "\\n" : "") + "\\n" + text : text)
`

type Row = { kind: string; status: number | string }
const rows = async (): Promise<Row[]> => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
const repository = async (name: string, remote?: string) => {
  const path = join(root, name)
  await mkdir(path)
  command(path, "init", "-q", "-b", "main")
  command(path, "config", "user.email", "fixture@example.invalid"); command(path, "config", "user.name", "Fixture")
  command(path, "commit", "-qm", "Fixture", "--allow-empty")
  if (remote) command(path, "remote", "add", "origin", `https://github.com/${remote}.git`)
  return path
}
const worktree = async (repo: string, name: string) => {
  const id = randomUUID()
  store.registerJournal({ conversationId: id, createdAt: now, bindings: [], harness: "codex" }, { kind: "service", name: "migration" })
  const made = await service.prepare(id, repo, name)
  command(made.path, "commit", "-qm", name, "--allow-empty")
  return { ...made, head: command(made.path, "rev-parse", "HEAD") }
}
try {
  await writeFile(binary, fixture, { mode: 0o700 })
  await writeFile(log, "")
  const a = await repository("a", "fixture/a"), b = await repository("b", "fixture/b"), local = await repository("local")
  const gone = await repository("gone", "fixture/gone")
  interface FixturePull { number: number; title: string; url: string; state: "OPEN"; isDraft: false; headRefName: string; headRefOid: string; checks: string[]; running: boolean }
  const state = new Map<string, FixturePull[]>()
  const pullsOf = (owner: string) => {
    let listed = state.get(owner)
    if (!listed) state.set(owner, listed = [])
    return listed
  }
  let number = 100
  const open = async (repo: string, name: string, owner: string, running = false) => {
    const made = await worktree(repo, name)
    pullsOf(owner).push({ number: ++number, title: name, url: `https://github.com/${owner}/pull/${number}`, state: "OPEN", isDraft: false, headRefName: made.branch, headRefOid: made.head, checks: ["build", "test"], running })
    return made
  }
  for (let i = 0; i < 6; i++) await open(a, `A ${i}`, "fixture/a")
  for (let i = 0; i < 3; i++) await worktree(a, `A quiet ${i}`)
  for (let i = 0; i < 2; i++) await open(b, `B ${i}`, "fixture/b")
  await open(b, "B running", "fixture/b", true)
  for (let i = 0; i < 2; i++) await worktree(local, `Local ${i}`)
  for (let i = 0; i < 3; i++) await worktree(gone, `Gone ${i}`)
  await writeFile(pullsFile, JSON.stringify(Object.fromEntries(state)))
  await rm(gone, { recursive: true, force: true })
  process.env.GH_PATH = binary
  Date.now = () => now
  // The first minute reads everything once; what's judged is the minutes after, with nothing changing.
  const pass = async () => {
    await host.run(() => service.summaries(pulls))
    while (reads.length) await Promise.allSettled(reads.splice(0))
  }
  await pass()
  const first = (await rows()).length, firstLogged = logged
  for (let minute = 0; minute < MINUTES; minute++) {
    now += 60_000
    await pass()
  }
  const idle = (await rows()).slice(first)
  const per = (match: (row: Row) => boolean) => Math.round(idle.filter(match).length / MINUTES * 100) / 100
  const charged = per(row => row.status === 200)
  const byKind = Object.fromEntries([...new Set(idle.map(row => row.kind))].map(kind => [kind, per(row => row.kind === kind && row.status === 200)]))
  const numbers = { minutes: MINUTES, loggedPerMinute: Math.round((logged - firstLogged) / MINUTES * 100) / 100, ghPerMinute: per(() => true), chargedPerMinute: charged, unchangedPerMinute: per(row => row.status === 304), refusedHerePerMinute: per(row => row.status === "refused here"), chargedByKind: byKind }
  console.log(JSON.stringify(numbers))
  if (!report) {
    // Only the pull request whose checks still run is read every minute; ended checks, the repository and the list
    // come back unchanged or not at all, and a checkout gone or with no GitHub remote starts no `gh`.
    // Before these holds the same world was 9.8 charged a minute (every open pull request's checks each minute) and 11.8 runs logged.
    assert.ok(charged <= 2.5, `GitHub requests charged a minute at rest: ${charged}`)
    assert.ok(numbers.loggedPerMinute <= 3, `gh runs a minute at rest: ${numbers.loggedPerMinute}`)
    assert.ok(numbers.refusedHerePerMinute <= 0.2, `a checkout with no GitHub remote is asked again every ten minutes, not every minute: ${numbers.refusedHerePerMinute}`)
    console.log("GitHub at rest: running checks read each minute, ended ones, the repository and the list held, nothing for gone or local checkouts")
  }
} finally {
  unfollow()
  Date.now = originalNow
  if (previous === undefined) delete process.env.GH_PATH; else process.env.GH_PATH = previous
  await service.closeSummaries(); await service.settled(); store.close(); await Promise.allSettled([host.stop(), git.close()]); await rm(root, { recursive: true, force: true })
}
